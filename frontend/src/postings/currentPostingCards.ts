import { hasValidCompensationLineage } from './api/postingCardResponse'
import { postingCardEditWorkspace } from './cardEditWorkspace'
import { sameCompensationEntry } from './postingCardFieldComparisons'
import type { PostingCard } from './types/postingCard'

let knownCards: ReadonlyMap<string, PostingCard> = new Map()
const listeners = new Set<() => void>()
const missingCards = new Map<string | null, Set<string>>()

export function preservesKnownCompensationLineage(card: PostingCard, previous?: PostingCard): boolean {
  if (!previous?.compensation_lineage) return true
  if (!card.compensation_lineage || !hasValidCompensationLineage(card)) return false
  const archived = new Map(previous.compensation_lineage.map(({ key, original }) => [key, original]))
  return card.compensation_lineage.every(({ key, original }) => {
    const known = archived.get(key)
    if (!known || !original) return (known ?? null) === original
    return known.origin === original.origin && sameCompensationEntry(known, original)
  })
}

export function preferCurrentPostingCard(projected: PostingCard, confirmed?: PostingCard, workspaceFile?: string): PostingCard {
  if (!confirmed || confirmed.card_key !== projected.card_key) return projected
  const projectedFile = workspaceFile ?? postingCardEditWorkspace(projected)
  const confirmedFile = postingCardEditWorkspace(confirmed)
  if (projectedFile !== null && projectedFile !== confirmedFile) return projected
  return ((confirmed.revision ?? 0) >= (projected.revision ?? 0) ||
    !preservesKnownCompensationLineage(projected, confirmed))
    ? confirmed
    : projected
}

export function readCurrentPostingCards() {
  return knownCards
}

export function subscribeCurrentPostingCards(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function publishCurrentPostingCards(cards: ReadonlyMap<string, PostingCard>) {
  knownCards = cards
  listeners.forEach(listener => listener())
}

export function rememberCurrentPostingCard(card: PostingCard): PostingCard {
  if (isCurrentPostingCardMissing(card.card_key, postingCardEditWorkspace(card))) return card
  const previous = knownCards.get(card.card_key)
  if (previous && postingCardEditWorkspace(previous) === postingCardEditWorkspace(card) &&
    (previous.revision ?? 0) > (card.revision ?? 0)) return previous
  publishCurrentPostingCards(new Map(knownCards).set(card.card_key, card))
  return card
}

export function rememberProjectedPostingCards(cards: Iterable<PostingCard>) {
  let updated: Map<string, PostingCard> | undefined
  for (const card of cards) {
    const file = postingCardEditWorkspace(card)
    if (isCurrentPostingCardMissing(card.card_key, file)) continue
    if (card.compensation_lineage !== undefined && !hasValidCompensationLineage(card)) continue
    const previous = (updated ?? knownCards).get(card.card_key)
    if (previous && (file === null || postingCardEditWorkspace(previous) === file) &&
      preferCurrentPostingCard(card, previous) !== card) continue
    updated ??= new Map(knownCards)
    updated.set(card.card_key, card)
  }
  if (updated) publishCurrentPostingCards(updated)
}

export function isCurrentPostingCardMissing(cardKey: string, workspaceFile: string | null = null) {
  return missingCards.get(workspaceFile)?.has(cardKey) ?? false
}

export function rememberMissingPostingCard(cardKey: string, workspaceFile: string | null = null) {
  if (isCurrentPostingCardMissing(cardKey, workspaceFile)) return
  const missing = missingCards.get(workspaceFile) ?? new Set<string>()
  missing.add(cardKey)
  missingCards.set(workspaceFile, missing)
  const previouslyKnown = knownCards.get(cardKey)
  if (previouslyKnown && postingCardEditWorkspace(previouslyKnown) !== workspaceFile) return
  const remaining = new Map(knownCards)
  remaining.delete(cardKey)
  publishCurrentPostingCards(remaining)
}
