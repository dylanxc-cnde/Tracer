import type { regions, workModes, Workplace } from './observations'
import type { ObservationChange } from './marketTracking'
import { useTrackingCopy } from './marketTrackingCopy'

type ChangedField = ObservationChange['changed_fields'][number]
type ObservedValue = string | Workplace[] | null
type FieldObservation = {
  value: ObservedValue
  observedOn: string
  sourceUrl: string
  recordUrl?: string
}

const sides = {
  prior: { observation: 'priorObservation', workplaces: 'priorWorkplaces', workplaceLink: 'priorWorkplaceLink',
    workplaceAria: 'priorWorkplaceAria', posting: 'priorPosting', postingAria: 'priorPostingAria',
    source: 'priorSource', sourceAria: 'priorSourceAria' },
  current: { observation: 'currentObservation', workplaces: 'currentWorkplaces', workplaceLink: 'currentWorkplaceLink',
    workplaceAria: 'currentWorkplaceAria', posting: 'currentPosting', postingAria: 'currentPostingAria',
    source: 'currentSource', sourceAria: 'currentSourceAria' },
} as const
const precisionLabels = { worksite: 'worksite', city: 'cityPrecision', region: 'regionPrecision' } as const

type EvidenceSide = keyof typeof sides

function EvidenceValue({ field, value, side }: { field: ChangedField; value: ObservedValue; side: EvidenceSide }) {
  const { copy, day, observedCopy, regionLabel } = useTrackingCopy()
  const labels = sides[side]
  if (value === null) return copy('fieldUnknown')
  if (Array.isArray(value)) return <ul className="market-tracking__evidence-workplaces" aria-label={copy(labels.workplaces)}>
    {value.map(place => {
      const coordinates = `${place.latitude}°, ${place.longitude}°`
      const location = [observedCopy(precisionLabels[place.precision]), place.region && regionLabel(place.region), coordinates].filter(Boolean).join(' · ')
      return <li key={JSON.stringify([place.label, place.precision, place.region, coordinates, place.source_url])}>
        <strong>{place.label}</strong>
        <span>{location}</span>
        <a href={place.source_url} target="_blank" rel="noreferrer"
          aria-label={copy(labels.workplaceAria, place.label, location)}>{copy(labels.workplaceLink)}</a>
      </li>
    })}
  </ul>
  if (field === 'published_on') return <time dateTime={value}>{day(value)}</time>
  if (field === 'region') return regionLabel(value as keyof typeof regions)
  if (field === 'work_mode') return observedCopy(value as keyof typeof workModes)
  return value
}

function CapturedField({ field, side, observation }: {
  field: ChangedField; side: EvidenceSide; observation?: FieldObservation
}) {
  const { copy, day, field: fieldName } = useTrackingCopy()
  const labels = sides[side]
  const name = fieldName(field)
  return <dd className="market-tracking__field-evidence">
    <strong>{copy(labels.observation)}</strong>
    {observation ? <>
      <div><EvidenceValue field={field} value={observation.value} side={side} /></div>
      <p>{copy('observed')} <time dateTime={observation.observedOn}>{day(observation.observedOn)}</time>{' '}
        <a href={observation.sourceUrl} target="_blank" rel="noreferrer"
          aria-label={copy(labels.postingAria, name)}>{copy(labels.posting)}</a>
        {observation.recordUrl && observation.recordUrl !== observation.sourceUrl && <>{' '}
          <a href={observation.recordUrl} target="_blank" rel="noreferrer"
            aria-label={copy(labels.sourceAria, name)}>{copy(labels.source)}</a></>}
      </p>
    </> : <p>{copy('priorUnavailable')}</p>}
  </dd>
}

export function MarketTrackedFieldEvidence({ change, observedOn }: { change: ObservationChange; observedOn: string }) {
  const { copy, field: fieldName } = useTrackingCopy()
  if (change.changed_fields.length === 0) return null
  const { job } = change
  return <details className="market-tracking__field-comparison information-details">
    <summary>{copy('compareFields')}</summary>
    <dl className="information-reveal">{change.changed_fields.map(field => {
      const prior = change.previous_evidence?.[field]
      const previous = prior && { value: prior.value, observedOn: prior.observation.observed_on,
        sourceUrl: prior.source_url, recordUrl: prior.source_record_url }
      const value = field === 'workplaces' ? job.workplaces ?? (job.workplace ? [job.workplace] : null) : job[field] ?? null
      return <div key={field}>
        <dt>{fieldName(field)}</dt>
        <CapturedField field={field} side="prior" observation={previous} />
        <CapturedField field={field} side="current" observation={{ value, observedOn, sourceUrl: job.source_url,
          recordUrl: job.source_record_url }} />
      </div>
    })}</dl>
  </details>
}
