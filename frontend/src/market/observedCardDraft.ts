import { isPostingDetailsResponse } from '../postings/api/postingCardResponse'
import { EXPECTED_CARD_EDIT_WORKSPACE_HEADER, readPostingCardEditWorkspace } from '../postings/cardEditWorkspace'
import type { ParsedValue, PostingDetails, PostingSource } from '../postings/types/postingDetails'
import type { PostingParseResult } from '../postings/types/postingParse'
import type { ObservedPostingReference } from './observationNavigation'

const endpoint = 'http://127.0.0.1:8000/market/observation/card-draft'
const unavailable = 'Could not read the observed facts. Try again.'
const unverified = 'Could not verify the observed facts for this posting. Try again.'
const workspaceChanged = 'Could not verify the original Market workspace. Reopen it and try the observed posting again.'

export function canonicalObservedLink(value: unknown) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

function matchesTextFact(fact: ParsedValue<string> | null, expected: string | null) {
  return expected === null ? fact === null : fact?.origin === 'source' && fact.value === expected
}

function matchesEvidence(source: PostingSource, urls: readonly string[]) {
  return source.excerpts.length === 0 && source.source_urls.length === urls.length
    && source.source_urls.every((url, index) => canonicalObservedLink(url) === urls[index])
}

function hasNoOtherFacts(section: object, observedFields: readonly string[] = []) {
  return Object.entries(section).every(([field, value]) =>
    field === 'source' || observedFields.includes(field) || value === null || (Array.isArray(value) && value.length === 0))
}

function matchesObservedDetails(posting: PostingDetails, reference: ObservedPostingReference, employerUrl: string) {
  const evidenceUrl = canonicalObservedLink(reference.evidenceUrl)
  if (evidenceUrl === null) return false
  const observedUrls = [...new Set([evidenceUrl, employerUrl])]
  const { identity, work_conditions: work, contact, company, classification, role_content: role,
    requirements, compensation, application_instructions: application, ...unexpectedSections } = posting
  const unobservedSections = [company, classification, role, requirements, compensation, application]
  const hasObservedMode = reference.workMode !== null
  const expectedAddress = reference.postedWorkplaceAddress
  const workUrls = hasObservedMode ? observedUrls : expectedAddress !== null ? [employerUrl] : []
  const mode = work.work_modes
  const matchesMode = hasObservedMode
    ? mode?.origin === 'source' && mode.value.length === 1 && mode.value[0] === reference.workMode
    : mode === null

  // The candidate can contain only facts known to the accepted Market row.
  return matchesTextFact(identity.position_title, reference.title)
    && matchesTextFact(identity.company_name, reference.employer)
    && matchesTextFact(identity.published_on, reference.publishedOn)
    && identity.canonical_posting_url?.origin === 'source'
    && canonicalObservedLink(identity.canonical_posting_url.value) === employerUrl
    && matchesEvidence(identity.source, observedUrls)
    && hasNoOtherFacts(identity, ['position_title', 'company_name', 'published_on', 'canonical_posting_url'])
    && matchesMode && matchesTextFact(work.primary_address, expectedAddress) && matchesEvidence(work.source, workUrls)
    && hasNoOtherFacts(work, ['work_modes', 'primary_address']) && contact === null
    && Object.keys(unexpectedSections).length === 0
    && unobservedSections.every(section => matchesEvidence(section.source, []) && hasNoOtherFacts(section))
}

function isVerifiedDraft(value: unknown, reference: ObservedPostingReference, employerUrl: string): value is PostingParseResult {
  if (!value || typeof value !== 'object' || !('status' in value) || value.status !== 'complete'
    || !('postings' in value) || !Array.isArray(value.postings) || value.postings.length !== 1
    || !('refinement_reason' in value) || value.refinement_reason !== null
    || !('refinement_suggestions' in value) || !Array.isArray(value.refinement_suggestions) || value.refinement_suggestions.length !== 0) return false
  const candidate: unknown = value.postings[0]
  return !!candidate && typeof candidate === 'object' && 'details' in candidate && isPostingDetailsResponse(candidate.details)
    && 'parse_ambiguities' in candidate && Array.isArray(candidate.parse_ambiguities) && candidate.parse_ambiguities.length === 0
    && matchesObservedDetails(candidate.details, reference, employerUrl)
}

export async function getObservedCardDraft(reference: ObservedPostingReference, signal: AbortSignal): Promise<PostingParseResult> {
  const params = new URLSearchParams({ file_sha256: reference.fileSha256, posting_id: reference.postingId })
  const { workspaceFile } = reference
  const response = await fetch(`${endpoint}?${params}`, { cache: 'no-store', signal, redirect: 'error',
    ...(workspaceFile && { headers: { [EXPECTED_CARD_EDIT_WORKSPACE_HEADER]: workspaceFile } }),
  })
    .catch(() => { throw new Error(unavailable) })
  if (workspaceFile && response.status === 409) {
    const error = await response.json().catch(() => null) as { detail?: { code?: unknown } } | null
    if (error?.detail?.code === 'market.card_draft_workspace_changed') throw new Error(workspaceChanged)
  }
  if (response.status === 409 || response.status === 404) {
    throw new Error('These observed facts are no longer available. Return to Market and select the posting again.')
  }
  if (response.status !== 200) throw new Error(unavailable)
  if (workspaceFile && readPostingCardEditWorkspace(response) !== workspaceFile) throw new Error(workspaceChanged)

  const receipt: unknown = await response.json().catch(() => null)
  const expectedUrl = canonicalObservedLink(reference.sourceUrl)
  if (expectedUrl === null || !receipt || typeof receipt !== 'object'
    || !('file_sha256' in receipt) || receipt.file_sha256 !== reference.fileSha256
    || !('posting_id' in receipt) || receipt.posting_id !== reference.postingId
    || !('source_url' in receipt) || canonicalObservedLink(receipt.source_url) !== expectedUrl
    || !('draft' in receipt)) {
    throw new Error(unverified)
  }

  if (!isVerifiedDraft(receipt.draft, reference, expectedUrl)) throw new Error(unverified)
  return receipt.draft
}
