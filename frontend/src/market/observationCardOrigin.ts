import { EXPECTED_CARD_EDIT_WORKSPACE_HEADER, readPostingCardEditWorkspace } from '../postings/cardEditWorkspace'

const endpoint = 'http://127.0.0.1:8000/market/observation/card-origin'
const digest = /^[a-f0-9]{64}$/
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

export type MarketCardOrigin = { fileSha256: string; postingId: string; cardKey: string; workspaceFile?: string }

export class MarketCardOriginWorkspaceError extends Error {}

export async function getMarketCardOrigin(cardKey: string, signal: AbortSignal, expectedWorkspaceFile?: string): Promise<MarketCardOrigin | null> {
  const response = await fetch(`${endpoint}/${encodeURIComponent(cardKey)}`, {
    signal, cache: 'no-store', redirect: 'error',
    ...(expectedWorkspaceFile && { headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: expectedWorkspaceFile } }),
  })
  if (expectedWorkspaceFile && (response.status === 409 ||
    (response.ok && readPostingCardEditWorkspace(response) !== expectedWorkspaceFile))) {
    throw new MarketCardOriginWorkspaceError()
  }
  if (response.status !== 200) throw new Error('Could not read the Market observation.')

  const body: unknown = await response.json()
  if (body === null) return null
  if (!body || typeof body !== 'object'
    || !('file_sha256' in body) || typeof body.file_sha256 !== 'string' || !digest.test(body.file_sha256)
    || !('posting_id' in body) || typeof body.posting_id !== 'string' || !body.posting_id.trim() || body.posting_id.length > 1024 * 1024
    || !('card_key' in body) || body.card_key !== cardKey || !uuid.test(cardKey)) {
    throw new Error('Could not verify the Market observation.')
  }
  return { fileSha256: body.file_sha256, postingId: body.posting_id, cardKey,
    ...(expectedWorkspaceFile && { workspaceFile: expectedWorkspaceFile }) }
}
