import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, ToggleEvent } from 'react'
import { useInformationHeight } from '../components/motion/useInformationHeight'
import { CommuteError, commuteModeNames, getCommuteEstimate, getCommuteSource } from './commute'
import type { CommuteEstimate, CommuteProvenance, CommuteSource, CommuteWorkplace } from './commute'
import { formatDay } from './observations'
import type { ObservedJob, WorkplaceChoice } from './observations'
import './MarketCommute.css'

type Draft = { confirmed: boolean; station: string; date: string; time: string }
type SourceStatus = 'idle' | 'loading' | 'retrying' | 'refreshing' | 'ready' | 'failed'
type EstimateState =
  | { status: 'idle' | 'loading' }
  | { status: 'failed'; message: string; invalidTime?: boolean }
  | { status: 'ready'; result: CommuteEstimate }

const emptyDraft: Draft = { confirmed: false, station: '', date: '', time: '' }
const berlinZone = 'Europe/Berlin'
const berlinTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: berlinZone })
const berlinOffset = new Intl.DateTimeFormat('en-GB', { timeZone: berlinZone, timeZoneName: 'longOffset' })
const oneHour = 60 * 60 * 1000
const elapsedMinutes = new Intl.NumberFormat('en-GB', { style: 'unit', unit: 'minute', unitDisplay: 'long' })
const modeList = new Intl.ListFormat('en-GB', { type: 'conjunction' })
const noPlan = {
  outside_service: 'The route source has no timetable coverage for this departure date.',
  outside_graph: 'The starting station or workplace is outside the covered route network.',
  location_not_found: 'The planner could not connect the starting station or workplace to the route network.',
  no_stop_access: 'No public transport stop is reachable for this route.',
  walking_preferred: 'The planner preferred walking for this departure.',
  no_transit: 'No planned public transport journey was found for this departure.',
  outside_search_window: 'No public transport journey was found in the two-hour departure search. Try a different departure time.',
  booking_required: 'The journeys found require booking or special arrangements. Tracer excluded them from this estimate.',
}

function SourceProvenance({ label, source }: { label: string; source: CommuteProvenance }) {
  return <div>
    <p>{label} · <a href={source.url} target="_blank" rel="noreferrer">{source.name}</a>
      {' · '}Released <time dateTime={source.released_on}>{formatDay(source.released_on)}</time></p>
    <p>{source.attribution} · <a href={source.license_url} target="_blank" rel="noreferrer">{label} reuse terms</a></p>
  </div>
}

function berlinJourneyTime(timestamp: string) {
  const instant = Date.parse(timestamp)
  const label = berlinTime.format(instant)
  const offset = berlinOffset.formatToParts(instant).find(part => part.type === 'timeZoneName')?.value
  const repeated = berlinTime.format(instant - oneHour) === label || berlinTime.format(instant + oneHour) === label
  return { label, offset, repeated }
}

function PlannedCommute({ result }: { result: Extract<CommuteEstimate, { status: 'planned' }> }) {
  const title = useId()
  const departure = berlinJourneyTime(result.departure_at)
  const arrival = berlinJourneyTime(result.arrival_at)
  const showOffsets = departure.offset !== arrival.offset || departure.repeated || arrival.repeated
  return <section className="market-commute__result information-reveal" aria-labelledby={title}>
    <h4 id={title}>Planned commute</h4>
    <p><strong>{elapsedMinutes.format(Math.ceil(result.elapsed_seconds / 60))}</strong>{' '}from the requested time, including any wait.</p>
    <dl>
      <div><dt>Planned departure</dt><dd><time dateTime={result.departure_at}>
        {departure.label}{showOffsets && departure.offset && ` ${departure.offset}`}
      </time></dd></div>
      <div><dt>Planned arrival</dt><dd><time dateTime={result.arrival_at}>
        {arrival.label}{showOffsets && arrival.offset && ` ${arrival.offset}`}
      </time></dd></div>
      <div><dt>Transport</dt><dd>{modeList.format(result.modes.map(mode => commuteModeNames[mode]))}</dd></div>
    </dl>
  </section>
}

function EstimateFeedback({ estimate, departureErrorId }: { estimate: EstimateState; departureErrorId: string }) {
  const { frameRef, contentRef, animateHeight } = useInformationHeight()
  useLayoutEffect(animateHeight, [animateHeight, estimate])

  return <div className="information-height" ref={frameRef}><div ref={contentRef}>
    {estimate.status === 'loading' && <p role="status">Checking planned commute…</p>}
    {estimate.status === 'failed' && <p role="alert" className="market-evidence__error" id={departureErrorId}>{estimate.message}</p>}
    {estimate.status === 'ready' && estimate.result.status !== 'planned' && <p role="status">
      {estimate.result.status === 'outside_search_window' && estimate.result.later_connection_found
        ? 'A scheduled public transport connection was found after the two-hour departure window. Try a later departure time.'
        : noPlan[estimate.result.status]}
    </p>}
    <div aria-live="polite">
      {estimate.status === 'ready' && estimate.result.status === 'planned' && <PlannedCommute result={estimate.result} />}
    </div>
  </div></div>
}

function CommutePanel({ workplace, latitude, longitude, observationRecheck, onFocusObservationRefresh }: {
  workplace: CommuteWorkplace; latitude: number; longitude: number
  observationRecheck: number; onFocusObservationRefresh: () => void
}) {
  const [source, setSource] = useState<CommuteSource | null>(null)
  const [sourceStatus, setSourceStatus] = useState<SourceStatus>('idle')
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [estimate, setEstimate] = useState<EstimateState>({ status: 'idle' })
  const [outdated, setOutdated] = useState<'source' | 'observation' | null>(null)
  const disclosure = useRef<HTMLDetailsElement>(null)
  const summary = useRef<HTMLElement>(null)
  const active = useRef<AbortController | null>(null)
  const sourceRetry = useRef<HTMLButtonElement>(null)
  const sourceRecoveryFrom = useRef<Element | null>(null)
  const lastObservationRecheck = useRef(observationRecheck)
  // Estimate feedback already moves the surrounding panel in flow.
  const { frameRef, contentRef, animateHeight } = useInformationHeight(false)

  useLayoutEffect(() => () => active.current?.abort(), [])
  useLayoutEffect(animateHeight, [animateHeight, outdated, sourceStatus])
  useLayoutEffect(() => {
    const previousFocus = sourceRecoveryFrom.current
    sourceRecoveryFrom.current = null
    if (outdated === 'source' && previousFocus &&
      (document.activeElement === previousFocus || document.activeElement === document.body)) {
      sourceRetry.current?.focus()
    }
  }, [outdated])
  useLayoutEffect(() => {
    if (lastObservationRecheck.current === observationRecheck) return
    lastObservationRecheck.current = observationRecheck
    if (outdated === 'observation') {
      setDraft(current => ({ ...current, confirmed: false }))
      setOutdated(null)
    }
  }, [observationRecheck, outdated])

  function cancelRequest() {
    active.current?.abort()
    active.current = null
  }

  function canAccept(request: AbortController) {
    const panel = disclosure.current
    return active.current === request && !request.signal.aborted && panel?.open &&
      !panel.parentElement?.closest('details:not([open])')
  }

  function finishRequest(request: AbortController) {
    if (active.current === request) active.current = null
  }

  async function handleReadSource() {
    if (active.current) return
    const request = new AbortController()
    active.current = request
    setSourceStatus(sourceStatus === 'failed' ? 'retrying' : sourceStatus === 'ready' ? 'refreshing' : 'loading')
    setEstimate({ status: 'idle' })
    try {
      const current = await getCommuteSource(request.signal)
      if (!canAccept(request)) return
      if (current?.id !== source?.id) {
        setDraft(emptyDraft)
      } else if (current) {
        setDraft(previous => previous.station && !current.stations.some(station => station.id === previous.station)
          ? { ...previous, station: '' } : previous)
      }
      if (document.activeElement === sourceRetry.current) summary.current?.focus({ preventScroll: true })
      setSource(current)
      setSourceStatus('ready')
      setOutdated(null)
    } catch {
      if (canAccept(request)) setSourceStatus('failed')
    } finally {
      finishRequest(request)
    }
  }

  async function handleEstimate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (active.current || !source || sourceStatus !== 'ready' || outdated ||
      !draft.confirmed || !draft.station || !draft.date || !draft.time) return
    const form = event.currentTarget
    const request = new AbortController()
    active.current = request
    setEstimate({ status: 'loading' })
    try {
      const result = await getCommuteEstimate({ ...workplace, route_source_id: source.id, origin_stop_id: draft.station,
        departure_local: `${draft.date}T${draft.time}`, workplace_confirmed: true }, request.signal)
      if (canAccept(request)) setEstimate({ status: 'ready', result })
    } catch (reason) {
      if (!canAccept(request)) return
      const code = reason instanceof CommuteError ? reason.code : null
      const activeElement = document.activeElement
      const recoveryFocus = form.contains(activeElement) ? activeElement : null
      if (code === 'market.commute_source_changed' || code === 'market.commute_invalid_station' || code === 'market.commute_not_configured') {
        sourceRecoveryFrom.current = recoveryFocus
        setOutdated('source')
        setEstimate({ status: 'idle' })
      } else if (code === 'market.commute_observation_changed' || code === 'market.commute_invalid_workplace') {
        if (recoveryFocus) onFocusObservationRefresh()
        setOutdated('observation')
        setEstimate({ status: 'idle' })
      } else if (code === 'market.commute_invalid_departure') {
        setEstimate({ status: 'failed', invalidTime: true, message: 'Choose a valid and unambiguous Berlin departure time.' })
      } else {
        setEstimate({ status: 'failed', message: 'Could not check the commute. Try again.' })
      }
    } finally {
      finishRequest(request)
    }
  }

  function handleField<Key extends keyof Draft>(key: Key, value: Draft[Key]) {
    cancelRequest()
    setDraft(previous => ({ ...previous, [key]: value }))
    setEstimate({ status: 'idle' })
  }

  function closePanel() {
    cancelRequest()
    setEstimate({ status: 'idle' })
    setSourceStatus(previous => {
      if (previous === 'loading') return 'idle'
      if (previous === 'retrying') return 'failed'
      if (previous === 'refreshing') return 'ready'
      return previous
    })
  }

  function handleToggle(event: ToggleEvent<HTMLDetailsElement>) {
    event.stopPropagation()
    if (!event.currentTarget.open) closePanel()
    else if (sourceStatus === 'idle') void handleReadSource()
  }

  const sourceBusy = sourceStatus === 'loading' || sourceStatus === 'retrying' || sourceStatus === 'refreshing'
  const estimating = estimate.status === 'loading'
  const blocked = sourceStatus !== 'ready' || outdated !== null
  const sourceFailed = sourceStatus === 'failed' || sourceStatus === 'retrying'
  const showSourceRetry = sourceFailed || sourceStatus === 'refreshing' || outdated === 'source' || sourceStatus === 'ready' && !source
  const departureError = estimate.status === 'failed' && estimate.invalidTime
  const departureErrorId = useId()
  const coordinateId = useId()

  return <details ref={disclosure} className="market-commute information-details" onToggle={handleToggle}>
    <summary ref={summary} onClick={() => { if (disclosure.current?.open) closePanel() }}>Commute options</summary>
    <div className="information-height" ref={frameRef}><div ref={contentRef}>
      <div className="market-commute__body">
        {(sourceStatus === 'idle' || sourceBusy) && <p role="status">Reading route source…</p>}
        {sourceStatus === 'failed' && <p role="alert" className="market-evidence__error">Could not read the route source. Try again.</p>}
        {sourceStatus === 'ready' && !source && <p>No route source is connected.</p>}
        {outdated === 'source' && <p role="alert" className="market-evidence__error">The route source or station changed. Refresh the route source to continue.</p>}
        {outdated === 'observation' && <p role="alert" className="market-evidence__error">This confirmed workplace is no longer current. Use Refresh observations and select it again.</p>}
        {showSourceRetry && <button type="button" ref={sourceRetry}
          aria-disabled={sourceBusy} onClick={() => { if (!sourceBusy) void handleReadSource() }}>
          {sourceFailed ? 'Retry route source' : 'Refresh route source'}
        </button>}
        {source && <>
          <p>Timetable coverage <time dateTime={source.service_start}>{formatDay(source.service_start)}</time>
            {' to '}<time dateTime={source.service_end}>{formatDay(source.service_end)}</time>. Enter departure in Berlin local time.</p>
          <form className="market-commute__form" aria-label="Check planned commute" onSubmit={event => void handleEstimate(event)}>
            <fieldset disabled={blocked}>
              <p id={coordinateId}>Workplace coordinates {latitude}°, {longitude}°</p>
              <label className="market-commute__confirmation"><input type="checkbox" name="workplace"
                checked={draft.confirmed} onChange={event => handleField('confirmed', event.target.checked)}
                aria-describedby={coordinateId} required />Confirm this workplace</label>
              <label>Starting station<select name="station" value={draft.station} onChange={event => handleField('station', event.target.value)} required>
                <option value="">Select a station</option>
                {source.stations.map(station => <option key={station.id} value={station.id}>{station.label}</option>)}
              </select></label>
              <div className="market-commute__departure">
                <label>Departure date<input type="date" name="departure-date" value={draft.date} required
                  onChange={event => handleField('date', event.target.value)} /></label>
                <label>Departure time<input type="time" name="departure-time" value={draft.time} required
                  aria-invalid={departureError || undefined} aria-describedby={departureError ? departureErrorId : undefined}
                  onChange={event => handleField('time', event.target.value)} /></label>
              </div>
              <button type="submit" aria-disabled={estimating}>Check commute</button>
            </fieldset>
          </form>
          <EstimateFeedback estimate={estimate} departureErrorId={departureErrorId} />
          <div className="market-commute__sources">
            <h4>Route sources</h4>
            <SourceProvenance label="Timetable" source={source.timetable} />
            <SourceProvenance label="Street network" source={source.street_graph} />
          </div>
        </>}
      </div>
    </div></div>
  </details>
}

export function MarketCommute({ batch, selection, observationRecheck, onFocusObservationRefresh }: {
  batch: string; selection: { job: ObservedJob; place: WorkplaceChoice }
  observationRecheck: number; onFocusObservationRefresh: () => void
}) {
  const { job, place } = selection
  const { latitude, longitude, precision } = place.workplace
  if (job.work_mode === 'remote') return <p>This posting is remote. A workplace commute is unavailable.</p>
  if (precision !== 'worksite') return <p>Commute needs a verified workplace. This location is approximate.</p>
  return <CommutePanel latitude={latitude} longitude={longitude} observationRecheck={observationRecheck}
    onFocusObservationRefresh={onFocusObservationRefresh}
    workplace={{ observation_sha256: batch, source_posting_id: job.source_posting_id, workplace_index: place.index }} />
}
