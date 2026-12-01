import { isObservationDay } from './observations'

const endpoint = 'http://127.0.0.1:8000/market/observation/relink'
const digest = /^[a-f0-9]{64}$/
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

export type MarketRelinkReference = { fileSha256: string; postingId: string; observedOn: string }
export type MarketRelinkCandidate = {
  file_sha256: string
  posting_id: string
  original_file_sha256: string
  card_key: string
  observed_on: string
  original_observed_on: string
  card_title: string
  equivalence: 'formatting_only' | 'same_accepted_facts'
}

export class MarketRelinkUnconfirmed extends Error {
  constructor() { super('Could not confirm the link. Retry the same link to verify the result.') }
}

function isCandidate(value: unknown, reference: MarketRelinkReference): value is MarketRelinkCandidate {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<MarketRelinkCandidate>
  return candidate.file_sha256 === reference.fileSha256 && candidate.posting_id === reference.postingId &&
    candidate.observed_on === reference.observedOn && isObservationDay(candidate.original_observed_on) &&
    typeof candidate.original_file_sha256 === 'string' && digest.test(candidate.original_file_sha256) &&
    candidate.original_file_sha256 !== reference.fileSha256 && typeof candidate.card_key === 'string' && uuid.test(candidate.card_key) &&
    typeof candidate.card_title === 'string' && candidate.card_title.trim() !== '' &&
    (candidate.equivalence === 'formatting_only' || candidate.equivalence === 'same_accepted_facts')
}

async function request(reference: MarketRelinkReference, signal: AbortSignal, original?: File, confirmed?: MarketRelinkCandidate) {
  if (original && original.size > 1024 * 1024) throw new Error('Choose an original observation file of 1 MB or less.')
  const params = new URLSearchParams({ file_sha256: reference.fileSha256, posting_id: reference.postingId })
  if (confirmed) {
    params.set('original_file_sha256', confirmed.original_file_sha256)
    params.set('card_key', confirmed.card_key)
  }
  const failRead = () => new Error('Could not read the existing Card. Try again.')
  const response = await fetch(`${endpoint}?${params}`, {
    method: confirmed ? 'PUT' : original ? 'POST' : 'GET', body: original,
    headers: original ? { 'Content-Type': 'application/json' } : undefined, signal,
    cache: 'no-store', redirect: 'error',
  }).catch(() => { throw confirmed ? new MarketRelinkUnconfirmed() : failRead() })
  if (response.status === 404 || response.status === 409) {
    const body = await response.json().catch(() => null)
    if (body?.detail?.code === 'market.relink_occupied') {
      throw new Error('This posting already points to a different Card. Refresh observations to check it.')
    }
    if (body?.detail?.code === 'market.relink_unavailable') {
      throw new Error('The reviewed Card is no longer available to link. Review the posting again.')
    }
    if (body?.detail?.code === 'market.relink_stale' || body?.detail?.code === 'market.relink_posting_missing') {
      throw new Error('This observation changed. Refresh observations and select the posting again.')
    }
  }
  if (response.status === 413) throw new Error('Choose an original observation file of 1 MB or less.')
  if (response.status === 422) throw new Error('The original observation or link request could not be verified.')
  if (response.status !== 200) throw confirmed ? new MarketRelinkUnconfirmed() : failRead()

  // Invalid or missing JSON is distinct from a verified empty review.
  const value: unknown = await response.json().catch(() => undefined)
  if (!confirmed && value === null) return null
  if (isCandidate(value, reference) && (!confirmed || (
    value.original_file_sha256 === confirmed.original_file_sha256 && value.card_key === confirmed.card_key &&
    value.original_observed_on === confirmed.original_observed_on && value.equivalence === confirmed.equivalence
  ))) return value
  throw confirmed ? new MarketRelinkUnconfirmed() : failRead()
}

export function reviewMarketCardLink(reference: MarketRelinkReference, signal: AbortSignal, original?: File) {
  return request(reference, signal, original)
}

export async function confirmMarketCardLink(reference: MarketRelinkReference, candidate: MarketRelinkCandidate,
  signal: AbortSignal, original?: File) {
  const result = await request(reference, signal, original, candidate)
  if (!result) throw new MarketRelinkUnconfirmed()
  return result
}
