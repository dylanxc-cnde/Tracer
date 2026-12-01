import { EXPECTED_CARD_EDIT_WORKSPACE_HEADER, requirePostingCardEditWorkspace } from '../postings/cardEditWorkspace'
import { isObservationDay, webUrl } from './observations'

const endpoint = 'http://127.0.0.1:8000/market/observation/card-history'
const digest = /^[a-f0-9]{64}$/
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

type ObservationEvidence = {
  observed_on: string
  published_on: string | null
  source_name: string
  source_url: string
  source_record_url: string | null
  posting_url: string
}

export type MarketCardHistory = {
  file_sha256: string
  posting_id: string
  card_key: string
  evidence: ObservationEvidence | null
}

function isActualDay(value: unknown): value is string {
  return isObservationDay(value) && new Date(value).toISOString().slice(0, 10) === value
}

function isEvidence(value: unknown): value is ObservationEvidence {
  if (!value || typeof value !== 'object') return false
  return 'observed_on' in value && isActualDay(value.observed_on)
    && 'published_on' in value && (value.published_on === null || isActualDay(value.published_on))
    && 'source_name' in value && typeof value.source_name === 'string' && value.source_name.trim() !== ''
    && 'source_url' in value && webUrl(value.source_url)
    && 'source_record_url' in value && (value.source_record_url === null || webUrl(value.source_record_url))
    && 'posting_url' in value && webUrl(value.posting_url)
}

export async function getMarketCardHistory(
  cardKey: string, signal: AbortSignal, workspaceFile?: string,
): Promise<MarketCardHistory | null> {
  const response = await fetch(`${endpoint}/${encodeURIComponent(cardKey)}`, {
    signal, cache: 'no-store', redirect: 'error',
    ...(workspaceFile && { headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile } }),
  })
  if (workspaceFile) await requirePostingCardEditWorkspace(response, workspaceFile, signal)
  if (response.status !== 200) throw new Error('Could not read the original Market observation.')

  const body: unknown = await response.json()
  if (body === null) return null
  if (!body || typeof body !== 'object'
    || !('file_sha256' in body) || typeof body.file_sha256 !== 'string' || !digest.test(body.file_sha256)
    || !('posting_id' in body) || typeof body.posting_id !== 'string' || !body.posting_id.trim() || body.posting_id.length > 1024 * 1024
    || !('card_key' in body) || body.card_key !== cardKey || !uuid.test(cardKey)
    || !('evidence' in body) || (body.evidence !== null && !isEvidence(body.evidence))) {
    throw new Error('Could not verify the original Market observation.')
  }
  return { file_sha256: body.file_sha256, posting_id: body.posting_id, card_key: cardKey, evidence: body.evidence }
}
