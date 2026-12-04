import { visiblePostingText } from '../components/posting-card/details/PostingCardFormatters'
import type { PostingCard } from './types/postingCard'

export function savedJobTitle(card: PostingCard, unavailable = 'Unknown position') {
  return visiblePostingText(card.posting_alias) ?? visiblePostingText(card.posting.identity.position_title?.value) ?? unavailable
}

export function savedJobCompany(card: PostingCard, unavailable = 'Unknown company') {
  return visiblePostingText(card.posting.identity.company_name?.value) ?? unavailable
}

export function savedJobIdentity(card: PostingCard) {
  return {
    cardKey: card.card_key,
    title: savedJobTitle(card),
    company: savedJobCompany(card),
    address: visiblePostingText(card.posting.work_conditions.primary_address?.value),
    jobId: visiblePostingText(card.posting.identity.external_job_id?.value),
  }
}

export function jobIdentityDistinctions(
  jobs: ReturnType<typeof savedJobIdentity>[],
  fallback?: (cardKey: string) => string,
  labels = { jobId: 'Job ID', noDetails: 'No distinguishing details recorded' },
) {
  const jobCounts = new Map<string, number>()
  const addressCounts = new Map<string, number>()
  const entries = jobs.map(({ cardKey, title, company, address, jobId }) => {
    const renderedFacts = [title, company, address].map(text => text?.normalize('NFC').trim().replace(/\s+/g, ' ') ?? null)
    const jobKey = JSON.stringify(renderedFacts.slice(0, 2))
    const addressKey = JSON.stringify(renderedFacts)
    jobCounts.set(jobKey, (jobCounts.get(jobKey) ?? 0) + 1)
    if (address) addressCounts.set(addressKey, (addressCounts.get(addressKey) ?? 0) + 1)
    return { cardKey, address, jobId, jobKey, addressKey }
  })

  const distinctions = new Map<string, string>()
  for (const { cardKey, address, jobId, jobKey, addressKey } of entries) {
    if (jobCounts.get(jobKey) === 1) continue
    const needsJobId = !address || (addressCounts.get(addressKey) ?? 0) > 1
    const jobIdLabel = needsJobId ? fallback?.(cardKey) ?? (jobId ? `${labels.jobId}: ${jobId}` : null) : null
    const distinction = [address, jobIdLabel].filter(Boolean).join(' · ') || labels.noDetails
    distinctions.set(cardKey, distinction)
  }
  return distinctions
}

export function savedJobDistinctions(cards: PostingCard[], labels?: { jobId: string; noDetails: string }) {
  return jobIdentityDistinctions(cards.map(savedJobIdentity), undefined, labels)
}
