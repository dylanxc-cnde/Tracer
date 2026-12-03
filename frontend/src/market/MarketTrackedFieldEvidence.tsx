import { formatDay, precisionLabels, regions, workModes } from './observations'
import type { Workplace } from './observations'
import { changedFieldLabels } from './marketTracking'
import type { ObservationChange } from './marketTracking'
import { languages, useFirstVisitLanguage } from '../firstVisitLanguage'

type ChangedField = ObservationChange['changed_fields'][number]
type ObservedValue = string | Workplace[] | null
type FieldObservation = {
  value: ObservedValue
  observedOn: string
  sourceUrl: string
  recordUrl?: string
}

function EvidenceValue({ field, value, side }: { field: ChangedField; value: ObservedValue; side: 'Prior' | 'Current' }) {
  if (value === null) return 'Value not recorded'
  if (Array.isArray(value)) return <ul className="market-tracking__evidence-workplaces" aria-label={`${side} workplaces`}>
    {value.map(place => {
      const coordinates = `${place.latitude}°, ${place.longitude}°`
      const location = [precisionLabels[place.precision], place.region && regions[place.region], coordinates].filter(Boolean).join(' · ')
      return <li key={JSON.stringify([place.label, location, place.source_url])}>
        <strong>{place.label}</strong>
        <span>{location}</span>
        <a href={place.source_url} target="_blank" rel="noreferrer"
          aria-label={`${side} workplace source for ${place.label} (${location})`}>{side} workplace source</a>
      </li>
    })}
  </ul>
  if (field === 'published_on') return <time dateTime={value}>{formatDay(value)}</time>
  if (field === 'region') return regions[value as keyof typeof regions]
  if (field === 'work_mode') return workModes[value as keyof typeof workModes]
  return value
}

function CapturedField({ field, side, observation }: {
  field: ChangedField; side: 'Prior' | 'Current'; observation?: FieldObservation
}) {
  return <dd className="market-tracking__field-evidence">
    <strong>{side === 'Prior' ? 'Previous observation' : 'Current observation'}</strong>
    {observation ? <>
      <div><EvidenceValue field={field} value={observation.value} side={side} /></div>
      <p>Observed <time dateTime={observation.observedOn}>{formatDay(observation.observedOn)}</time>{' '}
        <a href={observation.sourceUrl} target="_blank" rel="noreferrer"
          aria-label={`${side} source posting for ${changedFieldLabels[field]}`}>{side} source posting</a>
        {observation.recordUrl && observation.recordUrl !== observation.sourceUrl && <>{' '}
          <a href={observation.recordUrl} target="_blank" rel="noreferrer"
            aria-label={`${side} observation source for ${changedFieldLabels[field]}`}>{side} observation source</a></>}
      </p>
    </> : <p>Previous value unavailable</p>}
  </dd>
}

export function MarketTrackedFieldEvidence({ change, observedOn }: { change: ObservationChange; observedOn: string }) {
  const { language } = useFirstVisitLanguage()
  const compare = ['Compare changed fields', '对比变化内容', 'Geänderte Angaben vergleichen', 'Comparer les informations modifiées'][languages.indexOf(language)]
  if (change.changed_fields.length === 0) return null
  const { job } = change
  return <details className="market-tracking__field-comparison information-details">
    <summary>{compare}</summary>
    <dl className="information-reveal">{change.changed_fields.map(field => {
      const prior = change.previous_evidence?.[field]
      const previous = prior && { value: prior.value, observedOn: prior.observation.observed_on,
        sourceUrl: prior.source_url, recordUrl: prior.source_record_url }
      const value = field === 'workplaces' ? job.workplaces ?? (job.workplace ? [job.workplace] : null) : job[field] ?? null
      return <div key={field}>
        <dt>{changedFieldLabels[field]}</dt>
        <CapturedField field={field} side="Prior" observation={previous} />
        <CapturedField field={field} side="Current" observation={{ value, observedOn, sourceUrl: job.source_url,
          recordUrl: job.source_record_url }} />
      </div>
    })}</dl>
  </details>
}
