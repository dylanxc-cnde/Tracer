import { isObservationDay } from './observations'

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

const noPlanStatuses = [
  'outside_service', 'outside_graph', 'location_not_found', 'no_stop_access', 'walking_preferred', 'no_transit',
  'outside_search_window', 'booking_required',
] as const

export type CommuteEstimate =
  | { status: 'planned'; requested_at: string; departure_at: string; arrival_at: string; elapsed_seconds: number; modes: CommuteMode[] }
  | { status: 'outside_search_window'; later_connection_found?: true }
  | { status: Exclude<typeof noPlanStatuses[number], 'outside_search_window'> }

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
const berlinMinute = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit',
})
const errorStatuses: Readonly<Record<string, number>> = {
  'market.commute_invalid_request': 422,
  'market.commute_invalid_workplace': 422,
  'market.commute_invalid_departure': 422,
  'market.commute_invalid_station': 422,
  'market.commute_observation_changed': 409,
  'market.commute_source_changed': 409,
  'market.commute_not_configured': 503,
  'market.commute_unavailable': 503,
  'market.commute_request_too_large': 413,
}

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

function calendarDay(value: unknown): value is string {
  return isObservationDay(value) && !value.startsWith('0000-') && new Date(value).toISOString().slice(0, 10) === value
}

function publicUrl(value: unknown): value is string {
  if (!text(value)) return false
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
  } catch {
    return false
  }
}

function provenance(value: unknown): value is CommuteProvenance {
  return record(value) && text(value.name) && text(value.attribution) && publicUrl(value.url) && publicUrl(value.license_url) &&
    calendarDay(value.released_on)
}

function station(value: unknown): value is Station {
  return record(value) && text(value.id) && text(value.label)
}

function source(value: unknown): value is CommuteSource {
  return record(value) && text(value.id) && calendarDay(value.service_start) && calendarDay(value.service_end) &&
    value.service_start <= value.service_end && provenance(value.timetable) && provenance(value.street_graph) &&
    Array.isArray(value.stations) && value.stations.length > 0 && value.stations.every(station) &&
    new Set(value.stations.map(item => item.id)).size === value.stations.length
}

function timestamp(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    calendarDay(value.slice(0, 10)) && Number.isFinite(Date.parse(value))
}

function microsecondInstant(value: string) {
  // Date.parse discards the sub-millisecond part of the Python timestamp.
  const fraction = /\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1] ?? ''
  return BigInt(Date.parse(value)) * 1000n + BigInt(fraction.padEnd(6, '0').slice(3))
}

function localMinute(epoch: number) {
  const { year, month, day, hour, minute } = Object.fromEntries(berlinMinute.formatToParts(epoch).map(part => [part.type, part.value]))
  return `${year.padStart(4, '0')}-${month}-${day}T${hour}:${minute}`
}

function estimate(value: unknown, departureLocal: string): value is CommuteEstimate {
  if (!record(value)) return false
  if (noPlanStatuses.some(status => status === value.status)) return value.later_connection_found === undefined ||
    value.status === 'outside_search_window' && value.later_connection_found === true
  if (value.status !== 'planned' || !timestamp(value.requested_at) || !timestamp(value.departure_at) || !timestamp(value.arrival_at) ||
    !/:00(?:\.0+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value.requested_at) ||
    typeof value.elapsed_seconds !== 'number' || !Number.isSafeInteger(value.elapsed_seconds) ||
    !Array.isArray(value.modes) || !value.modes.every(mode => typeof mode === 'string' && Object.hasOwn(commuteModeNames, mode)) ||
    !value.modes.some(mode => mode !== 'WALK')) return false
  const requested = microsecondInstant(value.requested_at)
  const departure = microsecondInstant(value.departure_at)
  const arrival = microsecondInstant(value.arrival_at)
  const elapsed = (arrival - requested + 999_999n) / 1_000_000n
  return requested <= departure && departure < arrival && localMinute(Date.parse(value.requested_at)) === departureLocal &&
    BigInt(value.elapsed_seconds) === elapsed
}

async function readResponse(response: Response): Promise<unknown> {
  const body: unknown = await response.json().catch(() => undefined)
  if (response.ok) return body
  const code = record(body) && record(body.detail) && typeof body.detail.code === 'string' ? body.detail.code : 'unknown'
  throw new CommuteError(errorStatuses[code] === response.status ? code : 'unknown')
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
  if (estimate(data, request.departure_local)) return data
  throw new CommuteError('unreadable')
}
