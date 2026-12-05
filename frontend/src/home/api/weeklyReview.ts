import { EXPECTED_CARD_EDIT_WORKSPACE_HEADER, readPostingCardEditWorkspace } from '../../postings/cardEditWorkspace'
import { isObservationCohort, isObservationSource, regions } from '../../market/observations'
import { isMarketDecision } from '../../market/decisions'
import type { MarketDecision } from '../../market/decisions'
import { isReviewItem, trackingReviewKey } from '../../market/marketTracking'
import type { TrackingConditions, TrackingReviewItem, TrackingSettings } from '../../market/marketTracking'
import { assessmentTimeZone, isApplicationAssessment, isApplicationDate, isUuid } from './applicationAssessment'
import type { ApplicationAssessment, ScheduleEvent } from '../types/home'

type TrackingSnapshot = { file_sha256: string; observed_on: string; imported_at: string }
export type WeeklyReviewApplication = {
  application_id: string; card_key: string; applied_on: string
  cv_version: string | null; cover_letter_version: string | null
  has_cv_text: boolean; has_cover_letter_text: boolean
  assessment: ApplicationAssessment | null
}
export type WeeklyReviewInterview = {
  event: ScheduleEvent & { kind: 'interview'; application_id: string; card_key: string; revision: number }
  application: WeeklyReviewApplication
}
export type WeeklyReviewFeedback = WeeklyReviewInterview & { reflection: { text: string; revision: number } }
export type WeeklyReviewEntry = {
  kind: 'card' | 'application' | 'event'; record_id: string; card_key: string; on: string
  title: string | null; company: string | null; interview_application_id: string | null
}
export type WeeklyReviewReceipt = {
  operation_id: string
  week_start: string
  revision: number
  saved_at: string
  note: string
  feedback: WeeklyReviewFeedback | null
  previous_conditions: TrackingConditions
  conditions: TrackingConditions
  tracking_revision: number
  tracking_snapshot: TrackingSnapshot
  applies_from: string
}
export type WeeklyReviewRead = {
  week_start: string
  week_revision: number
  interviews: WeeklyReviewFeedback[]
  interviews_without_feedback?: WeeklyReviewInterview[]
  interview_decisions?: Record<string, MarketDecision[]>
  reviews: WeeklyReviewReceipt[]
  tracking: { settings: TrackingSettings; latest: TrackingSnapshot } | null
  market?: WeeklyReviewMarket
  progress?: WeeklyReviewEntry[]
  upcoming?: WeeklyReviewEntry[]
}
export type WeeklyReviewMarket = {
  handled: { handled_at: string; item: TrackingReviewItem; applications: WeeklyReviewApplication[]; decision_ids: string[] }[]
  decisions: { decision: MarketDecision; applications: WeeklyReviewApplication[] }[]
  undated_handled_count: number
}
export type SaveWeeklyReview = {
  operation_id: string
  expected_week_revision: number
  note: string
  event_id: string | null
  expected_event_revision: number | null
  expected_reflection_revision: number | null
  expected_tracking_revision: number
  expected_tracking_file_sha256: string
  conditions: TrackingConditions
}

const api = 'http://127.0.0.1:8000/home/weekly-review'
const berlinDayFormat = new Intl.DateTimeFormat('en', {
  timeZone: assessmentTimeZone, calendar: 'gregory', numberingSystem: 'latn',
  year: 'numeric', month: '2-digit', day: '2-digit',
})

export function berlinReviewDay(date: Date) {
  const { year, month, day } = Object.fromEntries(berlinDayFormat.formatToParts(date).map(({ type, value }) => [type, value]))
  return `${year.padStart(4, '0')}-${month}-${day}`
}
export function addReviewDays(day: string, days: number) {
  const date = new Date(day)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}
export function currentReviewWeek(now = new Date()) {
  const day = berlinReviewDay(now)
  return addReviewDays(day, -((new Date(day).getUTCDay() + 6) % 7))
}
export function isReviewWeek(value: unknown): value is string {
  return isApplicationDate(value) && value >= '0001-01-01' && value <= '9999-12-24' && new Date(value).getUTCDay() === 1
}

const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown): v is string => typeof v === 'string'
const nullableText = (v: unknown) => v === null || text(v)
const count = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0
const revision = (v: unknown) => count(v) && Number(v) > 0
const digest = (v: unknown) => text(v) && /^[a-f0-9]{64}$/.test(v)
const instant = (v: unknown): v is string => text(v) && /(?:Z|[+-]\d{2}:\d{2})$/i.test(v) && Number.isFinite(Date.parse(v))

function conditions(v: unknown): v is TrackingConditions {
  return record(v) && (v.region === null || v.region === 'unknown' || (text(v.region) && Object.hasOwn(regions, v.region))) &&
    (v.role === null || (text(v.role) && v.role.trim() !== ''))
}
function snapshot(v: unknown): v is TrackingSnapshot {
  return record(v) && digest(v.file_sha256) && isApplicationDate(v.observed_on) && instant(v.imported_at)
}
function tracking(v: unknown) {
  return record(v) && record(v.settings) && revision(v.settings.revision) &&
    (v.settings.state === 'active' || v.settings.state === 'paused') && conditions(v.settings.conditions) &&
    isObservationSource(v.settings.source) && isObservationCohort(v.settings.cohort) && snapshot(v.latest)
}
function application(v: unknown): v is WeeklyReviewApplication {
  return record(v) && isUuid(v.application_id) && isUuid(v.card_key) && isApplicationDate(v.applied_on) &&
    nullableText(v.cv_version) && nullableText(v.cover_letter_version) &&
    typeof v.has_cv_text === 'boolean' && typeof v.has_cover_letter_text === 'boolean' &&
    (v.assessment === null || isApplicationAssessment(v.assessment))
}
function inReviewWeek(value: unknown, week: string) {
  if (!instant(value)) return false
  const day = berlinReviewDay(new Date(value))
  return day >= week && day < addReviewDays(week, 7)
}
function interview(v: unknown, week: string): v is WeeklyReviewInterview {
  if (!record(v) || !application(v.application) || !record(v.event)) return false
  const { application: saved, event } = v
  return inReviewWeek(event.starts_at, week) &&
    isUuid(event.event_id) && event.kind === 'interview' && text(event.title) && event.title.trim() !== '' &&
    instant(event.created_at) && (event.ends_at === null || instant(event.ends_at)) &&
    typeof event.cancelled === 'boolean' && count(event.revision) &&
    event.application_id === saved.application_id && event.card_key === saved.card_key
}
function feedback(v: unknown, week: string): v is WeeklyReviewFeedback {
  if (!record(v) || !record(v.reflection)) return false
  const { reflection } = v
  return interview(v, week) && text(reflection.text) && reflection.text.trim() !== '' && revision(reflection.revision)
}

function applications(v: unknown): v is WeeklyReviewApplication[] {
  return Array.isArray(v) && v.every(application) && new Set(v.map(item => item.application_id)).size === v.length
}
function marketActivity(v: unknown, week: string): v is WeeklyReviewMarket {
  if (!record(v) || !count(v.undated_handled_count) || !Array.isArray(v.handled) || !Array.isArray(v.decisions)) return false
  if (!v.handled.every(row => record(row) && inReviewWeek(row.handled_at, week) &&
    isReviewItem(row.item) && row.item.status === 'handled' && applications(row.applications) &&
    Array.isArray(row.decision_ids) && row.decision_ids.every(isUuid) &&
    new Set(row.decision_ids).size === row.decision_ids.length)) return false
  if (!v.decisions.every(row => {
    if (!record(row) || !isMarketDecision(row.decision) || !inReviewWeek(row.decision.captured_at, week) ||
      !applications(row.applications)) return false
    const chosen = row.decision[row.decision.chosen_side]
    return row.applications.every(item => item.card_key === chosen.card_key)
  })) return false
  const decisionIds = new Set(v.decisions.map(row => row.decision.decision_id))
  return decisionIds.size === v.decisions.length &&
    new Set(v.handled.map(row => trackingReviewKey(row.item))).size === v.handled.length &&
    v.handled.every(row => row.decision_ids.every((id: string) => decisionIds.has(id)))
}

function receipt(v: unknown, week: string): v is WeeklyReviewReceipt {
  return record(v) && v.week_start === week && isUuid(v.operation_id) && revision(v.revision) &&
    instant(v.saved_at) && v.applies_from === berlinReviewDay(new Date(v.saved_at)) &&
    text(v.note) && v.note.trim() !== '' && (v.feedback === null || feedback(v.feedback, week)) &&
    conditions(v.previous_conditions) && conditions(v.conditions) && revision(v.tracking_revision) &&
    snapshot(v.tracking_snapshot)
}
export function weeklyInterviewKey({ event }: WeeklyReviewInterview) {
  return `${event.event_id}:${event.revision}`
}
function interviewDecisions(value: unknown, linked: WeeklyReviewInterview[]) {
  if (!record(value)) return false
  const interviews = new Map(linked.map(item => [weeklyInterviewKey(item), item]))
  return Object.entries(value).every(([id, items]) => {
    const original = interviews.get(id)
    const assessment = original?.application.assessment
    if (!assessment || !Array.isArray(items) || !items.length || !items.every(isMarketDecision)) return false
    return new Set(items.map(item => item.decision_id)).size === items.length && items.every(item => {
      const chosen = item[item.chosen_side]
      return chosen.card_key === original.application.card_key && chosen.match_id === assessment.match_id &&
        chosen.revision === assessment.revision && Date.parse(item.captured_at) <= Date.parse(original.event.starts_at)
    })
  })
}
function reviewRead(v: unknown, week: string): v is WeeklyReviewRead {
  if (!record(v) || v.week_start !== week || !count(v.week_revision)) return false
  const { interviews, interviews_without_feedback: withoutFeedback = [], reviews } = v
  if (!Array.isArray(interviews) || !interviews.every(item => feedback(item, week)) ||
    !Array.isArray(withoutFeedback) || !withoutFeedback.every(item => interview(item, week)) ||
    !Array.isArray(reviews) || !reviews.every((item, index) => receipt(item, week) && item.revision === Number(v.week_revision) - index)) return false
  const currentSessions = [...interviews, ...withoutFeedback]
  const linked = [...currentSessions, ...reviews.flatMap(review => review.feedback ? [review.feedback] : [])]
  return new Set(currentSessions.map(item => item.event.event_id)).size === currentSessions.length &&
    reviews.length === v.week_revision && new Set(reviews.map(item => item.operation_id)).size === reviews.length &&
    (v.tracking === null || tracking(v.tracking)) && (v.market === undefined || marketActivity(v.market, week)) &&
    (v.progress === undefined || (Array.isArray(v.progress) && v.progress.every(item =>
      reviewEntry(item) && item.on >= week && item.on < addReviewDays(week, 7)))) &&
    (v.upcoming === undefined || (Array.isArray(v.upcoming) && v.upcoming.every(item => reviewEntry(item) && item.kind !== 'application'))) &&
    (v.interview_decisions === undefined || interviewDecisions(v.interview_decisions, linked))
}

function reviewEntry(value: unknown): value is WeeklyReviewEntry {
  return record(value) && (value.kind === 'card' || value.kind === 'application' || value.kind === 'event') &&
    isUuid(value.record_id) && isUuid(value.card_key) && isApplicationDate(value.on) &&
    nullableText(value.title) && nullableText(value.company) &&
    (value.kind === 'event' ? isUuid(value.interview_application_id) : value.interview_application_id === null)
}

export function confirmsWeeklyReview(received: WeeklyReviewReceipt, request: SaveWeeklyReview) {
  const { feedback, previous_conditions, conditions: saved } = received
  const conditionsChanged = saved.region !== previous_conditions.region || saved.role !== previous_conditions.role
  return received.operation_id === request.operation_id && received.revision === request.expected_week_revision + 1 &&
    received.note === request.note && (feedback?.event.event_id ?? null) === request.event_id &&
    (feedback?.event.revision ?? null) === request.expected_event_revision &&
    (feedback?.reflection.revision ?? null) === request.expected_reflection_revision &&
    saved.region === request.conditions.region && saved.role === request.conditions.role &&
    received.tracking_revision === request.expected_tracking_revision + Number(conditionsChanged) &&
    received.tracking_snapshot.file_sha256 === request.expected_tracking_file_sha256
}

const conflicts = {
  'home.weekly_review_revision_conflict': 'revisionConflict',
  'home.weekly_review_feedback_changed': 'feedbackConflict',
  'home.weekly_review_tracking_changed': 'trackingConflict',
  'home.weekly_review_tracking_required': 'noTrackingSave',
  'home.weekly_review_id_conflict': 'saveConflict',
} as const

export type WeeklyReviewErrorCode =
  | typeof conflicts[keyof typeof conflicts]
  | 'readFailed' | 'saveFailed' | 'originalFile' | 'differentFile' | 'invalidReview' | 'invalidWeek'

export class WeeklyReviewError extends Error {
  readonly code: WeeklyReviewErrorCode
  readonly uncertain: boolean
  readonly workspaceChanged: boolean

  constructor(code: WeeklyReviewErrorCode, { uncertain = false, workspaceChanged = false } = {}) {
    super(code)
    this.code = code
    this.uncertain = uncertain
    this.workspaceChanged = workspaceChanged
  }
}

async function request(week: string, workspaceFile: string, signal: AbortSignal, body?: SaveWeeklyReview) {
  const saving = body !== undefined
  const response = await fetch(`${api}?${new URLSearchParams({ week_start: week })}`, {
    method: saving ? 'POST' : 'GET', signal, cache: 'no-store', redirect: 'error',
    headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile, ...(saving && { 'Content-Type': 'application/json' }) },
    ...(saving && { body: JSON.stringify(body) }),
  }).catch(() => { throw new WeeklyReviewError(saving ? 'saveFailed' : 'readFailed', { uncertain: saving }) })
  const value: unknown = await response.json().catch(() => null)
  signal.throwIfAborted()
  if (response.ok) {
    if (readPostingCardEditWorkspace(response) === workspaceFile) return value
    throw new WeeklyReviewError('originalFile', { uncertain: saving })
  }
  const code = record(value) && text(value.detail) ? value.detail : ''
  if (code === 'posting.card_edit_workspace_changed') {
    throw new WeeklyReviewError('differentFile', { workspaceChanged: true })
  }
  if (response.status === 409 && Object.hasOwn(conflicts, code)) throw new WeeklyReviewError(conflicts[code as keyof typeof conflicts])
  if (response.status === 422) {
    throw new WeeklyReviewError(saving ? 'invalidReview' : 'invalidWeek')
  }
  throw new WeeklyReviewError(saving ? 'saveFailed' : 'readFailed', { uncertain: saving })
}

export async function getWeeklyReview(week: string, workspaceFile: string, signal: AbortSignal) {
  const value = await request(week, workspaceFile, signal)
  if (!reviewRead(value, week)) throw new WeeklyReviewError('readFailed')
  return value
}
export async function saveWeeklyReview(week: string, workspaceFile: string, body: SaveWeeklyReview, signal: AbortSignal) {
  const value = await request(week, workspaceFile, signal, body)
  if (!receipt(value, week) || !confirmsWeeklyReview(value, body)) throw new WeeklyReviewError('saveFailed', { uncertain: true })
  return value
}
