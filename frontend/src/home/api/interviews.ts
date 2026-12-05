import type { CreateEventRequest, ScheduleEvent } from '../types/home'
import { EXPECTED_CARD_EDIT_WORKSPACE_HEADER, PostingCardEditWorkspaceError, requirePostingCardEditWorkspace } from '../../postings/cardEditWorkspace'

const API = 'http://127.0.0.1:8000/home/applications'
export const maxInterviewNoteLength = 8_000

export type InterviewNote = { text: string; revision: number }
export type InterviewNoteKind = 'preparation' | 'reflection'
type InterviewCreation = CreateEventRequest & {
  application_id: string
  card_key: string
  kind: 'interview'
  ends_at: string | null
  cancelled: boolean
}
export type ApplicationInterview = {
  event: ScheduleEvent & InterviewCreation
  creation: InterviewCreation
  preparation: InterviewNote | null
  reflection?: InterviewNote | null
}
type ApplicationInterviewList = { application_id: string; interviews: ApplicationInterview[] }
type InterviewNoteIssue = 'originalFile' | 'unavailable' | 'invalid' | 'changed' | 'unconfirmed'

export class InterviewNoteError extends Error {
  readonly needsRead: boolean
  readonly issue: InterviewNoteIssue

  constructor(message: string, needsRead = false, issue: InterviewNoteIssue = 'unconfirmed') {
    super(message)
    this.needsRead = needsRead
    this.issue = issue
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): value is string => typeof value === 'string'
const timestamp = (value: unknown): value is string => text(value) &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) && Number.isFinite(Date.parse(value))

export function normalizeInterviewNote(value: string) {
  for (const character of value) {
    const code = character.charCodeAt(0)
    // Python also treats the four information separators as whitespace.
    if ((code < 28 || code > 31) && !/\p{White_Space}/u.test(character)) return value
  }
  return ''
}

function isInterviewNote(value: unknown): value is InterviewNote {
  return record(value) && text(value.text) && Number.isSafeInteger(value.revision) && Number(value.revision) > 0
}

function isInterviewCreation(event: unknown, applicationId: string): event is InterviewCreation {
  return record(event) && event.application_id === applicationId && event.kind === 'interview' &&
    text(event.event_id) && event.event_id !== '' && text(event.title) && event.title !== '' &&
    timestamp(event.starts_at) && (event.ends_at === null || timestamp(event.ends_at)) &&
    text(event.card_key) && event.card_key !== '' && typeof event.cancelled === 'boolean'
}

function isInterview(value: unknown, applicationId: string): value is ApplicationInterview {
  if (!record(value) || !record(value.event)) return false
  const { event, creation } = value
  return timestamp(event.created_at) && isInterviewCreation(event, applicationId) && isInterviewCreation(creation, applicationId) &&
    event.event_id === creation.event_id && event.card_key === creation.card_key &&
    (value.preparation === null || isInterviewNote(value.preparation)) &&
    (value.reflection == null || isInterviewNote(value.reflection))
}

function isInterviewList(value: unknown, applicationId: string): value is ApplicationInterviewList {
  if (!record(value) || value.application_id !== applicationId || !Array.isArray(value.interviews)) return false
  const keys = new Set<string>()
  return value.interviews.every((entry: unknown) => {
    if (!isInterview(entry, applicationId) || keys.has(entry.event.event_id)) return false
    keys.add(entry.event.event_id)
    return true
  })
}

const interviewsUrl = (applicationId: string) => `${API}/${encodeURIComponent(applicationId)}/interviews`

async function verifyInterviewWorkspace(response: Response, workspaceFile: string, signal?: AbortSignal) {
  try {
    await requirePostingCardEditWorkspace(response, workspaceFile, signal)
  } catch (error) {
    if (!(error instanceof PostingCardEditWorkspaceError)) throw error
    throw new InterviewNoteError(error.issue === 'workspace-changed'
      ? 'The local workspace changed. Reopen the original workspace and try again.'
      : 'Could not verify the original workspace. Try again.', true, 'originalFile')
  }
}

export async function getApplicationInterviews(applicationId: string, signal?: AbortSignal, workspaceFile?: string): Promise<ApplicationInterviewList> {
  const response = await fetch(interviewsUrl(applicationId), { signal, cache: 'no-store', ...(workspaceFile && {
    headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile }, redirect: 'error',
  }) })
  if (workspaceFile) await verifyInterviewWorkspace(response, workspaceFile, signal)
  if (!response.ok) throw new Error('Could not load interview sessions. Please retry.')
  const value: unknown = await response.json().catch(() => null)
  if (!isInterviewList(value, applicationId)) throw new Error('Could not read valid interview sessions. Please retry.')
  return value
}

export function getSavedInterviewReflection(applicationId: string, eventId: string, signal: AbortSignal, workspaceFile?: string): Promise<InterviewNote> {
  return getSavedInterviewNote(applicationId, eventId, 'reflection', signal, workspaceFile)
}

export function getSavedInterviewPreparation(applicationId: string, eventId: string, signal: AbortSignal, workspaceFile?: string): Promise<InterviewNote> {
  return getSavedInterviewNote(applicationId, eventId, 'preparation', signal, workspaceFile)
}

async function getSavedInterviewNote(
  applicationId: string, eventId: string, kind: InterviewNoteKind, signal: AbortSignal, workspaceFile?: string,
): Promise<InterviewNote> {
  const unavailable = `Could not read the saved ${kind}. Try again.`
  const response = await fetch(`${interviewsUrl(applicationId)}/${encodeURIComponent(eventId)}/${kind}`, {
    signal, cache: 'no-store', redirect: 'error',
    ...(workspaceFile && { headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile } }),
  })
    .catch(() => { throw new Error(unavailable) })
  if (workspaceFile) await requirePostingCardEditWorkspace(response, workspaceFile, signal)
  if (response.status === 404) throw new Error(`The saved ${kind} is no longer available.`)
  if (!response.ok) throw new Error(unavailable)
  const value: unknown = await response.json().catch(() => null)
  if (!record(value) || value.application_id !== applicationId || value.event_id !== eventId
    || !isInterviewNote(value) || !normalizeInterviewNote(value.text) || [...value.text].length > maxInterviewNoteLength) {
    throw new Error(`Could not verify the saved ${kind}. Try again.`)
  }
  return { text: value.text, revision: value.revision }
}

export async function saveInterviewNote(
  applicationId: string, eventId: string, kind: InterviewNoteKind, draft: string, expectedRevision: number, workspaceFile?: string,
): Promise<InterviewNote> {
  const text = normalizeInterviewNote(draft)
  const unconfirmed = `Could not confirm this save. Read saved ${kind} before trying again.`
  let response: Response
  try {
    response = await fetch(`${interviewsUrl(applicationId)}/${encodeURIComponent(eventId)}/${kind}${workspaceFile ? '/workspace-save' : ''}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json',
        ...(workspaceFile && { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile }),
      }, ...(workspaceFile && { redirect: 'error' }),
      body: JSON.stringify({ text, expected_revision: expectedRevision }),
    })
  } catch {
    throw new InterviewNoteError(unconfirmed, true)
  }

  if (workspaceFile) await verifyInterviewWorkspace(response, workspaceFile)

  if (response.status === 409) {
    throw new InterviewNoteError(`Saved ${kind} changed. Read the saved version before trying again.`, true, 'changed')
  }
  if (response.status === 404) {
    throw new InterviewNoteError('This interview is no longer available. Your draft is still here.', true, 'unavailable')
  }
  if (response.status === 422) throw new InterviewNoteError(`Check your ${kind} notes and try again.`, false, 'invalid')
  if (!response.ok) throw new InterviewNoteError(unconfirmed, true)

  const value: unknown = await response.json().catch(() => null)
  if (workspaceFile && (!record(value) || value.application_id !== applicationId || value.event_id !== eventId)) {
    throw new InterviewNoteError(unconfirmed, true)
  }
  if (!isInterviewNote(value) || value.text !== text || value.revision < expectedRevision || value.revision > expectedRevision + 1) {
    throw new InterviewNoteError(unconfirmed, true)
  }
  return { text: value.text, revision: value.revision }
}
