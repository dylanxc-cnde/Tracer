import { useLayoutEffect, useRef } from 'react'
import { MarketCardRelink } from './MarketCardRelink'
import type { MarketRelinkCandidate, MarketRelinkReference } from './marketCardRelinkApi'
import { formatDay, precisionLabels, regions, workModes } from './observations'
import type { ObservedJob, WorkplaceChoice } from './observations'

function WorkplaceEvidence({ workplace, distinction }: WorkplaceChoice) {
  return <><a href={workplace.source_url} target="_blank" rel="noreferrer">{workplace.label}</a>
    {' · '}{precisionLabels[workplace.precision]}{distinction && ` · ${distinction}`}</>
}

function showWorkplaceName(choice: WorkplaceChoice) {
  return `Show ${[choice.workplace.label, choice.distinction].filter(Boolean).join(' · ')} on map`
}

export function MarketJobSourceLinks({ job }: { job: Pick<ObservedJob, 'source_url' | 'source_record_url'> }) {
  return <>
    <a href={job.source_url} target="_blank" rel="noreferrer">Open original posting</a>
    {job.source_record_url && job.source_record_url !== job.source_url &&
      <a href={job.source_record_url} target="_blank" rel="noreferrer">View observation source</a>}
  </>
}

export function MarketObservedJob({ job, places, opening, linkedCardUnavailable, onShowMap, onShowInList, onOpenCard, onReviewSource,
  relinkReference, onRelink }: {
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
}) {
  const place = places.length === 1 ? places[0] : undefined
  const linkedCard = linkedCardUnavailable ? null : job.card_key
  const regionCodes = places.length ? places.map(({ workplace }) => workplace.region ?? job.region) : [job.region]
  const regionLabels = [...new Set(regionCodes.map(code => code ? regions[code] : 'Unknown'))]
  const savedCardAction = useRef<HTMLButtonElement>(null)
  const focusAfterRelink = useRef(false)
  useLayoutEffect(() => {
    if (linkedCard && focusAfterRelink.current) {
      focusAfterRelink.current = false
      savedCardAction.current?.focus()
    }
  }, [linkedCard])
  return <article className="market-evidence__job" aria-label={job.title}>
    <h4>{job.title}</h4>
    {job.employer && <p>{job.employer}</p>}
    <dl>
      <div><dt>Role</dt><dd>{job.role}</dd></div>
      <div><dt>Region</dt><dd>{regionLabels.join(' · ')}</dd></div>
      <div><dt>Work mode</dt><dd>{job.work_mode ? workModes[job.work_mode] : 'Unknown'}</dd></div>
      <div><dt>Published</dt><dd>{job.published_on ? <time dateTime={job.published_on}>{formatDay(job.published_on)}</time> : 'Unknown'}</dd></div>
      {job.posted_workplace_address && <div className="market-evidence__posted-address"><dt>Employer-stated address</dt>
        <dd><a href={job.source_url} target="_blank" rel="noreferrer" aria-label={`${job.posted_workplace_address} in the original posting`}>
          {job.posted_workplace_address}
        </a></dd>
      </div>}
      <div><dt>{places.length > 1 ? 'Locations' : 'Location'}</dt><dd>{place ? <WorkplaceEvidence {...place} />
        : places.length ? <ul className="market-evidence__workplaces">{places.map(choice => <li key={choice.index}>
          <WorkplaceEvidence {...choice} />
          {onShowMap && <button type="button"
            aria-label={showWorkplaceName(choice)}
            onClick={() => onShowMap(choice.index)}>Show on map</button>}
        </li>)}</ul>
        : job.work_mode === 'remote' ? 'Remote work' : 'Coordinates unavailable'}</dd></div>
    </dl>
    <div>
      <div className="market-evidence__actions">
        <MarketJobSourceLinks job={job} />
        {linkedCard ? <button type="button" ref={savedCardAction} data-card-key={linkedCard} aria-disabled={opening}
          onClick={event => { if (!opening) onOpenCard(linkedCard, event.currentTarget) }}>Open saved Card</button>
          : <button type="button" onClick={onReviewSource}>Review source for a Card</button>}
        {place && onShowMap && <button type="button" aria-label={place.distinction ? showWorkplaceName(place) : undefined}
          onClick={() => onShowMap(place.index)}>Show on map</button>}
        {onShowInList && <button type="button" onClick={onShowInList}>Show in list</button>}
      </div>
      <MarketCardRelink key={`${relinkReference.fileSha256}:${relinkReference.postingId}`} reference={relinkReference} available={!linkedCard}
        onOpenCard={onOpenCard} onLinked={(candidate, restoreFocus) => { focusAfterRelink.current = restoreFocus; onRelink(candidate) }} />
    </div>
  </article>
}
