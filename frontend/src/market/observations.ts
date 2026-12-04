import { CONFIRM_CARD_EDIT_WORKSPACE_HEADER, EXPECTED_CARD_EDIT_WORKSPACE_HEADER, readPostingCardEditWorkspace } from '../postings/cardEditWorkspace'
import { formatDate } from '../presentation'

export const regions = {
  'DE-BW': 'Baden-Württemberg', 'DE-BY': 'Bayern', 'DE-BE': 'Berlin', 'DE-BB': 'Brandenburg',
  'DE-HB': 'Bremen', 'DE-HH': 'Hamburg', 'DE-HE': 'Hessen', 'DE-MV': 'Mecklenburg-Vorpommern',
  'DE-NI': 'Niedersachsen', 'DE-NW': 'Nordrhein-Westfalen', 'DE-RP': 'Rheinland-Pfalz', 'DE-SL': 'Saarland',
  'DE-SN': 'Sachsen', 'DE-ST': 'Sachsen-Anhalt', 'DE-SH': 'Schleswig-Holstein', 'DE-TH': 'Thüringen',
} as const

export const workModes = {
  onsite: 'On-site', hybrid: 'Hybrid', remote: 'Remote', field_based: 'Field-based', other: 'Other work mode',
} as const

export const precisionLabels = { worksite: 'Workplace', city: 'Approximate city', region: 'Approximate region' } as const

export type ObservedPeriod = 'previous' | 'current' | 'outside' | 'unknown' | 'after_observation'
export type ObservationWindow = { start_on: string; end_before: string; complete: boolean }
export type Workplace = {
  latitude: number; longitude: number; label: string; precision: keyof typeof precisionLabels; source_url: string
  region?: keyof typeof regions
}
export type ObservedJob = {
  source_posting_id: string
  title: string
  employer: string | null
  role: string
  industry: string | null
  source_url: string
  source_record_url?: string
  posted_workplace_address?: string
  published_on: string | null
  region: keyof typeof regions | null
  work_mode: keyof typeof workModes | null
  workplace: Workplace | null
  workplaces?: Workplace[]
  card_key: string | null
  period: ObservedPeriod
}
export type ObservationSource = {
  name: string; url: string; reuse_basis: 'licensed' | 'user-provided'; license_url: string | null; attribution: string | null
  posting_id_namespace?: string
}
export type ObservationCohort = { label: string; method_version: string; country_code: 'DE' }
export type MarketObservation = {
  schema_version: 1
  file_sha256: string
  imported_at: string
  observed_on: string
  source: ObservationSource
  cohort: ObservationCohort
  previous: ObservationWindow
  current: ObservationWindow
  comparable: boolean
  jobs: ObservedJob[]
}

const api = 'http://127.0.0.1:8000/market/observation'

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function member(value: unknown, entries: object) {
  return typeof value === 'string' && Object.hasOwn(entries, value)
}

export function webUrl(value: unknown): value is string {
  if (!text(value)) return false
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
  } catch {
    return false
  }
}

export function isObservationDay(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
}

function observationWindow(value: unknown) {
  return record(value) && isObservationDay(value.start_on) && isObservationDay(value.end_before) && typeof value.complete === 'boolean'
}

export function isObservationWorkplace(value: unknown): value is Workplace {
  return record(value) && text(value.label) && member(value.precision, precisionLabels) && webUrl(value.source_url) &&
    (value.region === undefined || member(value.region, regions)) &&
    typeof value.latitude === 'number' && Math.abs(value.latitude) <= 90 &&
    typeof value.longitude === 'number' && Math.abs(value.longitude) <= 180
}

export function isObservedJob(value: unknown): value is ObservedJob {
  return record(value) && text(value.source_posting_id) && text(value.title) && text(value.role) && webUrl(value.source_url) &&
    (value.source_record_url === undefined || webUrl(value.source_record_url)) &&
    (value.posted_workplace_address === undefined || (value.work_mode !== 'remote' && text(value.posted_workplace_address))) &&
    (value.employer === null || text(value.employer)) && (value.industry === null || text(value.industry)) &&
    (value.published_on === null || isObservationDay(value.published_on)) && (value.region === null || member(value.region, regions)) &&
    (value.work_mode === null || member(value.work_mode, workModes)) &&
    (value.workplace === null || isObservationWorkplace(value.workplace)) &&
    (value.workplaces === undefined || (value.workplace === null && Array.isArray(value.workplaces) &&
      value.workplaces.length > 0 && value.workplaces.every(isObservationWorkplace))) &&
    (value.card_key === null || (text(value.card_key) && /^[\da-f-]{36}$/i.test(value.card_key))) &&
    ['previous', 'current', 'outside', 'unknown', 'after_observation'].some(period => period === value.period)
}

export function isObservationSource(value: unknown): value is ObservationSource {
  return record(value) && text(value.name) && webUrl(value.url) &&
    (value.reuse_basis === 'licensed' || value.reuse_basis === 'user-provided') &&
    (value.license_url === null || webUrl(value.license_url)) &&
    (value.attribution === null || text(value.attribution)) &&
    (value.posting_id_namespace === undefined || text(value.posting_id_namespace))
}

export function isObservationCohort(value: unknown): value is ObservationCohort {
  return record(value) && text(value.label) && text(value.method_version) && value.country_code === 'DE'
}

function isObservation(value: unknown): value is MarketObservation {
  return record(value) && value.schema_version === 1 && text(value.file_sha256) && /^[a-f0-9]{64}$/.test(value.file_sha256) &&
    text(value.imported_at) && Number.isFinite(Date.parse(value.imported_at)) && isObservationDay(value.observed_on) &&
    isObservationSource(value.source) && isObservationCohort(value.cohort) &&
    observationWindow(value.previous) && observationWindow(value.current) && typeof value.comparable === 'boolean' &&
    Array.isArray(value.jobs) && value.jobs.every(isObservedJob) &&
    new Set(value.jobs.map(job => job.source_posting_id)).size === value.jobs.length
}

type ObservationFailure = 'invalidFileField' | 'invalidFile' | 'fileTooLarge' | 'readFailed' | 'savedFileUnreadable'

export class MarketObservationReadError extends Error {
  readonly problem: ObservationFailure
  readonly field?: string

  constructor(problem: ObservationFailure, message: string, field?: string) {
    super(message)
    this.problem = problem
    this.field = field
  }
}

async function readResponse(response: Response, acceptsEmpty: boolean) {
  if (response.status === 422) {
    const body: unknown = await response.json().catch(() => null)
    const issue = record(body) && record(body.detail) && Array.isArray(body.detail.issues) ? body.detail.issues[0] : null
    const path = record(issue) && Array.isArray(issue.path) ? issue.path.filter(segment =>
      (typeof segment === 'number' && Number.isInteger(segment)) || (typeof segment === 'string' && /^[a-z_]+$/.test(segment))).join('.') : ''
    if (path) throw new MarketObservationReadError('invalidFileField', `Correct the observation file at ${path}.`, path)
    throw new MarketObservationReadError('invalidFile', 'The observation file does not match the required format.')
  }
  if (response.status === 413) throw new MarketObservationReadError('fileTooLarge', 'Choose an observation file of 1 MB or less.')
  if (!response.ok) throw new MarketObservationReadError('readFailed', 'The observation batch could not be read. Try again.')
  const body: unknown = await response.json()
  if (acceptsEmpty && body === null) return null
  if (!isObservation(body)) throw new MarketObservationReadError('savedFileUnreadable', 'The saved observation could not be verified.')
  return body
}

export class MarketObservationWorkspaceError extends Error {
  constructor() {
    super('Could not verify the original workspace. Reopen it and retry the observation read.')
  }
}

export class MarketObservationImportNeedsRead extends Error {
  readonly fileSha256: string
  readonly problem: 'savedFileChanged' | 'importUnconfirmed'

  constructor(fileSha256: string, problem: MarketObservationImportNeedsRead['problem'] = 'importUnconfirmed') {
    super(problem === 'savedFileChanged' ? 'The saved observation changed. Refresh it before importing again.'
      : 'Could not confirm the import. Refresh the saved observation before importing again.')
    this.fileSha256 = fileSha256
    this.problem = problem
  }
}

async function readMarketObservation(signal: AbortSignal, workspaceFile?: string, confirmWorkspace = false) {
  const headers: HeadersInit | undefined = workspaceFile ? { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile }
    : confirmWorkspace ? { [CONFIRM_CARD_EDIT_WORKSPACE_HEADER]: 'true' } : undefined
  const response = await fetch(api, {
    signal, cache: 'no-store',
    ...(headers && { redirect: 'error', headers }),
  })
  const receipt = headers && response.ok ? readPostingCardEditWorkspace(response) : null
  if (receipt === undefined || (headers && response.status === 409) || (response.ok && workspaceFile && receipt !== workspaceFile)) {
    throw new MarketObservationWorkspaceError()
  }
  return { observation: await readResponse(response, true), workspaceFile: receipt ?? undefined }
}

export async function getMarketObservation(signal: AbortSignal, workspaceFile?: string) {
  return (await readMarketObservation(signal, workspaceFile)).observation
}

export function getMarketObservationReceipt(signal: AbortSignal, workspaceFile?: string) {
  return readMarketObservation(signal, workspaceFile, true)
}

export async function importMarketObservation(file: File, signal: AbortSignal, scope?: {
  workspaceFile: string; expectedFileSha256: string | null
}) {
  if (file.size > 1024 * 1024) throw new MarketObservationReadError('fileTooLarge', 'Choose an observation file of 1 MB or less.')
  if (!scope) {
    const observation = await readResponse(await fetch(api, {
      method: 'PUT', signal, body: file, headers: { 'Content-Type': 'application/json' },
    }), false)
    if (!observation) throw new MarketObservationReadError('savedFileUnreadable', 'The saved observation could not be verified.')
    return observation
  }
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  signal.throwIfAborted()
  const fileSha256 = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  const query = new URLSearchParams({ expected_file_sha256: scope.expectedFileSha256 ?? 'empty' })
  const response = await fetch(`${api}/workspace-import?${query}`, {
    method: 'PUT', signal, body: file, redirect: 'error',
    headers: { 'Content-Type': 'application/json', [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: scope.workspaceFile },
  }).catch(() => { throw new MarketObservationImportNeedsRead(fileSha256) })
  if (response.status === 409) {
    const body: unknown = await response.json().catch(() => null)
    const code = record(body) && record(body.detail) ? body.detail.code : null
    if (code === 'market.observation_workspace_changed') throw new MarketObservationWorkspaceError()
    throw new MarketObservationImportNeedsRead(fileSha256, code === 'market.observation_changed' ? 'savedFileChanged' : 'importUnconfirmed')
  }
  if (response.status === 404) throw new MarketObservationWorkspaceError()
  if (response.status >= 500 || (response.ok && readPostingCardEditWorkspace(response) !== scope.workspaceFile)) {
    throw new MarketObservationImportNeedsRead(fileSha256)
  }
  const observation = await readResponse(response, false).catch(error => {
    if (response.ok) throw new MarketObservationImportNeedsRead(fileSha256)
    throw error
  })
  if (observation?.file_sha256 !== fileSha256) throw new MarketObservationImportNeedsRead(fileSha256)
  return observation
}

const displayDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

export function formatDay(day: string) {
  return displayDay.format(new Date(day))
}

export function formatWindow(window: ObservationWindow, language = 'en') {
  const end = new Date(window.end_before)
  end.setUTCDate(end.getUTCDate() - 1)
  return `${formatDate(window.start_on, language)} – ${formatDate(end.toISOString().slice(0, 10), language)}`
}

export type WorkplaceChoice = { index: number; workplace: Workplace; distinction: string | null }

function displayName(value: string) {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ')
}

function workplaceDistinction(workplace: Workplace) {
  return [workplace.region && regions[workplace.region], `${workplace.latitude}°, ${workplace.longitude}°`].filter(Boolean).join(' · ')
}

export function workplacesFor(job: ObservedJob, region = ''): WorkplaceChoice[] {
  if (job.work_mode === 'remote') return []
  const places = job.workplaces ?? (job.workplace ? [job.workplace] : [])
  const counts = new Map<string, number>()
  const identities = places.map(({ label, precision }) => JSON.stringify([displayName(label), precision]))
  for (const identity of identities) counts.set(identity, (counts.get(identity) ?? 0) + 1)
  return places.flatMap((workplace, index) => {
    if (region && (workplace.region ?? job.region ?? 'unknown') !== region) return []
    const distinction = (counts.get(identities[index]) ?? 0) > 1
      ? workplaceDistinction(workplace)
      : null
    return [{ workplace, index, distinction }]
  })
}

export function observedWorkplaceChoices(jobs: ObservedJob[], region: string) {
  const locationsByName = new Map<string, Set<string>>()
  const rows = jobs.map(job => ({
    job,
    choices: workplacesFor(job, region).map(place => {
      const { label, precision, latitude, longitude } = place.workplace
      const title = displayName(job.title)
      const names = [JSON.stringify([title, precision, displayName(label)])]
      if ((job.workplaces?.length ?? 0) < 2) names.push(JSON.stringify([title, precision]))
      for (const name of names) {
        const coordinates = locationsByName.get(name) ?? new Set<string>()
        coordinates.add(JSON.stringify([latitude, longitude]))
        locationsByName.set(name, coordinates)
      }
      return { place, names }
    }),
  }))
  return rows.map(({ job, choices }) => ({
    job,
    places: choices.map(({ place, names }) => place.distinction || !names.some(name => (locationsByName.get(name)?.size ?? 0) > 1)
      ? place : { ...place, distinction: workplaceDistinction(place.workplace) }),
  }))
}

export function matchesObservationRegion(job: ObservedJob, region: string) {
  if (!region) return true
  if (workplacesFor(job).length > 0) return workplacesFor(job, region).length > 0
  return (job.region ?? 'unknown') === region
}
