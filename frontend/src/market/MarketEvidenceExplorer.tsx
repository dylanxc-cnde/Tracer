import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react'
import { MarketObservedJob } from './MarketObservedJob'
import { MarketObservationTrends } from './MarketObservationTrends'
import { formatDay, getMarketObservation, importMarketObservation, mappedWorkplace, regions } from './observations'
import type { MarketObservation, ObservedJob, ObservedPeriod } from './observations'
import type { MarketJobRead } from '../pages/marketJobs'
import './MarketEvidenceExplorer.css'

const ObservationMap = lazy(() => import('./MarketObservationMap').then(module => ({ default: module.MarketObservationMap })))
const preferenceKey = 'tracer.market.filters.v1'
const defaults = { region: '', role: '' }
const periodLabels = {
  current: 'Current period', previous: 'Previous period', unknown: 'Publication date unknown', outside: 'Outside these periods',
  after_observation: 'After observation date', all: 'All dates',
} as const
type Period = keyof typeof periodLabels

function readConditions() {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null')
    if (value && typeof value === 'object' && 'region' in value && 'role' in value &&
      typeof value.region === 'string' && (value.region === '' || value.region === 'unknown' || Object.hasOwn(regions, value.region)) &&
      typeof value.role === 'string') return { region: value.region, role: value.role }
  } catch {
    // The current session works when storage is unavailable.
  }
  return defaults
}

function roleChoices(jobs: ObservedJob[], active: string) {
  const choices = new Set(jobs.map(job => job.role))
  if (active) choices.add(active)
  return [...choices].sort((a, b) => a.localeCompare(b, 'de'))
}

export function MarketEvidenceExplorer({ onOpenCard, onReviewSource, cardRead, missingCardKeys }: {
  onOpenCard: (key: string, trigger: HTMLButtonElement) => void
  onReviewSource: (url: string) => void
  cardRead: MarketJobRead | null
  missingCardKeys: ReadonlySet<string>
}) {
  const [observation, setObservation] = useState<MarketObservation | null>(null)
  const [hasRead, setHasRead] = useState(false)
  const [action, setAction] = useState<'read' | 'import' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [conditions, setConditions] = useState(readConditions)
  const [period, setPeriod] = useState<Period>('current')
  const [industry, setIndustry] = useState('')
  const [view, setView] = useState<'list' | 'map'>('list')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [limit, setLimit] = useState(15)
  const [focusRequest, setFocusRequest] = useState<{ target: 'map' | 'results' | 'selection' } | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const selectedFile = useRef<File | null>(null)
  const activeRequest = useRef<AbortController | null>(null)
  const firstRead = useRef(false)
  const mapRegion = useRef<HTMLDivElement>(null)
  const resultsTitle = useRef<HTMLHeadingElement>(null)
  const selectedTitle = useRef<HTMLHeadingElement>(null)

  useLayoutEffect(() => () => activeRequest.current?.abort(), [])
  useLayoutEffect(() => {
    if (focusRequest?.target === 'map') mapRegion.current?.focus()
    else if (focusRequest?.target === 'results') resultsTitle.current?.focus()
    else if (focusRequest?.target === 'selection') selectedTitle.current?.focus()
  }, [focusRequest])

  async function handleObservation(nextFile?: File) {
    if (activeRequest.current) return
    const request = new AbortController()
    activeRequest.current = request
    setAction(nextFile ? 'import' : 'read')
    setError(null)
    setMessage('')
    try {
      const batch = nextFile ? await importMarketObservation(nextFile, request.signal) : await getMarketObservation(request.signal)
      if (request.signal.aborted) return
      if (observation?.file_sha256 !== batch?.file_sha256) setSelectedId(null)
      setObservation(batch)
      setHasRead(true)
      if (nextFile && selectedFile.current === nextFile) {
        selectedFile.current = null
        setFile(null)
        if (fileInput.current) fileInput.current.value = ''
      }
      if (batch) setMessage(nextFile ? 'Observation imported.' : 'Saved observation loaded.')
    } catch (reason) {
      if (!request.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not read the observation batch. Try again.')
    } finally {
      if (activeRequest.current === request) {
        activeRequest.current = null
        if (!request.signal.aborted) setAction(null)
      }
    }
  }

  function handleSaveConditions() {
    try {
      localStorage.setItem(preferenceKey, JSON.stringify(conditions))
      setMessage('Observation conditions saved on this device.')
    } catch {
      setMessage('Conditions could not be saved on this device. You can keep using them in this session.')
    }
  }

  function handleShowMap(id: string) {
    setSelectedId(id)
    setView('map')
    setFocusRequest({ target: 'map' })
  }

  function handleDrilldown(nextPeriod: ObservedPeriod, nextIndustry = industry) {
    setPeriod(nextPeriod)
    setIndustry(nextIndustry)
    setLimit(15)
    setView('list')
    setFocusRequest({ target: 'results' })
  }

  const jobs = observation?.jobs ?? []
  const scopedJobs = jobs.filter(job => (!conditions.region || (job.region ?? 'unknown') === conditions.region) &&
    (!conditions.role || conditions.role === job.role) && (!industry || industry === job.industry))
  const visibleJobs = scopedJobs.filter(job => period === 'all' || job.period === period)
  const mapped = visibleJobs.flatMap(job => {
    const place = mappedWorkplace(job)
    return place ? [{ id: job.source_posting_id, title: job.title, latitude: place.latitude,
      longitude: place.longitude, precision: place.precision }] : []
  })
  const selected = visibleJobs.find(job => job.source_posting_id === selectedId && mappedWorkplace(job))
  const initialReadPending = !hasRead && !error

  return <details className="market-evidence" onToggle={event => {
    if (event.target !== event.currentTarget || !event.currentTarget.open || firstRead.current) return
    firstRead.current = true
    void handleObservation()
  }}>
    <summary>Explore observed jobs</summary>
    <div className="market-evidence__content">
      <form className="market-evidence__import" onSubmit={event => {
        event.preventDefault()
        if (file && !initialReadPending) void handleObservation(file)
      }}>
        <label>Observation file<input ref={fileInput} type="file" accept="application/json,.json" onChange={event => {
          selectedFile.current = event.target.files?.[0] ?? null
          setFile(selectedFile.current)
        }} /></label>
        <button type="submit" aria-disabled={!file || action !== null || initialReadPending}>Import observations</button>
        <button type="button" aria-disabled={action !== null} onClick={() => void handleObservation()}>{error && !file ? 'Retry observation read' : 'Refresh observations'}</button>
        <a href="/market-observation-template.json" download>Download JSON template</a>
      </form>
      {(action || initialReadPending) && <p role="status">{action === 'import' ? 'Checking observation file…' : 'Reading saved observations…'}</p>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert" className="market-evidence__error">{error}{observation ? ' The last loaded batch is still available.' : ''}</p>}
      {hasRead && !observation && !error && !action && <p>Import a dated batch of job observations with its source and reuse terms.</p>}
      {observation && <>
        <p className="market-evidence__source">{observation.cohort.label} · Germany · Observed {formatDay(observation.observed_on)} ·
          {' '}{observation.source.reuse_basis === 'licensed' ? 'Licensed source declared' : 'User-provided observations'}</p>
        <div className="market-evidence__filters" role="group" aria-label="Observation filters">
          <label>Region<select value={conditions.region} onChange={event => {
            setConditions(current => ({ ...current, region: event.target.value })); setLimit(15)
          }}><option value="">All regions</option>{Object.entries(regions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            <option value="unknown">Unknown region</option>
          </select></label>
          <label>Role<select value={conditions.role} onChange={event => {
            setConditions(current => ({ ...current, role: event.target.value })); setLimit(15)
          }}><option value="">All roles</option>{roleChoices(jobs, conditions.role).map(role => <option key={role}>{role}</option>)}</select></label>
          <button type="button" onClick={handleSaveConditions}>Save observation conditions</button>
          {industry && <button type="button" onClick={() => { setIndustry(''); setLimit(15) }}>Clear industry filter {industry}</button>}
        </div>
        <MarketObservationTrends observation={observation} jobs={scopedJobs} onPeriod={handleDrilldown}
          onIndustry={next => handleDrilldown('current', next)} />
        <h3 ref={resultsTitle} tabIndex={-1}>Observed postings</h3>
        <div className="market-evidence__view">
          <label>Publication period<select value={period} onChange={event => {
            const value = event.target.value
            if (Object.hasOwn(periodLabels, value)) setPeriod(value as Period)
            setLimit(15)
          }}>{Object.entries(periodLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          <div className="market-evidence__actions" role="group" aria-label="Results view">
            <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}>List</button>
            <button type="button" aria-pressed={view === 'map'} onClick={() => setView('map')}>Map</button>
          </div>
        </div>
        <p role="status">{visibleJobs.length} {visibleJobs.length === 1 ? 'posting' : 'postings'} · {mapped.length} with a mappable workplace</p>
        {cardRead?.status === 'failed' && <p role="alert" className="market-evidence__error">{cardRead.message}</p>}
        <div className="market-evidence__results" data-view={view}>
          <div>
            {visibleJobs.length > 0 ? <ul className="market-evidence__jobs" aria-label="Observed job results">
              {visibleJobs.slice(0, limit).map(job => <li key={`${observation.file_sha256}:${job.source_posting_id}`}><MarketObservedJob job={job}
                opening={cardRead?.status === 'loading' && cardRead.cardKey === job.card_key}
                linkedCardUnavailable={job.card_key !== null && missingCardKeys.has(job.card_key)}
                onShowMap={() => handleShowMap(job.source_posting_id)} onOpenCard={onOpenCard} onReviewSource={onReviewSource} /></li>)}
            </ul> : <p>No observed postings match these filters.</p>}
            {visibleJobs.length > limit && <button type="button" onClick={() => setLimit(value => value + 15)}>Show more postings</button>}
          </div>
          {view === 'map' && <div ref={mapRegion} tabIndex={-1} className="market-evidence__map" role="region" aria-label="Map results">
            <Suspense fallback={<p role="status">Loading workplace map…</p>}><ObservationMap points={mapped} selectedId={selected?.source_posting_id ?? null}
              onSelect={id => { setSelectedId(id); setFocusRequest({ target: 'selection' }) }} /></Suspense>
            {selected && <div className="market-evidence__map-selection">
              <h3 tabIndex={-1} ref={selectedTitle}>Selected workplace</h3>
              <MarketObservedJob job={selected} opening={cardRead?.status === 'loading' && cardRead.cardKey === selected.card_key}
                linkedCardUnavailable={selected.card_key !== null && missingCardKeys.has(selected.card_key)}
                onOpenCard={onOpenCard} onReviewSource={onReviewSource} />
            </div>}
            <p>Commute estimates require your starting point, a verified workplace and an authorized route source. No route source is connected.</p>
          </div>}
        </div>
      </>}
    </div>
  </details>
}
