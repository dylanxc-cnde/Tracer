import { isObservationDay, webUrl } from './observations'

type Station = { id: string; label: string }

export type CommuteProvenance = {
  name: string
  url: string
  license_url: string
  attribution: string
  released_on: string
}

export type CommuteSource = {
  id: string
  service_start: string
  service_end: string
  stations: Station[]
  timetable: CommuteProvenance
  street_graph: CommuteProvenance
}

export type CommuteEstimate =
  | { status: 'planned'; departure_at: string; arrival_at: string; elapsed_seconds: number; modes: CommuteMode[] }
  | { status: 'outside_service' | 'outside_graph' | 'no_transit' }

export type CommuteWorkplace = {
  observation_sha256: string
  source_posting_id: string
  workplace_index: number
}

type CommuteRequest = CommuteWorkplace & {
  route_source_id: string
  origin_stop_id: string
  departure_local: string
  workplace_confirmed: true
}

const api = 'http://127.0.0.1:8000/market/commute'

export const commuteModeNames = {
  WALK: 'walk', BUS: 'bus', CABLE_CAR: 'cable car', COACH: 'coach', FERRY: 'ferry', FUNICULAR: 'funicular',
  GONDOLA: 'gondola', MONORAIL: 'monorail', RAIL: 'train', SUBWAY: 'underground', TRAM: 'tram', TROLLEYBUS: 'trolleybus',
} as const
type CommuteMode = keyof typeof commuteModeNames

export class CommuteError extends Error {
  readonly code: string

  constructor(code: string) {
    super('Could not check the commute.')
    this.code = code
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function provenance(value: unknown): value is CommuteProvenance {
  return record(value) && text(value.name) && text(value.attribution) && webUrl(value.url) && webUrl(value.license_url) &&
    isObservationDay(value.released_on)
}

function station(value: unknown): value is Station {
  return record(value) && text(value.id) && text(value.label)
}

function source(value: unknown): value is CommuteSource {
  return record(value) && text(value.id) && isObservationDay(value.service_start) && isObservationDay(value.service_end) &&
    value.service_start <= value.service_end && provenance(value.timetable) && provenance(value.street_graph) &&
    Array.isArray(value.stations) && value.stations.length > 0 && value.stations.every(station) &&
    new Set(value.stations.map(item => item.id)).size === value.stations.length
}

function timestamp(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
}

function estimate(value: unknown): value is CommuteEstimate {
  if (!record(value)) return false
  if (value.status === 'outside_service' || value.status === 'outside_graph' || value.status === 'no_transit') return true
  if (value.status !== 'planned' || !timestamp(value.departure_at) || !timestamp(value.arrival_at) ||
    typeof value.elapsed_seconds !== 'number' || !Number.isSafeInteger(value.elapsed_seconds) ||
    !Array.isArray(value.modes) || !value.modes.every(mode => typeof mode === 'string' && Object.hasOwn(commuteModeNames, mode)) ||
    !value.modes.some(mode => mode !== 'WALK')) return false
  const journey = Date.parse(value.arrival_at) - Date.parse(value.departure_at)
  return journey > 0 && value.elapsed_seconds * 1000 >= journey
}

async function readResponse(response: Response): Promise<unknown> {
  const body: unknown = await response.json().catch(() => undefined)
  if (response.ok) return body
  const code = record(body) && record(body.detail) && typeof body.detail.code === 'string' ? body.detail.code : 'unknown'
  throw new CommuteError(code)
}

export async function getCommuteSource(signal: AbortSignal) {
  const data = await readResponse(await fetch(`${api}/source`, { signal, cache: 'no-store', redirect: 'error' }))
  if (data === null || source(data)) return data
  throw new CommuteError('unreadable')
}

export async function getCommuteEstimate(request: CommuteRequest, signal: AbortSignal) {
  const data = await readResponse(await fetch(`${api}/estimate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
    signal, cache: 'no-store', redirect: 'error',
  }))
  if (estimate(data)) return data
  throw new CommuteError('unreadable')
}
