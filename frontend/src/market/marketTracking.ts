import { isObservationCohort, isObservationDay, isObservationSource, isObservedJob, regions } from './observations'
import type { ObservationCohort, ObservationSource, ObservedJob } from './observations'

export type TrackingConditions = { region: keyof typeof regions | 'unknown' | null; role: string | null }
export type TrackingChoice = { state: 'active' | 'paused'; conditions: TrackingConditions }
export type TrackingScope = { source: ObservationSource; cohort: ObservationCohort }
export type TrackingSettings = TrackingScope & TrackingChoice & { revision: number }
export type SaveMarketTracking = TrackingChoice & { expected_revision: number; baseline_file_sha256?: string }
type SnapshotRef = { file_sha256: string; observed_on: string; imported_at: string }

export const changedFieldLabels = {
  title: 'Title', employer: 'Employer', role: 'Role', industry: 'Industry', source_url: 'Posting link',
  published_on: 'Publication date', region: 'Region', work_mode: 'Work mode', workplaces: 'Workplaces',
} as const

export type ObservationChange = {
  kind: 'new' | 'changed' | 'reposted'
  job: ObservedJob
  changed_fields: (keyof typeof changedFieldLabels)[]
  prior_observation: SnapshotRef | null
  previous_published_on: string | null
}

export type MarketTracking = {
  settings: TrackingSettings | null
  latest: SnapshotRef | null
  comparison: { previous: SnapshotRef; current: SnapshotRef; changes: ObservationChange[] } | null
}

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

function isChange(value: unknown): value is ObservationChange {
  if (!record(value) || !isObservedJob(value.job) || !Array.isArray(value.changed_fields) ||
    !value.changed_fields.every(field => typeof field === 'string' && Object.hasOwn(changedFieldLabels, field))) return false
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
  return record(comparison) && isSnapshot(comparison.previous) && isSnapshot(comparison.current) &&
    comparison.previous.observed_on < comparison.current.observed_on && value.latest?.file_sha256 === comparison.current.file_sha256 &&
    Array.isArray(comparison.changes) && comparison.changes.every(isChange) &&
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

export class MarketTrackingError extends Error {}

async function readValue(response: Response): Promise<MarketTracking> {
  const value: unknown = await response.json().catch(() => null)
  if (response.ok && isTracking(value)) return value
  throw new Error('Could not read valid observation tracking. Try again.')
}

export async function getMarketTracking(signal: AbortSignal) {
  return readValue(await fetch(trackingUrl, { signal, cache: 'no-store' }))
}

export async function saveMarketTracking(body: SaveMarketTracking, signal: AbortSignal) {
  const uncertain = 'Could not confirm the tracking change. Read saved tracking before another save.'
  let response: Response
  try {
    response = await fetch(trackingUrl, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
    })
  } catch {
    throw new MarketTrackingError(uncertain)
  }
  if (response.status === 409) {
    const value: unknown = await response.json().catch(() => null)
    const detail = record(value) ? value.detail : null
    const code = record(detail) ? detail.code : detail
    if (code === 'market.tracking_revision_conflict') {
      throw new MarketTrackingError('Saved tracking changed. Read the saved settings before trying again.')
    }
    if (code === 'market.tracking_baseline_conflict' || code === 'market.tracking_baseline_ineligible') {
      throw new MarketTrackingError('The baseline observation changed or is ineligible. Refresh observations and read saved tracking before trying again.')
    }
    throw new MarketTrackingError(uncertain)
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
