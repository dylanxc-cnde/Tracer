import { useLayoutEffect, useRef } from 'react'
import { formatDate } from '../presentation'
import { MarketCardRelink } from './MarketCardRelink'
import type { MarketRelinkCandidate, MarketRelinkReference } from './marketCardRelinkApi'
import { useMarketObservedCopy } from './marketObservedCopy'
import type { ObservedJob, WorkplaceChoice } from './observations'

function WorkplaceEvidence({ workplace, distinction }: WorkplaceChoice) {
  const { copy } = useMarketObservedCopy()
  const precision = { worksite: 'worksite', city: 'cityPrecision', region: 'regionPrecision' } as const
  return <><a href={workplace.source_url} target="_blank" rel="noreferrer">{workplace.label}</a>
    {' · '}{copy(precision[workplace.precision])}{distinction && ` · ${distinction}`}</>
}

export function MarketJobSourceLinks({ job }: { job: Pick<ObservedJob, 'source_url' | 'source_record_url'> }) {
  const { copy } = useMarketObservedCopy()
  return <>
    <a href={job.source_url} target="_blank" rel="noreferrer">{copy('originalPosting')}</a>
    {job.source_record_url && job.source_record_url !== job.source_url &&
      <a href={job.source_record_url} target="_blank" rel="noreferrer">{copy('observationSource')}</a>}
  </>
}

export function MarketObservedJob({ job, places, opening, linkedCardUnavailable, onShowMap, onShowInList, onOpenCard, onReviewSource,
  relinkReference, onRelink, onRefreshObservations }: {
  job: ObservedJob
  places: WorkplaceChoice[]
  opening: boolean
  linkedCardUnavailable: boolean
  onShowMap?: (index: number) => void
  onShowInList?: () => void
  onOpenCard: (key: string, trigger: HTMLButtonElement) => void
  onReviewSource: () => void
  relinkReference: MarketRelinkReference
  onRelink: (candidate: MarketRelinkCandidate) => void
  onRefreshObservations: () => void
}) {
  const { copy, language, regionLabel } = useMarketObservedCopy()
  const place = places.length === 1 ? places[0] : undefined
  const linkedCard = linkedCardUnavailable ? null : job.card_key
  const regionCodes = places.length ? places.map(({ workplace }) => workplace.region ?? job.region) : [job.region]
  const regionLabels = [...new Set(regionCodes.map(code => code ? regionLabel(code) : copy('unknown')))]
  const savedCardAction = useRef<HTMLButtonElement>(null)
  const focusAfterRelink = useRef(false)
  useLayoutEffect(() => {
    if (linkedCard && focusAfterRelink.current) {
      focusAfterRelink.current = false
      savedCardAction.current?.focus()
    }
  }, [linkedCard])
  const showWorkplaceName = (choice: WorkplaceChoice) =>
    copy('showWorkplaceOnMap', [choice.workplace.label, choice.distinction].filter(Boolean).join(' · '))
  return <article className="market-evidence__job" aria-label={job.title}>
    <h4>{job.title}</h4>
    {job.employer && <p>{job.employer}</p>}
    <dl>
      <div><dt>{copy('role')}</dt><dd>{job.role}</dd></div>
      <div><dt>{copy('region')}</dt><dd>{regionLabels.join(' · ')}</dd></div>
      <div><dt>{copy('workMode')}</dt><dd>{copy(job.work_mode ?? 'unknown')}</dd></div>
      <div><dt>{copy('published')}</dt><dd>{job.published_on
        ? <time dateTime={job.published_on}>{formatDate(job.published_on, language)}</time> : copy('unknown')}</dd></div>
      {job.posted_workplace_address && <div className="market-evidence__posted-address"><dt>{copy('employerAddress')}</dt>
        <dd><a href={job.source_url} target="_blank" rel="noreferrer" aria-label={copy('addressInPosting', job.posted_workplace_address)}>
          {job.posted_workplace_address}
        </a></dd>
      </div>}
      <div><dt>{copy(places.length > 1 ? 'locations' : 'location')}</dt><dd>{place ? <WorkplaceEvidence {...place} />
        : places.length ? <ul className="market-evidence__workplaces">{places.map(choice => <li key={choice.index}>
          <WorkplaceEvidence {...choice} />
          {onShowMap && <button type="button"
            aria-label={showWorkplaceName(choice)}
            onClick={() => onShowMap(choice.index)}>{copy('showOnMap')}</button>}
        </li>)}</ul>
        : copy(job.work_mode === 'remote' ? 'remoteWork' : 'noCoordinates')}</dd></div>
    </dl>
    <div>
      <div className="market-evidence__actions">
        <MarketJobSourceLinks job={job} />
        {linkedCard ? <button type="button" ref={savedCardAction} data-card-key={linkedCard} aria-disabled={opening}
          onClick={event => { if (!opening) onOpenCard(linkedCard, event.currentTarget) }}>{copy('openCard')}</button>
          : <button type="button" onClick={onReviewSource}>{copy('reviewSource')}</button>}
        {place && onShowMap && <button type="button" aria-label={place.distinction ? showWorkplaceName(place) : undefined}
          onClick={() => onShowMap(place.index)}>{copy('showOnMap')}</button>}
        {onShowInList && <button type="button" onClick={onShowInList}>{copy('showInList')}</button>}
      </div>
      <MarketCardRelink key={`${relinkReference.fileSha256}:${relinkReference.postingId}`} reference={relinkReference} available={!linkedCard}
        onOpenCard={onOpenCard} onRefreshObservations={onRefreshObservations}
        onLinked={(candidate, restoreFocus) => { focusAfterRelink.current = restoreFocus; onRelink(candidate) }} />
    </div>
  </article>
}
