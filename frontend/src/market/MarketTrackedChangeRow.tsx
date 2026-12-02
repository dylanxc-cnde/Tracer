import type { CSSProperties, ReactNode } from 'react'
import { MarketJobSourceLinks } from './MarketObservedJob'
import { MarketTrackedFieldEvidence } from './MarketTrackedFieldEvidence'
import { formatDay } from './observations'
import { changedFieldLabels } from './marketTracking'
import type { ObservationChange, RowDistinction } from './marketTracking'

const kindLabels = { new: 'New', changed: 'Changed', reposted: 'Reposted' } as const

export function ChangeRow({ change, observedOn, onOpenCard, opening, cardMissing, onShowCurrent, showCurrentDisabled,
  distinction, reviewRow, children }: {
  change: ObservationChange; observedOn: string; onOpenCard: (key: string, trigger: HTMLButtonElement) => void
  opening: boolean; cardMissing: boolean
  onShowCurrent?: (trigger: HTMLButtonElement) => void
  showCurrentDisabled?: boolean
  distinction?: RowDistinction
  reviewRow?: { key: string; arrival: number }
  children?: ReactNode
}) {
  const { job } = change
  const cardKey = job.card_key
  return <li data-review-key={reviewRow?.key} tabIndex={reviewRow ? -1 : undefined}
    style={reviewRow && { '--information-order': reviewRow.arrival } as CSSProperties}>
    <article className="market-tracking__change" aria-label={distinction?.label ?? job.title}>
      <div className="market-tracking__job-title"><span>{kindLabels[change.kind]}</span><h4>{job.title}</h4></div>
      {job.employer && <p>{job.employer}</p>}
      {distinction && <p>{distinction.detail}</p>}
      <p>Observed <time dateTime={observedOn}>{formatDay(observedOn)}</time> · Published{' '}
        {job.published_on ? <time dateTime={job.published_on}>{formatDay(job.published_on)}</time> : 'unknown'}</p>
      {change.changed_fields.length > 0 && <p>Changed fields · {change.changed_fields.map(field => changedFieldLabels[field]).join(', ')}</p>}
      {change.prior_observation && <p>Previously observed <time dateTime={change.prior_observation.observed_on}>{formatDay(change.prior_observation.observed_on)}</time>
        {change.previous_published_on && <> · Previous publication <time dateTime={change.previous_published_on}>{formatDay(change.previous_published_on)}</time></>}</p>}
      <MarketTrackedFieldEvidence change={change} observedOn={observedOn} />
      <div className="market-evidence__actions">
        <MarketJobSourceLinks job={job} />
        {onShowCurrent && <button type="button" aria-disabled={showCurrentDisabled}
          aria-label={distinction && `Show in observed postings, ${distinction.label}`}
          onClick={event => { if (!showCurrentDisabled) onShowCurrent(event.currentTarget) }}>Show in observed postings</button>}
        {cardKey && !cardMissing && <button type="button" data-card-key={cardKey} aria-disabled={opening}
          aria-label={distinction && `Open saved Card, ${distinction.label}`}
          onClick={event => { if (!opening) onOpenCard(cardKey, event.currentTarget) }}>Open saved Card</button>}
      </div>
      {children}
    </article>
  </li>
}
