import {
  formatDay, isObservationCohort, isObservationDay, isObservationSource, isObservationWorkplace, isObservedJob, regions, webUrl, workModes, workplacesFor,
} from './observations'
import type { ObservationCohort, ObservationSource, ObservedJob, Workplace } from './observations'
import { jobIdentityDistinctions } from '../postings/savedJobIdentity'
import { EXPECTED_CARD_EDIT_WORKSPACE_HEADER, readPostingCardEditWorkspace } from '../postings/cardEditWorkspace'

export type TrackingConditions = { region: keyof typeof regions | 'unknown' | null; role: string | null }
export type TrackingChoice = { state: 'active' | 'paused'; conditions: TrackingConditions }
export type TrackingScope = { source: ObservationSource; cohort: ObservationCohort }
export type TrackingSettings = TrackingScope & TrackingChoice & { revision: number }
export type SaveMarketTracking = TrackingChoice & { expected_revision: number; baseline_file_sha256?: string }
type SnapshotRef = { file_sha256: string; observed_on: string; imported_at: string }

export const changedFieldLabels = {
  title: 'Title', employer: 'Employer', role: 'Role', industry: 'Industry', source_url: 'Posting link',
  published_on: 'Publication date', region: 'Region', work_mode: 'Work mode', workplaces: 'Workplaces',
  posted_workplace_address: 'Employer-stated address',
} as const

type ChangedField = keyof typeof changedFieldLabels
export type PreviousFieldEvidence = {
  value: string | Workplace[]
  source_url: string
  source_record_url?: string
  observation: SnapshotRef
}

export type ObservationChange = {
  kind: 'new' | 'changed' | 'reposted'
  job: ObservedJob
  changed_fields: ChangedField[]
  prior_observation: SnapshotRef | null
  previous_published_on: string | null
  previous_evidence?: Partial<Record<ChangedField, PreviousFieldEvidence>>
}

export type MarketTracking = {
  settings: TrackingSettings | null
  latest: SnapshotRef | null
  comparison: { previous: SnapshotRef; current: SnapshotRef; changes: ObservationChange[] } | null
}

export type TrackingReviewStatus = 'pending' | 'handled' | 'later'
export type TrackingReviewItem = {
  snapshot: SnapshotRef
  change: ObservationChange
  status: TrackingReviewStatus
  revision: number
}
type TrackingReview = { tracking: MarketTracking; items: TrackingReviewItem[] }

const trackingUrl = 'http://127.0.0.1:8000/market/observation/tracking'
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const revision = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0

function isSnapshot(value: unknown): value is SnapshotRef {
  return record(value) && typeof value.file_sha256 === 'string' && /^[a-f0-9]{64}$/.test(value.file_sha256) &&
    isObservationDay(value.observed_on) && typeof value.imported_at === 'string' && Number.isFinite(Date.parse(value.imported_at))
}

function isChoice(value: unknown) {
  return record(value) && (value.state === 'active' || value.state === 'paused') && record(value.conditions) &&
    (value.conditions.region === null || value.conditions.region === 'unknown' ||
      (typeof value.conditions.region === 'string' && Object.hasOwn(regions, value.conditions.region))) &&
    (value.conditions.role === null || (typeof value.conditions.role === 'string' && value.conditions.role.trim() !== ''))
}

function isSettings(value: unknown): value is TrackingSettings {
  return record(value) && revision(value.revision) && isChoice(value) && isObservationSource(value.source) &&
    value.source.posting_id_namespace !== undefined && isObservationCohort(value.cohort)
}

function isPreviousFieldEvidence(field: string, evidence: unknown, observedOn: string) {
  if (!record(evidence) || !isSnapshot(evidence.observation) ||
    evidence.observation.observed_on >= observedOn || !webUrl(evidence.source_url) ||
    (evidence.source_record_url !== undefined && !webUrl(evidence.source_record_url))) return false
  const value = evidence.value
  if (field === 'workplaces') return Array.isArray(value) && value.length > 0 && value.every(isObservationWorkplace)
  if (typeof value !== 'string' || value.trim() === '') return false
  if (field === 'published_on') return isObservationDay(value)
  if (field === 'region') return Object.hasOwn(regions, value)
  if (field === 'work_mode') return Object.hasOwn(workModes, value)
  return field !== 'source_url' || webUrl(value)
}

function isChange(value: unknown, observedOn: string): value is ObservationChange {
  if (!record(value) || !isObservedJob(value.job) || !Array.isArray(value.changed_fields)) return false
  const fields = value.changed_fields
  if (!fields.every(field => typeof field === 'string' && Object.hasOwn(changedFieldLabels, field))) return false
  if (value.previous_evidence !== undefined && (!record(value.previous_evidence) ||
    !Object.entries(value.previous_evidence).every(([field, evidence]) =>
      fields.includes(field) && isPreviousFieldEvidence(field, evidence, observedOn)))) {
    return false
  }
  if (value.kind === 'new') {
    return value.changed_fields.length === 0 && value.prior_observation === null && value.previous_published_on === null &&
      value.job.published_on !== null
  }
  if (!value.changed_fields.length || !isSnapshot(value.prior_observation)) return false
  if (value.kind === 'changed') return value.previous_published_on === null || isObservationDay(value.previous_published_on)
  return value.kind === 'reposted' && value.changed_fields.includes('published_on') &&
    isObservationDay(value.job.published_on) && isObservationDay(value.previous_published_on)
}

function isTracking(value: unknown): value is MarketTracking {
  if (!record(value)) return false
  if (value.settings === null) return value.latest === null && value.comparison === null
  if (!isSettings(value.settings) || !(value.latest === null || isSnapshot(value.latest))) return false
  const comparison = value.comparison
  if (comparison === null) return true
  if (!record(comparison) || !isSnapshot(comparison.previous) || !isSnapshot(comparison.current)) return false
  const { current } = comparison
  return comparison.previous.observed_on < current.observed_on && value.latest?.file_sha256 === current.file_sha256 &&
    Array.isArray(comparison.changes) && comparison.changes.every(change => isChange(change, current.observed_on)) &&
    new Set(comparison.changes.map(change => change.job.source_posting_id)).size === comparison.changes.length
}

export function sameTrackingScope(left: TrackingScope, right: TrackingScope) {
  return left.source.url === right.source.url && left.source.posting_id_namespace === right.source.posting_id_namespace &&
    left.cohort.label === right.cohort.label && left.cohort.method_version === right.cohort.method_version &&
    left.cohort.country_code === right.cohort.country_code
}

export function sameTrackingConditions(left: TrackingConditions, right: TrackingConditions) {
  return left.region === right.region && left.role === right.role
}

export function sameReviewTrackingSettings(left: TrackingSettings | null, right: TrackingSettings | null) {
  return left === right || (left !== null && right !== null &&
    left.revision === right.revision && left.state === right.state &&
    sameTrackingScope(left, right) && sameTrackingConditions(left.conditions, right.conditions))
}

export class MarketTrackingError extends Error {}

export class MarketTrackingWorkspaceError extends MarketTrackingError {
  constructor() {
    super('Could not verify the original workspace. Reopen it and read saved tracking.')
  }
}

async function readValue(response: Response): Promise<MarketTracking> {
  const value: unknown = await response.json().catch(() => null)
  if (response.ok && isTracking(value)) return value
  throw new Error('Could not read valid observation tracking. Try again.')
}

export async function getMarketTracking(signal: AbortSignal, workspaceFile?: string) {
  const response = await fetch(trackingUrl, { signal, cache: 'no-store', ...(workspaceFile && {
    headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile }, redirect: 'error',
  }) })
  if (workspaceFile && (response.status === 409 || (response.ok && readPostingCardEditWorkspace(response) !== workspaceFile))) {
    throw new MarketTrackingWorkspaceError()
  }
  return readValue(response)
}

export async function saveMarketTracking(body: SaveMarketTracking, signal: AbortSignal, workspaceFile?: string) {
  const uncertain = 'Could not confirm the tracking change. Read saved tracking before another save.'
  let response: Response
  try {
    response = await fetch(workspaceFile ? `${trackingUrl}/workspace-save` : trackingUrl, {
      method: 'PUT', headers: { 'Content-Type': 'application/json',
        ...(workspaceFile && { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile }),
      }, body: JSON.stringify(body), signal, ...(workspaceFile && { redirect: 'error' }),
    })
  } catch {
    throw new MarketTrackingError(uncertain)
  }
  if (response.status === 409) {
    const value: unknown = await response.json().catch(() => null)
    const detail = record(value) ? value.detail : null
    const code = record(detail) ? detail.code : detail
    if (workspaceFile && code === 'market.tracking_workspace_changed') throw new MarketTrackingWorkspaceError()
    if (code === 'market.tracking_revision_conflict') {
      throw new MarketTrackingError('Saved tracking changed. Read the saved settings before trying again.')
    }
    if (code === 'market.tracking_baseline_conflict' || code === 'market.tracking_baseline_ineligible') {
      throw new MarketTrackingError('The baseline observation changed or is ineligible. Refresh observations and read saved tracking before trying again.')
    }
    throw new MarketTrackingError(uncertain)
  }
  if (workspaceFile && (response.status === 404 || (response.ok && readPostingCardEditWorkspace(response) !== workspaceFile))) {
    throw new MarketTrackingWorkspaceError()
  }
  if (response.status === 422) throw new MarketTrackingError('Check the tracking conditions and try again.')
  try {
    const saved = await readValue(response)
    if (!saved.settings || saved.settings.state !== body.state || !sameTrackingConditions(saved.settings.conditions, body.conditions) ||
      saved.settings.revision < body.expected_revision || saved.settings.revision > body.expected_revision + 1) {
      throw new Error('The receipt does not match the requested tracking change.')
    }
    return saved
  } catch {
    throw new MarketTrackingError(uncertain)
  }
}

export function trackingReviewKey({ snapshot, change }: TrackingReviewItem) {
  return `${snapshot.file_sha256}:${change.job.source_posting_id}`
}

export function isReviewItem(value: unknown): value is TrackingReviewItem {
  return record(value) && isSnapshot(value.snapshot) && isChange(value.change, value.snapshot.observed_on) &&
    (value.status === 'pending' || value.status === 'handled' || value.status === 'later') &&
    Number.isSafeInteger(value.revision) && Number(value.revision) >= 0
}

const reviewReadFailure = 'Could not read the saved review. Try again.'
const reviewWriteFailure = 'Could not confirm the saved status. Read the saved review before choosing again.'
export const reviewSettingsChanged = 'Saved tracking conditions changed. Use Refresh tracking to review the current conditions.'
const reviewBatchChanged = 'A newer tracked observation is available. Read the saved review before choosing again.'

async function readReviewResponse(response: Response, workspaceFile: string, failure: string) {
  const value: unknown = await response.json().catch(() => null)
  if (response.ok && readPostingCardEditWorkspace(response) === workspaceFile) return value
  const detail = record(value) ? value.detail : null
  const code = record(detail) ? detail.code : detail
  if (response.ok || code === 'market.tracking_workspace_changed') {
    throw new MarketTrackingError('Could not verify the original workspace. Reopen it and read the saved review.')
  }
  if (code === 'market.tracking_review_settings_conflict') throw new MarketTrackingError(reviewSettingsChanged)
  if (code === 'market.tracking_review_batch_conflict') throw new MarketTrackingError(reviewBatchChanged)
  if (code === 'market.tracking_review_revision_conflict' || code === 'market.tracking_review_item_missing') {
    throw new MarketTrackingError('The saved review changed. Read the latest status before choosing again.')
  }
  throw new MarketTrackingError(failure)
}

export async function getMarketTrackingReview(workspaceFile: string, signal: AbortSignal): Promise<TrackingReview> {
  const response = await fetch(`${trackingUrl}/review`, {
    headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile }, signal, cache: 'no-store', redirect: 'error',
  })
  const value = await readReviewResponse(response, workspaceFile, reviewReadFailure)
  if (!record(value) || !Array.isArray(value.items) || !value.items.every(isReviewItem) ||
    !isTracking(value.tracking) ||
    (value.tracking.settings === null && value.items.length > 0) ||
    new Set(value.items.map(trackingReviewKey)).size !== value.items.length) {
    throw new MarketTrackingError(reviewReadFailure)
  }
  return { items: value.items, tracking: value.tracking }
}

export async function saveMarketTrackingReview(item: TrackingReviewItem, status: TrackingReviewStatus,
  tracking: { revision: number; latestFile: string }, workspaceFile: string, signal: AbortSignal) {
  const response = await fetch(`${trackingUrl}/review`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile },
    body: JSON.stringify({ file_sha256: item.snapshot.file_sha256, posting_id: item.change.job.source_posting_id,
      status, expected_revision: item.revision, expected_tracking_revision: tracking.revision,
      expected_latest_file_sha256: tracking.latestFile }), signal, cache: 'no-store', redirect: 'error',
  })
  const saved = await readReviewResponse(response, workspaceFile, reviewWriteFailure)
  if (!isReviewItem(saved) || trackingReviewKey(saved) !== trackingReviewKey(item) ||
    saved.snapshot.observed_on !== item.snapshot.observed_on || saved.status !== status || saved.revision !== item.revision + 1) {
    throw new MarketTrackingError(reviewWriteFailure)
  }
  return saved
}

export type RowDistinction = { detail: string; label: string }

export function trackedChangeDistinctions(rows: { key: string; change: ObservationChange; observedOn: string }[]) {
  const postingIds = new Map(rows.map(({ key, change }) => [key, change.job.source_posting_id]))
  const distinctions = jobIdentityDistinctions(rows.map(({ key, change: { job } }) => {
    const places = workplacesFor(job)
    const worksite = places.length === 1 && places[0].workplace.precision === 'worksite' ? places[0].workplace.label : null
    return { cardKey: key, title: job.title, company: job.employer ?? '',
      address: job.posted_workplace_address ?? worksite, jobId: job.source_posting_id }
  }), key => `Posting ID: ${postingIds.get(key)}`)
  const result = new Map<string, RowDistinction>()
  for (const { key, change: { job }, observedOn } of rows) {
    const detail = distinctions.get(key)
    if (detail) result.set(key, { detail, label: `${job.title} · ${detail} · Observed ${formatDay(observedOn)}` })
  }
  return result
}
