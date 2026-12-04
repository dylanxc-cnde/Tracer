import { useState } from 'react'
import type { PostingCard } from '../postings/types/postingCard'
import { savedJobCompany, savedJobTitle } from './marketJobs'
import { useJobPageCopy } from './jobPageCopy'

export function MarketObservationComparisonControls({ cards, referenceKey, distinctions, onBack, onCompare }: {
  cards: PostingCard[]
  referenceKey?: string
  distinctions: ReadonlyMap<string, string>
  onBack: () => void
  onCompare: (card: PostingCard, trigger: HTMLButtonElement) => void
}) {
  const [otherKey, setOtherKey] = useState('')
  const { copy } = useJobPageCopy()
  const otherCards = cards.filter(card => card.card_key !== referenceKey)
  const other = otherCards.find(card => card.card_key === otherKey)

  return <div className="market-page__observation-comparison">
    <button className="market-page__action" type="button" onClick={onBack}>{copy('backObservedJob')}</button>
    {referenceKey && (otherCards.length ? <>
      <label className="market-page__reference market-page__reference--related">
        {copy('otherSavedJob')}
        <select value={other?.card_key ?? ''} onChange={event => setOtherKey(event.target.value)}>
          <option value="">{copy('chooseOtherSavedJob')}</option>
          {otherCards.map(card => <option key={card.card_key} value={card.card_key}>
            {[savedJobTitle(card, copy('unknownPosition')), distinctions.get(card.card_key), savedJobCompany(card, copy('unknownCompany'))].filter(Boolean).join(' · ')}
          </option>)}
        </select>
      </label>
      <button className="market-page__action" type="button" disabled={!other}
        onClick={event => { if (other) onCompare(other, event.currentTarget) }}>{copy('compareSelectedJobs')}</button>
    </> : <p>{copy('saveJobToCompare')}</p>)}
  </div>
}
