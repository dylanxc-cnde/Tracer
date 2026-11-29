import { formatDay, precisionLabels, regions, workModes } from './observations'
import type { ObservedJob, WorkplaceChoice } from './observations'

export function MarketObservedJob({ job, places, opening, linkedCardUnavailable, onShowMap, onShowInList, onOpenCard, onReviewSource }: {
  job: ObservedJob
  places: WorkplaceChoice[]
  opening: boolean
  linkedCardUnavailable: boolean
  onShowMap?: (index: number) => void
  onShowInList?: () => void
  onOpenCard: (key: string, trigger: HTMLButtonElement) => void
  onReviewSource: (url: string) => void
}) {
  const place = places.length === 1 ? places[0] : undefined
  const linkedCard = linkedCardUnavailable ? null : job.card_key
  const regionCodes = places.length ? places.map(({ workplace }) => workplace.region ?? job.region) : [job.region]
  const regionLabels = [...new Set(regionCodes.map(code => code ? regions[code] : 'Unknown'))]
  return <article className="market-evidence__job" aria-label={job.title}>
    <h4>{job.title}</h4>
    {job.employer && <p>{job.employer}</p>}
    <dl>
      <div><dt>Role</dt><dd>{job.role}</dd></div>
      <div><dt>Region</dt><dd>{regionLabels.join(' · ')}</dd></div>
      <div><dt>Work mode</dt><dd>{job.work_mode ? workModes[job.work_mode] : 'Unknown'}</dd></div>
      <div><dt>Published</dt><dd>{job.published_on ? <time dateTime={job.published_on}>{formatDay(job.published_on)}</time> : 'Unknown'}</dd></div>
      <div><dt>{places.length > 1 ? 'Locations' : 'Location'}</dt><dd>{place ? <><a href={place.workplace.source_url} target="_blank" rel="noreferrer">{place.workplace.label}</a> · {precisionLabels[place.workplace.precision]}</>
        : places.length ? <ul className="market-evidence__workplaces">{places.map(({ workplace, index }) => <li key={index}>
          <a href={workplace.source_url} target="_blank" rel="noreferrer">{workplace.label}</a> · {precisionLabels[workplace.precision]}
          {onShowMap && <button type="button" aria-label={`Show ${workplace.label} on map`} onClick={() => onShowMap(index)}>Show on map</button>}
        </li>)}</ul>
        : job.work_mode === 'remote' ? 'Remote work' : 'Coordinates unavailable'}</dd></div>
    </dl>
    <div className="market-evidence__actions">
      <a href={job.source_url} target="_blank" rel="noreferrer">Open original posting</a>
      {linkedCard ? <button type="button" data-card-key={linkedCard} aria-disabled={opening}
        onClick={event => { if (!opening) onOpenCard(linkedCard, event.currentTarget) }}>Open saved Card</button>
        : <button type="button" onClick={() => onReviewSource(job.source_url)}>Review source for a Card</button>}
      {place && onShowMap && <button type="button" onClick={() => onShowMap(place.index)}>Show on map</button>}
      {onShowInList && <button type="button" onClick={onShowInList}>Show in list</button>}
    </div>
  </article>
}
