import { useState } from 'react'
import type { PostingCard } from '../postings/types/postingCard'
import { savedJobCompany, savedJobTitle } from './marketJobs'

export function MarketObservationComparisonControls({ cards, referenceKey, distinctions, onBack, onCompare }: {
  cards: PostingCard[]
  referenceKey?: string
  distinctions: ReadonlyMap<string, string>
  onBack: () => void
  onCompare: (card: PostingCard, trigger: HTMLButtonElement) => void
}) {
  const [otherKey, setOtherKey] = useState('')
  const otherCards = cards.filter(card => card.card_key !== referenceKey)
  const other = otherCards.find(card => card.card_key === otherKey)

  return <div className="market-page__observation-comparison">
    <button className="market-page__action" type="button" onClick={onBack}>Back to observed posting</button>
    {referenceKey && (otherCards.length ? <>
      <label className="market-page__reference market-page__reference--related">
        Other saved job
        <select value={other?.card_key ?? ''} onChange={event => setOtherKey(event.target.value)}>
          <option value="">Choose another saved job</option>
          {otherCards.map(card => <option key={card.card_key} value={card.card_key}>
            {[savedJobTitle(card), distinctions.get(card.card_key), savedJobCompany(card)].filter(Boolean).join(' · ')}
          </option>)}
        </select>
      </label>
      <button className="market-page__action" type="button" disabled={!other}
        onClick={event => { if (other) onCompare(other, event.currentTarget) }}>Compare selected jobs</button>
    </> : <p>Save another job to compare it with this one.</p>)}
  </div>
}
