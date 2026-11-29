import { formatDay, mappedWorkplace, precisionLabels, regions, workModes } from './observations'
import type { ObservedJob } from './observations'

export function MarketObservedJob({ job, opening, linkedCardUnavailable, onShowMap, onOpenCard, onReviewSource }: {
  job: ObservedJob
  opening: boolean
  linkedCardUnavailable: boolean
  onShowMap?: () => void
  onOpenCard: (key: string, trigger: HTMLButtonElement) => void
  onReviewSource: (url: string) => void
}) {
  const place = mappedWorkplace(job)
  const linkedCard = linkedCardUnavailable ? null : job.card_key
  return <article className="market-evidence__job" aria-label={job.title}>
    <h4>{job.title}</h4>
    {job.employer && <p>{job.employer}</p>}
    <dl>
      <div><dt>Role</dt><dd>{job.role}</dd></div>
      <div><dt>Region</dt><dd>{job.region ? regions[job.region] : 'Unknown'}</dd></div>
      <div><dt>Work mode</dt><dd>{job.work_mode ? workModes[job.work_mode] : 'Unknown'}</dd></div>
      <div><dt>Published</dt><dd>{job.published_on ? <time dateTime={job.published_on}>{formatDay(job.published_on)}</time> : 'Unknown'}</dd></div>
      <div><dt>Location</dt><dd>{place ? <><a href={place.source_url} target="_blank" rel="noreferrer">{place.label}</a> · {precisionLabels[place.precision]}</>
        : job.work_mode === 'remote' ? 'Remote work' : 'Coordinates unavailable'}</dd></div>
    </dl>
    <div className="market-evidence__actions">
      <a href={job.source_url} target="_blank" rel="noreferrer">Open original posting</a>
      {linkedCard ? <button type="button" data-card-key={linkedCard} aria-disabled={opening}
        onClick={event => { if (!opening) onOpenCard(linkedCard, event.currentTarget) }}>Open saved Card</button>
        : <button type="button" onClick={() => onReviewSource(job.source_url)}>Review source for a Card</button>}
      {place && onShowMap && <button type="button" onClick={onShowMap}>Show on map</button>}
    </div>
  </article>
}
