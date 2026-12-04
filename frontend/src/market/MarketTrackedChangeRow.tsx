import type { CSSProperties, ReactNode } from 'react'
import { MarketJobSourceLinks } from './MarketObservedJob'
import { MarketTrackedFieldEvidence } from './MarketTrackedFieldEvidence'
import { useTrackingCopy } from './marketTrackingCopy'
import type { ObservationChange, RowDistinction } from './marketTracking'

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
  const { copy, day, field, observedCopy, language } = useTrackingCopy()
  const { job } = change
  const cardKey = job.card_key
  return <li data-review-key={reviewRow?.key} tabIndex={reviewRow ? -1 : undefined}
    style={reviewRow && { '--information-order': reviewRow.arrival } as CSSProperties}>
    <article className="market-tracking__change" aria-label={distinction?.label ?? job.title}>
      <div className="market-tracking__job-title"><span>{copy(change.kind)}</span><h4>{job.title}</h4></div>
      {job.employer && <p>{job.employer}</p>}
      {distinction && <p>{distinction.detail}</p>}
      <p>{copy('observed')} <time dateTime={observedOn}>{day(observedOn)}</time> · {observedCopy('published')}{' '}
        {job.published_on ? <time dateTime={job.published_on}>{day(job.published_on)}</time> : copy('publicationUnknown')}</p>
      {change.changed_fields.length > 0 && <p>{copy('fields')} · {new Intl.ListFormat(language, { type: 'unit' }).format(change.changed_fields.map(field))}</p>}
      {change.prior_observation && <p>{copy('previouslyObserved')} <time dateTime={change.prior_observation.observed_on}>{day(change.prior_observation.observed_on)}</time>
        {change.previous_published_on && <> · {copy('previousPublication')} <time dateTime={change.previous_published_on}>{day(change.previous_published_on)}</time></>}</p>}
      <MarketTrackedFieldEvidence change={change} observedOn={observedOn} />
      <div className="market-evidence__actions">
        <MarketJobSourceLinks job={job} />
        {onShowCurrent && <button type="button" aria-disabled={showCurrentDisabled}
          aria-label={distinction && `${copy('showCurrent')}, ${distinction.label}`}
          onClick={event => { if (!showCurrentDisabled) onShowCurrent(event.currentTarget) }}>{copy('showCurrent')}</button>}
        {cardKey && !cardMissing && <button type="button" data-card-key={cardKey} aria-disabled={opening}
          aria-label={distinction && `${observedCopy('openCard')}, ${distinction.label}`}
          onClick={event => { if (!opening) onOpenCard(cardKey, event.currentTarget) }}>{observedCopy('openCard')}</button>}
      </div>
      {children}
    </article>
  </li>
}
