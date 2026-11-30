import { isPostingDetailsResponse } from '../postings/api/postingCardResponse'
import type { PostingParseResult } from '../postings/types/postingParse'
import type { ObservedPostingReference } from './observationNavigation'

const endpoint = 'http://127.0.0.1:8000/market/observation/card-draft'
const unavailable = 'Could not read the observed facts. Try again.'
const unverified = 'Could not verify the observed facts for this posting. Try again.'

export function canonicalObservedLink(value: unknown) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

export async function getObservedCardDraft(reference: ObservedPostingReference, signal: AbortSignal): Promise<PostingParseResult> {
  const params = new URLSearchParams({ file_sha256: reference.fileSha256, posting_id: reference.postingId })
  const response = await fetch(`${endpoint}?${params}`, { cache: 'no-store', signal, redirect: 'error' })
    .catch(() => { throw new Error(unavailable) })
  if (response.status === 409 || response.status === 404) {
    throw new Error('These observed facts are no longer available. Return to Market and select the posting again.')
  }
  if (response.status !== 200) throw new Error(unavailable)

  const receipt: unknown = await response.json().catch(() => null)
  const expectedUrl = canonicalObservedLink(reference.sourceUrl)
  if (expectedUrl === null || !receipt || typeof receipt !== 'object'
    || !('file_sha256' in receipt) || receipt.file_sha256 !== reference.fileSha256
    || !('posting_id' in receipt) || receipt.posting_id !== reference.postingId
    || !('source_url' in receipt) || canonicalObservedLink(receipt.source_url) !== expectedUrl
    || !('draft' in receipt)) {
    throw new Error(unverified)
  }

  const draft = receipt.draft
  if (!draft || typeof draft !== 'object' || !('status' in draft) || draft.status !== 'complete'
    || !('postings' in draft) || !Array.isArray(draft.postings) || draft.postings.length !== 1) {
    throw new Error(unverified)
  }
  const candidate: unknown = draft.postings[0]
  if (!candidate || typeof candidate !== 'object' || !('details' in candidate) || !isPostingDetailsResponse(candidate.details)
    || canonicalObservedLink(candidate.details.identity.canonical_posting_url?.value) !== expectedUrl
    || !('parse_ambiguities' in candidate) || !Array.isArray(candidate.parse_ambiguities) || candidate.parse_ambiguities.length > 0) {
    throw new Error(unverified)
  }

  return { status: 'complete', postings: [{ details: candidate.details, parse_ambiguities: [] }],
    refinement_reason: null, refinement_suggestions: [] }
}
