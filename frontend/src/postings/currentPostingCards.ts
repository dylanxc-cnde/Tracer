import type { PostingCard } from './types/postingCard'

let knownCards: ReadonlyMap<string, PostingCard> = new Map()
const listeners = new Set<() => void>()
const missingCards = new Set<string>()

export function preferCurrentPostingCard(projected: PostingCard, confirmed?: PostingCard): PostingCard {
  return confirmed?.card_key === projected.card_key && (confirmed.revision ?? 0) >= (projected.revision ?? 0)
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
  if (missingCards.has(card.card_key)) return card
  const previous = knownCards.get(card.card_key)
  if (previous && (previous.revision ?? 0) > (card.revision ?? 0)) return previous
  publishCurrentPostingCards(new Map(knownCards).set(card.card_key, card))
  return card
}

export function rememberProjectedPostingCards(cards: Iterable<PostingCard>) {
  let updated: Map<string, PostingCard> | undefined
  for (const card of cards) {
    if (missingCards.has(card.card_key)) continue
    const previous = (updated ?? knownCards).get(card.card_key)
    if (preferCurrentPostingCard(card, previous) !== card) continue
    updated ??= new Map(knownCards)
    updated.set(card.card_key, card)
  }
  if (updated) publishCurrentPostingCards(updated)
}

export function isCurrentPostingCardMissing(cardKey: string) {
  return missingCards.has(cardKey)
}

export function rememberMissingPostingCard(cardKey: string) {
  if (missingCards.has(cardKey)) return
  missingCards.add(cardKey)
  const remaining = new Map(knownCards)
  remaining.delete(cardKey)
  publishCurrentPostingCards(remaining)
}
