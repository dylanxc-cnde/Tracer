import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { MarketJobSourceLinks } from './MarketObservedJob'
import { formatDay, precisionLabels, regions, workModes } from './observations'
import type { MarketObservation } from './observations'
import { changedFieldLabels, getMarketTracking, MarketTrackingError, sameTrackingConditions, sameTrackingScope, saveMarketTracking } from './marketTracking'
import type {
  MarketTracking, ObservationChange, PreviousFieldEvidence, SaveMarketTracking, TrackingChoice, TrackingConditions, TrackingScope,
} from './marketTracking'
import type { MarketJobRead } from '../pages/marketJobs'
import './MarketTrackingPanel.css'

type Draft = { intent: 'start' | 'conditions' | 'state'; choice: TrackingChoice; scope: TrackingScope; baseline?: string }
type Recovery = { draft: Draft; checked: boolean; previouslyChecked?: boolean }
type Feedback = { error: boolean; text: string }

const kindLabels = { new: 'New', changed: 'Changed', reposted: 'Reposted' } as const

function conditionName({ region, role }: TrackingConditions) {
  const place = region === 'unknown' ? 'Unknown region' : region ? regions[region] : 'All regions'
  return `${role ?? 'All roles'} · ${place}`
}

function desiredChoice(draft: Draft, saved: MarketTracking['settings']): TrackingChoice {
  if (!saved) return draft.choice
  if (draft.intent === 'state') return { state: draft.choice.state, conditions: saved.conditions }
  return { state: saved.state, conditions: draft.choice.conditions }
}

function matchesChoice(tracking: MarketTracking, draft: Draft) {
  const saved = tracking.settings
  return !!saved && sameTrackingScope(saved, draft.scope) && saved.state === draft.choice.state &&
    sameTrackingConditions(saved.conditions, draft.choice.conditions)
}

function EvidenceValue({ field, evidence }: { field: ObservationChange['changed_fields'][number]; evidence: PreviousFieldEvidence }) {
  const { value } = evidence
  if (Array.isArray(value)) return <ul className="market-tracking__evidence-workplaces" aria-label="Prior workplaces">
    {value.map(place => {
      const coordinates = `${place.latitude}°, ${place.longitude}°`
      const location = [precisionLabels[place.precision], place.region && regions[place.region], coordinates].filter(Boolean).join(' · ')
      return <li key={JSON.stringify([place.label, location, place.source_url])}>
        <strong>{place.label}</strong>
        <span>{location}</span>
        <a href={place.source_url} target="_blank" rel="noreferrer"
          aria-label={`Prior workplace source for ${place.label} (${location})`}>Prior workplace source</a>
      </li>
    })}
  </ul>
  if (field === 'published_on') return <time dateTime={value}>{formatDay(value)}</time>
  if (field === 'region') return regions[value as keyof typeof regions]
  if (field === 'work_mode') return workModes[value as keyof typeof workModes]
  return value
}

function ChangeRow({ change, observedOn, onOpenCard, opening, cardMissing, onShowCurrent }: {
  change: ObservationChange; observedOn: string; onOpenCard: (key: string, trigger: HTMLButtonElement) => void
  opening: boolean; cardMissing: boolean
  onShowCurrent?: (trigger: HTMLButtonElement) => void
}) {
  const { job } = change
  const cardKey = job.card_key
  const previousFields = change.changed_fields.flatMap(field => {
    const evidence = change.previous_evidence?.[field]
    return evidence ? [{ field, evidence }] : []
  })
  return <li>
    <article className="market-tracking__change" aria-label={job.title}>
      <div className="market-tracking__job-title"><span>{kindLabels[change.kind]}</span><h4>{job.title}</h4></div>
      {job.employer && <p>{job.employer}</p>}
      <p>Observed <time dateTime={observedOn}>{formatDay(observedOn)}</time> · Published{' '}
        {job.published_on ? <time dateTime={job.published_on}>{formatDay(job.published_on)}</time> : 'unknown'}</p>
      {change.changed_fields.length > 0 && <p>Changed fields · {change.changed_fields.map(field => changedFieldLabels[field]).join(', ')}</p>}
      {change.prior_observation && <p>Previously observed <time dateTime={change.prior_observation.observed_on}>{formatDay(change.prior_observation.observed_on)}</time>
        {change.previous_published_on && <> · Previous publication <time dateTime={change.previous_published_on}>{formatDay(change.previous_published_on)}</time></>}</p>}
      {previousFields.length > 0 && <details className="market-tracking__previous-evidence information-details">
        <summary>Previous field evidence</summary>
        <dl className="information-reveal">{previousFields.map(({ field, evidence }) => <div key={field}>
          <dt>{changedFieldLabels[field]}</dt>
          <dd><EvidenceValue field={field} evidence={evidence} />{field === 'workplaces' ? 'Observed ' : ' · Observed '}
            <time dateTime={evidence.observation.observed_on}>{formatDay(evidence.observation.observed_on)}</time>{' '}
            <a href={evidence.source_url} target="_blank" rel="noreferrer"
              aria-label={`Prior source posting for ${changedFieldLabels[field]}`}>Prior source posting</a>
            {evidence.source_record_url && evidence.source_record_url !== evidence.source_url && <>{' '}
              <a href={evidence.source_record_url} target="_blank" rel="noreferrer"
                aria-label={`Prior observation source for ${changedFieldLabels[field]}`}>Prior observation source</a></>}
          </dd>
        </div>)}</dl>
      </details>}
      <div className="market-evidence__actions">
        <MarketJobSourceLinks job={job} />
        {onShowCurrent && <button type="button" onClick={event => onShowCurrent(event.currentTarget)}>Show in observed postings</button>}
        {cardKey && !cardMissing && <button type="button" data-card-key={cardKey} aria-disabled={opening}
          onClick={event => { if (!opening) onOpenCard(cardKey, event.currentTarget) }}>Open saved Card</button>}
      </div>
    </article>
  </li>
}

export function MarketTrackingPanel({ observation, conditions, onOpenCard, onDismissCard, cardRead, missingCardKeys,
  disclosure, initiallyOpen, onShowCurrent }: {
  observation: MarketObservation | null
  conditions: TrackingConditions
  onOpenCard: (key: string, trigger: HTMLButtonElement) => void
  onDismissCard: (disclosure: HTMLDetailsElement) => void
  cardRead: MarketJobRead | null
  missingCardKeys: ReadonlySet<string>
  disclosure: RefObject<HTMLDetailsElement | null>
  initiallyOpen: boolean
  onShowCurrent: (fileSha256: string, postingId: string, trigger: HTMLButtonElement) => void
}) {
  const [open, setOpen] = useState(initiallyOpen)
  const [tracking, setTracking] = useState<MarketTracking | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [readFailed, setReadFailed] = useState(false)
  const [recovery, setRecovery] = useState<Recovery | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [limit, setLimit] = useState(15)
  const readRequest = useRef<AbortController | null>(null)
  const writeRequest = useRef<AbortController | null>(null)
  const reloadAfterWrite = useRef(false)
  const summary = useRef<HTMLElement>(null)
  const recoveryFocus = useRef<HTMLButtonElement | null>(null)
  const settings = tracking?.settings
  const candidate = observation?.comparable && observation.source.posting_id_namespace ? observation : null

  useEffect(() => () => { readRequest.current?.abort(); writeRequest.current?.abort() }, [])
  useEffect(() => {
    const previous = recoveryFocus.current
    if (previous && !recovery) {
      recoveryFocus.current = null
      if (document.activeElement === previous || document.activeElement === document.body) summary.current?.focus()
    }
  }, [recovery])

  async function read(forRecovery = false, trigger?: HTMLButtonElement) {
    if (writeRequest.current) { reloadAfterWrite.current = true; return }
    readRequest.current?.abort()
    const request = new AbortController()
    readRequest.current = request
    const previous = recovery
    setRecovery(current => current?.checked ? { ...current, checked: false } : current)
    setLoading(true)
    setReadFailed(false)
    if (forRecovery) setFeedback(null)
    try {
      const result = await getMarketTracking(request.signal)
      if (request.signal.aborted || readRequest.current !== request) return
      setTracking(result)
      setLimit(15)
      if (!forRecovery || !previous) return
      if (matchesChoice(result, previous.draft)) {
        if (trigger && document.activeElement === trigger) recoveryFocus.current = trigger
        setRecovery(null)
        setFeedback({ error: false, text: 'Saved tracking matches your pending change.' })
      } else {
        setRecovery({ draft: previous.draft, checked: true, previouslyChecked: true })
        setFeedback({ error: false, text: 'Saved tracking read. Review it before applying your retained change.' })
      }
    } catch {
      if (!request.signal.aborted && readRequest.current === request) setReadFailed(true)
    } finally {
      if (readRequest.current === request) {
        readRequest.current = null
        if (!request.signal.aborted) setLoading(false)
      }
    }
  }

  const onLatestObservation = useEffectEvent(() => { void read() })
  useEffect(() => { if (open) onLatestObservation() }, [open, observation])

  async function save(draft: Draft, trigger: HTMLButtonElement, fromRecovery = false) {
    if (readRequest.current || writeRequest.current || !tracking || readFailed) return
    if (settings ? !sameTrackingScope(settings, draft.scope) : !candidate || candidate.file_sha256 !== draft.baseline) return
    const body: SaveMarketTracking = { ...desiredChoice(draft, settings ?? null), expected_revision: settings?.revision ?? 0,
      ...(!settings && draft.baseline ? { baseline_file_sha256: draft.baseline } : {}) }
    const request = new AbortController()
    writeRequest.current = request
    setSaving(true)
    setFeedback(null)
    try {
      const result = await saveMarketTracking(body, request.signal)
      if (request.signal.aborted || writeRequest.current !== request) return
      if (!result.settings || !sameTrackingScope(result.settings, draft.scope)) {
        throw new MarketTrackingError('Could not confirm this tracking scope. Read saved tracking before another save.')
      }
      if (fromRecovery && document.activeElement === trigger) recoveryFocus.current = trigger
      setTracking(result)
      setLimit(15)
      setRecovery(null)
      setFeedback({ error: false, text: draft.intent === 'state' ? (body.state === 'paused' ? 'Tracking paused.' : 'Tracking resumed.') : 'Tracking conditions saved.' })
    } catch (caught) {
      if (request.signal.aborted || writeRequest.current !== request) return
      const error = caught instanceof MarketTrackingError ? caught : new MarketTrackingError('Could not confirm the tracking change. Read saved tracking before another save.')
      setRecovery({ draft: { ...draft, choice: { state: body.state, conditions: body.conditions } }, checked: false, previouslyChecked: fromRecovery })
      setFeedback({ error: true, text: error.message })
    } finally {
      if (writeRequest.current === request) {
        writeRequest.current = null
        if (!request.signal.aborted) {
          setSaving(false)
          if (reloadAfterWrite.current && disclosure.current?.open) void read()
          reloadAfterWrite.current = false
        }
      }
    }
  }

  const busy = loading || saving
  const canChange = !busy && !readFailed && tracking !== null
  const comparison = tracking?.comparison
  const currentPostingIds = observation && comparison?.current.file_sha256 === observation.file_sha256
    ? new Set(observation.jobs.map(job => job.source_posting_id)) : null
  const savedLatest = tracking?.latest
  const draft = recovery?.draft
  const canReapply = !!draft && !!recovery?.checked && canChange && (settings
    ? sameTrackingScope(settings, draft.scope)
    : !!candidate && sameTrackingScope(candidate, draft.scope))

  return <details ref={disclosure} className="market-tracking" open={open} onToggle={event => {
    if (event.currentTarget !== event.target) return
    const expanded = event.currentTarget.open
    if (!expanded || event.oldState === 'open') onDismissCard(event.currentTarget)
    if (!expanded) {
      readRequest.current?.abort()
      readRequest.current = null
      setLoading(false)
    }
    setOpen(expanded)
  }}>
    <summary ref={summary} onClick={() => {
      const panel = disclosure.current
      if (panel?.open) onDismissCard(panel)
    }}>Observation tracking</summary>
    <div className="market-tracking__body">
      {!tracking && !readFailed && <p role="status">Reading saved tracking…</p>}
      {tracking && loading && <p role="status">Reading saved tracking…</p>}
      {saving && <p role="status">Saving tracking…</p>}
      {readFailed && <p role="alert" className="market-evidence__error">Could not read saved tracking. Try again.</p>}
      {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'market-evidence__error' : undefined}>{feedback.text}</p>}
      {!settings && tracking && <p>Tracking compares complete observations from one source with stable posting IDs.{' '}
        {candidate ? <>The baseline was observed <time dateTime={candidate.observed_on}>{formatDay(candidate.observed_on)}</time>.</> : 'Import an eligible batch to start.'}</p>}
      {settings && <div className="market-tracking__scope">
        <h3>{conditionName(settings.conditions)}</h3>
        <p>{settings.state === 'active' ? 'Tracking active' : 'Tracking paused'} · <a href={settings.source.url} target="_blank" rel="noreferrer">{settings.source.name}</a></p>
        <p>{settings.cohort.label} · Method {settings.cohort.method_version} · Germany</p>
        {settings.source.attribution && <p>{settings.source.attribution}</p>}
        {settings.source.license_url && <a href={settings.source.license_url} target="_blank" rel="noreferrer">Source reuse terms</a>}
        {savedLatest && <p>Latest tracked observation <time dateTime={savedLatest.observed_on}>{formatDay(savedLatest.observed_on)}</time></p>}
        {savedLatest && observation && observation.file_sha256 !== savedLatest.file_sha256 && <p>
          The browsing batch observed <time dateTime={observation.observed_on}>{formatDay(observation.observed_on)}</time> is separate from this tracking comparison.
        </p>}
      </div>}
      {tracking && !recovery && <div className="market-tracking__controls">
        <p>Current explorer conditions · {conditionName(conditions)}</p>
        <div className="market-evidence__actions">
          <button type="button" aria-disabled={!canChange || (!settings && !candidate) || (!!settings && sameTrackingConditions(conditions, settings.conditions))}
            onClick={event => {
              if (!canChange || (settings && sameTrackingConditions(conditions, settings.conditions))) return
              const scope = settings ?? candidate
              if (scope) void save({ intent: settings ? 'conditions' : 'start', scope, baseline: candidate?.file_sha256,
                choice: { state: settings?.state ?? 'active', conditions } }, event.currentTarget)
            }}>Save tracking conditions</button>
          {settings && <button type="button" aria-disabled={!canChange} onClick={event => {
            if (canChange) void save({ intent: 'state', scope: settings, choice: {
              conditions: settings.conditions, state: settings.state === 'active' ? 'paused' : 'active',
            } }, event.currentTarget)
          }}>{settings.state === 'active' ? 'Pause tracking' : 'Resume tracking'}</button>}
        </div>
      </div>}
      {recovery && <div className="market-tracking__recovery">
        <p>Retained change · {conditionName(recovery.draft.choice.conditions)} · {recovery.draft.choice.state}</p>
        {canReapply && !settings && candidate && <p>The baseline would be the batch observed <time dateTime={candidate.observed_on}>{formatDay(candidate.observed_on)}</time>.</p>}
        {recovery.checked && !canReapply && !busy && <p>Refresh observations or discard this change before starting another.</p>}
        <div className="market-evidence__actions">
          <button type="button" aria-disabled={busy} onClick={event => { if (!busy) void read(true, event.currentTarget) }}>Read saved tracking</button>
          {recovery.previouslyChecked && <button type="button" aria-disabled={!canReapply} onClick={event => {
            if (canReapply) void save({ ...recovery.draft, baseline: candidate?.file_sha256 }, event.currentTarget, true)
          }}>Apply retained tracking change</button>}
          <button type="button" aria-disabled={busy} onClick={event => {
            if (busy) return
            if (document.activeElement === event.currentTarget) recoveryFocus.current = event.currentTarget
            setRecovery(null)
            setFeedback(null)
          }}>Discard retained change</button>
        </div>
      </div>}
      {!recovery && <div className="market-evidence__actions"><button type="button" aria-disabled={busy}
        onClick={() => { if (!busy) void read() }}>{readFailed ? 'Retry loading tracking' : 'Refresh tracking'}</button></div>}
      {settings && !comparison && <p>Import a later comparable batch from this source to see changes.</p>}
      {comparison && <>
        <div className="market-tracking__comparison"><h3>Tracked changes</h3>
          <p>Observed <time dateTime={comparison.previous.observed_on}>{formatDay(comparison.previous.observed_on)}</time>{' to '}
            <time dateTime={comparison.current.observed_on}>{formatDay(comparison.current.observed_on)}</time></p></div>
        {comparison.changes.length === 0 && <p>No tracked changes match these conditions.</p>}
        {comparison.changes.length > 0 && <ul aria-label="Tracked job changes">
          {comparison.changes.slice(0, limit).map(change => <ChangeRow key={change.job.source_posting_id} change={change}
            observedOn={comparison.current.observed_on} onOpenCard={onOpenCard}
            opening={cardRead?.status === 'loading' && cardRead.cardKey === change.job.card_key}
            cardMissing={change.job.card_key !== null && missingCardKeys.has(change.job.card_key)}
            onShowCurrent={currentPostingIds?.has(change.job.source_posting_id)
              ? trigger => onShowCurrent(comparison.current.file_sha256, change.job.source_posting_id, trigger) : undefined} />)}
        </ul>}
        {comparison.changes.length > limit && <div className="market-evidence__actions">
          <button type="button" onClick={() => setLimit(value => value + 15)}>Show more tracked changes</button></div>}
      </>}
    </div>
  </details>
}
