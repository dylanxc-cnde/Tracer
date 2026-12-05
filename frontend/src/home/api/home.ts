import { listPostingCards } from '../../postings/api/postings'
import { isPostingCardResponse } from '../../postings/api/postingCardResponse'
import {
  EXPECTED_CARD_EDIT_WORKSPACE_HEADER, hasCardEditWorkspaceConflict, PostingCardEditWorkspaceError,
  readPostingCardEditWorkspace, requirePostingCardEditWorkspace,
} from '../../postings/cardEditWorkspace'
import type { PostingCard } from '../../postings/types/postingCard'
import { localDateKey as localDate } from '../../presentation'
import { isApplicationStatus } from '../applicationStatuses'
import { isSavedMaterialText, materialVersion } from '../applicationMaterials'
import { isApplicationAssessment, isApplicationDate, isUuid } from './applicationAssessment'
import type {
  AdjustEventRequest, ApplicationMaterials, ApplicationRecord, ApplicationStatus, ApplicationStatusChange,
  ApplicationStatusChangeReceipt, CreateApplicationRequest,
  CreateEventRequest, CreateTaskRequest, EventCreationReceipt, HomeActivityData, HomeOverview, OverviewWindow, ScheduleEvent, Task,
} from '../types/home'

const API_BASE_URL = 'http://127.0.0.1:8000'
export class HomeApiError extends Error {
  readonly uncertain: boolean
  constructor(message: string, uncertain = false) { super(message); this.uncertain = uncertain }
}

export class HomeLibraryChangedError extends HomeApiError {}

export class HomeAssessmentAfterApplicationError extends HomeApiError {
  constructor() {
    super('The attached assessment was saved after the application date. Choose another assessment or remove it. Your draft is still here.')
  }
}

export class HomeEventRevisionConflictError extends HomeApiError {
  constructor(revisionRequired = false) {
    super(revisionRequired ? 'Read the saved event before saving this draft.' :
      'The saved event changed. Read it before saving your draft again.')
  }
}

export class HomeApplicationStatusConflictError extends HomeApiError {
  constructor() {
    super('The saved application status changed. Reload it and review your choice before saving. Your draft is still here.')
  }
}

export { localDate }
export function overviewWindow(date: string): OverviewWindow {
  const [year, month, day] = date.split('-').map(Number)
  // Construct each local midnight separately, including across daylight-saving changes.
  const midnight = (offset: number) => new Date(year, month - 1, day + offset).toISOString()
  return { today: date, day_start: midnight(0), day_end: midnight(1), upcoming_end: midnight(14), interviews_end: midnight(7) }
}
export function localDateTime(value: string): string {
  const date = new Date(value)
  return `${localDate(date)}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown): v is string => typeof v === 'string'
const nullableText = (v: unknown) => v === null || text(v)
const count = (v: unknown) => Number.isInteger(v) && Number(v) >= 0
const list = (v: unknown, check: (entry: unknown) => boolean) => Array.isArray(v) && v.every(check)
function task(v: unknown): boolean {
  return record(v) && text(v.task_id) && text(v.title) && nullableText(v.due_on)
    && text(v.created_at) && nullableText(v.completed_at)
}
function eventCreation(v: unknown): v is CreateEventRequest {
  return record(v) && text(v.event_id) && text(v.title) && ['interview', 'deadline', 'other'].includes(String(v.kind))
    && text(v.starts_at) && nullableText(v.ends_at) && nullableText(v.card_key)
    && typeof v.cancelled === 'boolean'
    && (v.application_id === undefined || nullableText(v.application_id))
}
function event(v: unknown): v is ScheduleEvent {
  return record(v) && text(v.created_at)
    && (v.revision === undefined || (Number.isSafeInteger(v.revision) && Number(v.revision) >= 0))
    && eventCreation(v)
}
function exactEventCreation(v: unknown, id: string): v is CreateEventRequest {
  return eventCreation(v) && v.event_id === id && Number.isFinite(Date.parse(v.starts_at)) &&
    (v.ends_at === null || (v.ends_at !== undefined && Number.isFinite(Date.parse(v.ends_at))))
}
function exactEvent(v: unknown, id: string): v is ScheduleEvent {
  return event(v) && exactEventCreation(v, id)
}
function application(v: unknown): boolean {
  return record(v) && text(v.application_id) && text(v.card_key) && text(v.applied_on)
    && isApplicationStatus(v.status) && text(v.created_at) && text(v.updated_at)
    && (v.cv_version === undefined || nullableText(v.cv_version))
    && (v.cover_letter_version === undefined || nullableText(v.cover_letter_version))
    && !('cv_text' in v) && !('cover_letter_text' in v)
    && (v.has_cv_text === undefined || (v.has_cv_text === true && text(v.cv_version) && materialVersion(v.cv_version) !== null))
    && (v.has_cover_letter_text === undefined || (v.has_cover_letter_text === true &&
      text(v.cover_letter_version) && materialVersion(v.cover_letter_version) !== null))
    && (v.assessment === undefined || v.assessment === null || isApplicationAssessment(v.assessment))
}
function activity(v: unknown): boolean {
  return record(v) && text(v.event_id) && text(v.occurred_at) && text(v.subject_key) && nullableText(v.card_key)
    && ['card_saved', 'card_updated', 'task_completed', 'application_recorded', 'application_status_changed', 'event_recorded', 'event_adjusted'].includes(String(v.kind))
}
function card(v: unknown): boolean {
  return record(v) && text(v.card_key) && nullableText(v.posting_alias) && record(v.posting)
    && record(v.posting.identity) && record(v.posting.company) && text(v.created_at)
}
function overview(v: unknown): boolean {
  const eventView = (e: unknown) => record(e) && event(e.event) && typeof e.card_missing === 'boolean'
  if (!record(v) || !record(v.today) || !record(v.upcoming) || !record(v.your_search) || !record(v.ai_usage)) return false
  const t = v.today, u = v.upcoming, usage = v.ai_usage
  return list(t.tasks, task) && list(t.completed_tasks, task) && count(t.completed_count) && list(t.events, eventView)
    && list(u.tasks, task) && list(u.events, eventView)
    && ['active', 'awaiting_reply', 'interviews'].every(k => count((v.your_search as Record<string, unknown>)[k]))
    && list(v.applications, a => record(a) && application(a.record) && typeof a.card_missing === 'boolean'
      && (a.card_title === undefined || nullableText(a.card_title)))
    && list(v.recent_jobs, j => record(j) && card(j.card) && (j.application === null || application(j.application)))
    && (v.saved_jobs === undefined || list(v.saved_jobs, j => record(j) && isUuid(j.card_key) && text(j.title)
      && (j.deadline === null || isApplicationDate(j.deadline)) && typeof j.hourly_eur === 'boolean'
      && (j.suggested_task_id === null || isUuid(j.suggested_task_id))))
    && (v.brief_interviews === undefined || list(v.brief_interviews, eventView))
    && list(v.recent_activity, a => record(a) && activity(a.event) && typeof a.card_missing === 'boolean')
    && usage.status === 'not_recorded' && usage.tokens === null && usage.estimated_cost_usd === null
    && list(usage.providers, p => record(p) && text(p.provider_key) && text(p.display_name) && text(p.provider)
      && (p.monthly_budget_usd === null || (typeof p.monthly_budget_usd === 'number' && Number.isFinite(p.monthly_budget_usd) && p.monthly_budget_usd >= 0))
      && ['not_set', 'zero', 'set'].includes(String(p.budget_status)))
}
async function requestWithResponse<T>(path: string, method: 'GET' | 'POST' | 'PATCH', validate: (v: unknown) => boolean,
  body?: object, signal?: AbortSignal, cache?: RequestCache, workspaceFile?: string): Promise<{ data: T; response: Response }> {
  const writing = method !== 'GET'
  const headers = {
    ...(body && { 'Content-Type': 'application/json' }),
    ...(workspaceFile && { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile }),
  }
  let response: Response
  try {
    response = await fetch(`${API_BASE_URL}/home${path}`, { method, signal, cache,
      ...((body || workspaceFile) && { headers }), ...(body && { body: JSON.stringify(body) }),
      ...(workspaceFile && { redirect: 'error' }),
    })
  } catch {
    throw new HomeApiError(writing ? 'Save outcome unknown. Refresh to check saved records before retrying.' : 'Home could not be loaded. Please retry.', writing)
  }
  const applicationWrite = writing && (path === '/applications' || path === '/applications/workspace-create')
  const conflict: unknown = response.status === 409 && (workspaceFile || applicationWrite)
    ? await response.json().catch(() => null) : null
  if (workspaceFile && hasCardEditWorkspaceConflict(conflict)) {
    throw new HomeLibraryChangedError('The local workspace changed. Reopen the original workspace and try again.')
  }
  if (workspaceFile && (response.ok || response.status === 404)) {
    try {
      await requirePostingCardEditWorkspace(response, workspaceFile, signal)
    } catch {
      if (writing && response.ok) {
        throw new HomeApiError('Save could not be confirmed in the original workspace. Refresh to check saved records before retrying.', true)
      }
      throw new HomeLibraryChangedError('This service cannot verify the original workspace. Reopen it and try again.')
    }
  }
  if (!response.ok) {
    // Fixed messages only: never echo backend bodies or record contents.
    if (response.status === 422) throw new HomeApiError('Check the title, dates and selected job. Your draft is still here.')
    if (response.status === 404) throw new HomeApiError('This record or job is no longer available. Refresh to check your records.')
    if (response.status === 409) {
      if (workspaceFile && record(conflict) && (conflict.detail === 'home.application_status_conflict' ||
        conflict.detail === 'home.application_status_unchanged' || conflict.detail === 'home.application_status_change_id_conflict')) {
        throw new HomeApplicationStatusConflictError()
      }
      if (applicationWrite && record(conflict) && conflict.detail === 'home.assessment_after_application') {
        throw new HomeAssessmentAfterApplicationError()
      }
      if (applicationWrite && record(conflict) && conflict.detail === 'home.assessment_unavailable') {
        throw new HomeApiError('This assessment revision is unavailable. Choose another assessment or remove it. Your draft is still here.')
      }
      throw new HomeApiError('This job already has an application, or the record ID is in use. Use Refresh UI to check. This request was rejected.')
    }
    if (response.status === 503) throw new HomeApiError(writing ? 'Local storage could not save this change. Your draft is still here. Please retry.' : 'Local storage is unavailable. Please retry.')
    throw new HomeApiError(writing ? 'Save could not be confirmed. Refresh to check saved records before retrying.' : 'Local storage is unavailable. Please retry.', writing)
  }
  const value: unknown = await response.json().catch(() => undefined)
  if (!validate(value)) throw new HomeApiError(writing ? 'Save response could not be read. Refresh to check saved records before retrying.' : 'Home returned unreadable data. Please retry.', writing)
  return { data: value as T, response }
}
async function request<T>(path: string, method: 'GET' | 'POST' | 'PATCH', validate: (v: unknown) => boolean,
  body?: object, signal?: AbortSignal, cache?: RequestCache, workspaceFile?: string): Promise<T> {
  return (await requestWithResponse<T>(path, method, validate, body, signal, cache, workspaceFile)).data
}
export async function getHomeOverview(window: OverviewWindow, expectedWorkspaceFile?: string) {
  const { data, response } = await requestWithResponse<HomeOverview>(`/overview?${new URLSearchParams(window)}`,
    'GET', overview, undefined, undefined, 'no-store', expectedWorkspaceFile)
  const workspaceFile = readPostingCardEditWorkspace(response)
  if (workspaceFile === undefined) throw new HomeApiError('Could not verify the current workspace. Reopen it and try again.')
  return { data, workspaceFile }
}
function activityInterviewSchedule(title: unknown, startsAt: unknown): boolean {
  return text(title) && title.trim() !== '' && text(startsAt)
    && /(?:Z|[+-]\d{2}:\d{2})$/.test(startsAt) && Number.isFinite(Date.parse(startsAt))
}
function activityInterviewOrigin(item: unknown): boolean {
  if (!record(item) || !isUuid(item.activity_id) || !isUuid(item.event_id) || !isUuid(item.application_id)) return false
  const currentSchedule = activityInterviewSchedule(item.title, item.starts_at)
  if (!currentSchedule && (item.title !== undefined || item.starts_at !== undefined)) return false
  const hasRecordedSchedule = item.recorded_title !== undefined || item.recorded_starts_at !== undefined || item.recorded_cancelled !== undefined
  if (item.adjusted_revision === undefined && !hasRecordedSchedule) return item.cancelled === undefined
  if (!currentSchedule || typeof item.cancelled !== 'boolean') return false
  if (hasRecordedSchedule) return item.adjusted_revision === undefined
    && activityInterviewSchedule(item.recorded_title, item.recorded_starts_at) && typeof item.recorded_cancelled === 'boolean'
  return typeof item.adjusted_revision === 'number' && Number.isSafeInteger(item.adjusted_revision) && item.adjusted_revision > 0
}
function activityApplicationDetail(value: unknown): boolean {
  if (!record(value) || !isUuid(value.application_id) || !isUuid(value.card_key) ||
    !nullableText(value.card_title) || !nullableText(value.company) || typeof value.card_missing !== 'boolean' ||
    !isApplicationDate(value.applied_on) || !isApplicationStatus(value.status)) return false
  const interview = value.next_interview
  return interview === null || (record(interview) && isUuid(interview.event_id) &&
    activityInterviewSchedule(interview.title, interview.starts_at))
}
function isHomeActivityData(v: unknown): v is HomeActivityData {
  return record(v) && list(v.events, activity) && nullableText(v.recording_started_at)
      && (v.linked_jobs === undefined || list(v.linked_jobs, job => record(job) && text(job.card_key)
        && nullableText(job.card_title) && typeof job.card_missing === 'boolean'))
      && (v.application_statuses === undefined || list(v.application_statuses, item => record(item) && text(item.event_id)
        && isApplicationStatus(item.status)
        && (item.cv_version === undefined || nullableText(item.cv_version))
        && (item.cover_letter_version === undefined || nullableText(item.cover_letter_version))
        && (item.assessment === undefined || item.assessment === null || isApplicationAssessment(item.assessment))
        && (item.application_id === undefined || (isUuid(item.application_id)
          && (isApplicationDate(item.applied_on) || isApplicationAssessment(item.assessment))))
        && (item.applied_on === undefined || (isUuid(item.application_id) && isApplicationDate(item.applied_on)))
        && (item.transition_origin === undefined || (record(item.transition_origin)
          && isUuid(item.transition_origin.application_id) && isUuid(item.transition_origin.transition_id)))))
      && (v.interview_origins === undefined || list(v.interview_origins, activityInterviewOrigin))
      && (v.application_detail == null || activityApplicationDetail(v.application_detail))
}
export async function getHomeActivityInWindow(start: Date, end: Date, options: {
  signal?: AbortSignal; includeLinkedJobs?: boolean; includeApplicationStatuses?: boolean; includeInterviewOrigins?: boolean
  workspaceFile?: string; applicationId?: string
} = {}): Promise<HomeActivityData & { workspaceFile: string | null }> {
  const query = new URLSearchParams({ from: start.toISOString(), to: end.toISOString() })
  if (options.includeLinkedJobs) query.set('include_linked_jobs', 'true')
  if (options.includeApplicationStatuses) {
    query.set('include_application_statuses', 'true')
    query.set('include_application_origins', 'true')
  }
  if (options.includeInterviewOrigins) query.set('include_interview_origins', 'true')
  if (options.applicationId) query.set('application_id', options.applicationId)
  const { signal, workspaceFile: expectedFile } = options
  const response = await fetch(`${API_BASE_URL}/home/activity?${query}`, {
    signal, cache: 'no-store', redirect: 'error',
    ...(expectedFile && { headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: expectedFile } }),
  }).catch(() => { throw new HomeApiError('Activity could not be loaded. Please retry.') })
  if (expectedFile) await requirePostingCardEditWorkspace(response, expectedFile, signal)
  if (!response.ok) throw new HomeApiError('Activity could not be loaded. Please retry.')
  const workspaceFile = readPostingCardEditWorkspace(response)
  if (workspaceFile === undefined) throw new PostingCardEditWorkspaceError('workspace-unverified')
  const value: unknown = await response.json().catch(() => undefined)
  if (!isHomeActivityData(value)) throw new HomeApiError('Activity returned unreadable data. Please retry.')
  return { ...value, workspaceFile }
}
export const getHomeActivity = (year: number, workspaceFile?: string) =>
  getHomeActivityInWindow(new Date(year, 0, 1), new Date(year + 1, 0, 1), { workspaceFile })
export const createTask = (body: CreateTaskRequest) => request<Task>('/tasks', 'POST', task, body)
export const completeTask = (id: string) => request<Task>(`/tasks/${encodeURIComponent(id)}/complete`, 'POST', task)
export const reopenTask = (id: string) => request<Task>(`/tasks/${encodeURIComponent(id)}/reopen`, 'POST', task)
export const createEvent = (body: CreateEventRequest, workspaceFile?: string) =>
  request<ScheduleEvent>(workspaceFile ? '/events/workspace-create' : '/events', 'POST', response =>
  event(response) && (!body.application_id || (record(response) && response.application_id === body.application_id &&
    response.event_id === body.event_id && response.card_key === body.card_key && response.kind === 'interview')),
  body, undefined, undefined, workspaceFile)

const eventPath = (id: string) => `/events/${encodeURIComponent(id)}`
export async function getScopedScheduleEventReceipt(id: string, workspaceFile: string): Promise<ScheduleEvent | null> {
  const response = await fetch(`${API_BASE_URL}/home${eventPath(id)}`, {
    cache: 'no-store', redirect: 'error', headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile },
  })
  await requirePostingCardEditWorkspace(response, workspaceFile)
  const value: unknown = await response.json().catch(() => null)
  if (response.status === 404 && record(value) && value.detail === 'home.not_found') return null
  if (!response.ok || !exactEvent(value, id)) throw new HomeApiError('Could not verify this saved event. Please retry.')
  return value
}
export async function getScopedEventCreationReceipt(id: string, workspaceFile: string): Promise<EventCreationReceipt | null | undefined> {
  const response = await fetch(`${API_BASE_URL}/home${eventPath(id)}/creation`, {
    cache: 'no-store', redirect: 'error', headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile },
  })
  if (response.status === 404 && readPostingCardEditWorkspace(response) === null) {
    // An older service may lack this route. The fallback still requires a scoped event read.
    const missing: unknown = await response.json().catch(() => null)
    if (record(missing) && missing.detail === 'Not Found') return undefined
  }
  await requirePostingCardEditWorkspace(response, workspaceFile)
  const value: unknown = await response.json().catch(() => null)
  if (response.status === 404 && record(value) && value.detail === 'home.not_found') return null
  if (!response.ok || !record(value) || !exactEventCreation(value.creation, id) || !exactEvent(value.event, id) ||
    (value.creation.application_id ?? null) !== (value.event.application_id ?? null)) {
    throw new HomeApiError('Could not verify this event registration. Please retry.')
  }
  return { creation: value.creation, event: value.event }
}
export const getScheduleEvent = (id: string, signal?: AbortSignal, workspaceFile?: string) => request<ScheduleEvent>(
  eventPath(id), 'GET', value => exactEvent(value, id), undefined, signal, 'no-store', workspaceFile,
)

export async function getEventAdjustmentReceipt(id: string, adjustmentId: string, signal?: AbortSignal, workspaceFile?: string): Promise<ScheduleEvent | null> {
  const response = await fetch(`${API_BASE_URL}/home${eventPath(id)}/adjustments/${encodeURIComponent(adjustmentId)}`, {
    signal, cache: 'no-store', ...(workspaceFile && {
      headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile }, redirect: 'error',
    }),
  })
  if (workspaceFile) await requirePostingCardEditWorkspace(response, workspaceFile, signal)
  const value: unknown = await response.json().catch(() => null)
  if (response.status === 404 && record(value) && value.detail === 'home.adjustment_not_found') return null
  if (!response.ok || !exactEvent(value, id)) throw new HomeApiError('Could not read this event adjustment. Please retry.')
  return value
}

export async function adjustEvent(id: string, body: AdjustEventRequest, workspaceFile?: string): Promise<ScheduleEvent> {
  const unconfirmed = 'Save outcome unknown. Read the saved event before trying again.'
  let response: Response
  try {
    response = await fetch(`${API_BASE_URL}/home${eventPath(id)}${workspaceFile ? '/workspace-adjust' : ''}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json',
        ...(workspaceFile && { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile }),
      }, body: JSON.stringify(body), ...(workspaceFile && { redirect: 'error' }),
    })
  } catch {
    throw new HomeApiError(unconfirmed, true)
  }
  if (response.status === 409) {
    const value: unknown = await response.json().catch(() => null)
    if (workspaceFile && hasCardEditWorkspaceConflict(value)) {
      throw new HomeApiError('The local workspace changed. Reopen the original workspace and try again.')
    }
    if (record(value) && value.detail === 'home.event_revision_conflict') throw new HomeEventRevisionConflictError()
    if (record(value) && value.detail === 'home.event_revision_required') throw new HomeEventRevisionConflictError(true)
  }
  if (workspaceFile && (response.ok || response.status === 404)) {
    try { await requirePostingCardEditWorkspace(response, workspaceFile) }
    catch { throw new HomeApiError(unconfirmed, true) }
  }
  if (response.status === 422) throw new HomeApiError('Check the title, dates and selected job. Your draft is still here.')
  if (response.status === 404) throw new HomeApiError('This event or job is no longer available. Your draft is still here.')
  if (!response.ok) throw new HomeApiError(unconfirmed, true)
  const value: unknown = await response.json().catch(() => null)
  if (!exactEvent(value, id)) throw new HomeApiError(unconfirmed, true)
  return value
}

export const createApplication = (body: CreateApplicationRequest, workspaceFile?: string) =>
  request<ApplicationRecord>(workspaceFile ? '/applications/workspace-create' : '/applications', 'POST', application,
    body, undefined, undefined, workspaceFile)
export function getApplicationMaterials(id: string, signal?: AbortSignal, workspaceFile?: string) {
  const material = (version: unknown, body: unknown) => nullableText(version) && isSavedMaterialText(body) &&
    (body === null || (typeof version === 'string' && materialVersion(version) !== null))
  return request<ApplicationMaterials>(`/applications/${encodeURIComponent(id)}/materials`, 'GET',
    v => record(v) && v.application_id === id && material(v.cv_version, v.cv_text) &&
      material(v.cover_letter_version, v.cover_letter_text), undefined, signal, 'no-store', workspaceFile)
}
export const changeApplication = (id: string, status: ApplicationStatus) => request<ApplicationRecord>(`/applications/${encodeURIComponent(id)}`, 'PATCH', application, { status })

function exactStatusChange(value: unknown, id: string, cardKey: string, operation: ApplicationStatusChange): value is ApplicationStatusChangeReceipt {
  return record(value) && value.application_id === id && value.card_key === cardKey &&
    value.change_id === operation.change_id && value.status === operation.status && text(value.occurred_at) &&
    /(?:Z|[+-]\d{2}:\d{2})$/.test(value.occurred_at) && Number.isFinite(Date.parse(value.occurred_at))
}

export function changeApplicationInWorkspace(id: string, cardKey: string, body: ApplicationStatusChange, workspaceFile: string) {
  return request<ApplicationStatusChangeReceipt>(`/applications/${encodeURIComponent(id)}/workspace-status`,
    'PATCH', value => exactStatusChange(value, id, cardKey, body), body, undefined, undefined, workspaceFile)
}

export async function getApplicationStatusChangeReceipt(id: string, cardKey: string, body: ApplicationStatusChange, workspaceFile: string) {
  const response = await fetch(`${API_BASE_URL}/home/applications/${encodeURIComponent(id)}/status-changes/${encodeURIComponent(body.change_id)}`, {
    cache: 'no-store', redirect: 'error', headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile },
  })
  await requirePostingCardEditWorkspace(response, workspaceFile)
  const value: unknown = await response.json().catch(() => null)
  if (response.status === 404 && record(value) && value.detail === 'home.application_status_change_not_found') return null
  if (!response.ok || !exactStatusChange(value, id, cardKey, body)) {
    throw new HomeApiError('Could not verify this saved application status. Please retry.')
  }
  return value
}

export async function getApplicationJobs(workspaceFile?: string): Promise<PostingCard[]> {
  try {
    const cards = await listPostingCards(undefined, workspaceFile)
    if (!Array.isArray(cards) || !cards.every(card => isPostingCardResponse(card, card?.card_key))) {
      throw new Error('The saved jobs response could not be read.')
    }
    return cards
  } catch { throw new HomeApiError('Saved jobs could not be loaded. Please retry.') }
}
