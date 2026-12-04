import { lazy, Suspense, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { formatDate } from '../presentation'
import { MarketObservedJob } from './MarketObservedJob'
import { MarketObservationTrends } from './MarketObservationTrends'
import { MarketTrackingPanel } from './MarketTrackingPanel'
import { getMarketObservationReceipt, importMarketObservation, MarketObservationImportNeedsRead, MarketObservationReadError, MarketObservationWorkspaceError,
  matchesObservationRegion, observedWorkplaceChoices, regions } from './observations'
import type { MarketObservation, ObservedJob, ObservedPeriod } from './observations'
import type { MarketObservationReturn, ObservationPeriodSelection, ObservationReturnFocus, ObservationView,
  ObservedPostingReference, TrackedPostingReturn } from './observationNavigation'
import type { TrackingConditions } from './marketTracking'
import type { MarketRelinkCandidate } from './marketCardRelinkApi'
import type { MarketCardOrigin } from './observationCardOrigin'
import type { MarketJobRead } from '../pages/marketJobs'
import { useJobPageCopy } from '../pages/jobPageCopy'
import { useMarketObservedCopy, type MarketObservedMessage } from './marketObservedCopy'
import './MarketEvidenceExplorer.css'

const ObservationMap = lazy(() => import('./MarketObservationMap').then(module => ({ default: module.MarketObservationMap })))
const MarketCommute = lazy(() => import('./MarketCommute').then(module => ({ default: module.MarketCommute })))
const preferenceKey = 'tracer.market.filters.v1'
const defaults = { region: '', role: '' }
const periodLabels = {
  current: 'currentPeriod', previous: 'priorPeriod', unknown: 'unknownPeriod', outside: 'outsidePeriods',
  after_observation: 'afterObservation', all: 'allDates',
} as const
const regionCodes = Object.keys(regions) as (keyof typeof regions)[]
const pageSize = 15
type FocusRequest = { target: 'map' | 'results' | 'summary' | 'tracking' } | ObservationReturnFocus
type ObservationErrorNotice = { message: MarketObservedMessage; field?: string }

function locationId(job: ObservedJob, index: number) {
  return JSON.stringify([job.source_posting_id, index])
}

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

function matchesObservationScope(job: ObservedJob, conditions: ObservationView['conditions'], industry: string) {
  return matchesObservationRegion(job, conditions.region) &&
    (!conditions.role || conditions.role === job.role) && (!industry || industry === job.industry)
}

function viewForPosting(job: ObservedJob, jobs: ObservedJob[], active: ObservationView): ObservationView {
  const conditions = {
    region: matchesObservationRegion(job, active.conditions.region) ? active.conditions.region : '',
    role: active.conditions.role === job.role ? active.conditions.role : '',
  }
  const industry = active.industry === job.industry ? active.industry : ''
  const period = active.period === 'all' || active.period === job.period ? active.period : job.period
  const index = jobs.filter(item => matchesObservationScope(item, conditions, industry) && (period === 'all' || item.period === period))
    .findIndex(item => item.source_posting_id === job.source_posting_id)
  return { conditions, industry, period, view: 'list', selectedId: null,
    limit: Math.max(active.limit, Math.ceil((index + 1) / pageSize) * pageSize) }
}

function applyRelink(batch: MarketObservation | null, link: MarketRelinkCandidate) {
  if (batch?.file_sha256 !== link.file_sha256) return batch
  return { ...batch, jobs: batch.jobs.map(job => job.source_posting_id === link.posting_id ? { ...job, card_key: link.card_key } : job) }
}

export function MarketEvidenceExplorer({ onOpenCard, onDismissCard, onDismissTrackingCard, onReviewSource, returnTo,
  briefFileSha256, cardOrigin, workspaceFile, workspaceReceipt, cardRead, missingCardKeys }: {
  onOpenCard: (key: string, trigger: HTMLButtonElement, returnTo?: MarketObservationReturn) => void
  onDismissCard: () => void
  onDismissTrackingCard: (disclosure: HTMLDetailsElement) => void
  onReviewSource: (source: ObservedPostingReference, returnTo: MarketObservationReturn) => void
  returnTo?: MarketObservationReturn
  briefFileSha256?: string | null
  cardOrigin?: MarketCardOrigin
  workspaceFile?: string
  workspaceReceipt: RefObject<string | undefined>
  cardRead: MarketJobRead | null
  missingCardKeys: ReadonlySet<string>
}) {
  const { copy } = useJobPageCopy()
  const { copy: observedCopy, language, regionLabel } = useMarketObservedCopy()
  const [observation, setObservation] = useState<MarketObservation | null>(returnTo?.observation ?? null)
  const [hasRead, setHasRead] = useState(Boolean(returnTo && !returnTo.recheckBeforeFocus))
  const [observationWorkspaceFile, setObservationWorkspaceFile] = useState(returnTo?.workspaceFile ?? (returnTo ? workspaceFile : undefined))
  const [hasVerifiedRead, setHasVerifiedRead] = useState(false)
  const [observationRecheck, setObservationRecheck] = useState(0)
  const [expanded, setExpanded] = useState(Boolean(returnTo || cardOrigin) || briefFileSha256 !== undefined)
  const [action, setAction] = useState<'read' | 'import' | null>(null)
  const [error, setError] = useState<ObservationErrorNotice | null>(null)
  const [workspaceUnavailable, setWorkspaceUnavailable] = useState(false)
  const [message, setMessage] = useState<MarketObservedMessage | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [unverifiedImport, setUnverifiedImport] = useState<{ file: File; fileSha256: string } | null>(null)
  const [conditions, setConditions] = useState(() => returnTo?.conditions ?? readConditions())
  const [period, setPeriod] = useState<ObservationPeriodSelection>(returnTo?.period ?? 'current')
  const [industry, setIndustry] = useState(returnTo?.industry ?? '')
  const [view, setView] = useState<'list' | 'map'>(returnTo?.view ?? 'list')
  const [selectedId, setSelectedId] = useState<string | null>(returnTo?.selectedId ?? null)
  const [limit, setLimit] = useState(returnTo?.limit ?? pageSize)
  const [trackedPosting, setTrackedPosting] = useState(returnTo?.trackedPosting ?? null)
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(() => returnTo?.recheckBeforeFocus ? null : returnTo?.focus ?? null)
  const awaitingReturn = useRef(returnTo?.recheckBeforeFocus ? returnTo : null)
  const awaitingCardOrigin = useRef(cardOrigin)
  const startedCardOrigin = useRef<MarketCardOrigin | undefined>(undefined)
  const fileInputId = useId()
  const fileInput = useRef<HTMLInputElement>(null)
  const refreshObservations = useRef<HTMLButtonElement>(null)
  const selectedFile = useRef<File | null>(null)
  const activeRequest = useRef<{ controller: AbortController; importing: boolean } | null>(null)
  const relinksDuringRead = useRef<MarketRelinkCandidate[]>([])
  const firstRead = useRef(false)
  const summary = useRef<HTMLElement>(null)
  const briefHeading = useRef<HTMLHeadingElement>(null)
  const awaitingBriefFocus = useRef(briefFileSha256 !== undefined)
  const retryingBriefFocus = useRef(false)
  const mapRegion = useRef<HTMLDivElement>(null)
  const resultsTitle = useRef<HTMLHeadingElement>(null)
  const selectedTitle = useRef<HTMLHeadingElement>(null)
  const trackingDisclosure = useRef<HTMLDetailsElement>(null)
  const trackingOpener = useRef<HTMLButtonElement>(null)
  const backToTracking = useRef<HTMLButtonElement>(null)
  const activeTrackedPosting = useRef(trackedPosting)
  const postingRows = useRef(new Map<string, HTMLLIElement>())
  const readOpenedObservation = useEffectEvent((origin: MarketCardOrigin | undefined) => {
    // Finish a user-submitted import before deciding which batch is current.
    if (activeRequest.current?.importing) return
    if (origin) {
      startedCardOrigin.current = origin
      awaitingCardOrigin.current = origin
      awaitingReturn.current = null
      activeRequest.current?.controller.abort()
      activeRequest.current = null
    }
    firstRead.current = true
    void handleObservation()
  })

  useLayoutEffect(() => () => activeRequest.current?.controller.abort(), [])
  useEffect(() => {
    const shouldRead = cardOrigin ? startedCardOrigin.current !== cardOrigin && action !== 'import'
      : expanded && !firstRead.current
    if (!shouldRead) return
    let mounted = true
    queueMicrotask(() => { if (mounted) readOpenedObservation(cardOrigin) })
    return () => { mounted = false }
  }, [cardOrigin, expanded, action])
  useLayoutEffect(() => {
    if (cardOrigin) setExpanded(true)
    if (briefFileSha256 !== undefined || returnTo?.recheckBeforeFocus || cardOrigin) summary.current?.focus()
  }, [briefFileSha256, returnTo?.recheckBeforeFocus, cardOrigin])
  useLayoutEffect(() => {
    if (!hasRead || !awaitingBriefFocus.current) return
    awaitingBriefFocus.current = false
    const active = document.activeElement
    if (expanded && (active === summary.current || (retryingBriefFocus.current && active === refreshObservations.current))) {
      briefHeading.current?.focus()
    }
  }, [expanded, hasRead])
  useLayoutEffect(() => {
    if (focusRequest?.target === 'map') {
      mapRegion.current?.focus({ preventScroll: true })
      mapRegion.current?.scrollIntoView({ block: 'start' })
    }
    else if (focusRequest?.target === 'results') resultsTitle.current?.focus()
    else if (focusRequest?.target === 'selection') (selectedTitle.current ?? mapRegion.current)?.focus()
    else if (focusRequest?.target === 'summary') summary.current?.focus()
    else if (focusRequest?.target === 'posting') (postingRows.current.get(focusRequest.id) ?? resultsTitle.current)?.focus()
    else if (focusRequest?.target === 'tracking') {
      const opener = trackingOpener.current
      const panel = trackingDisclosure.current
      const target = opener?.isConnected && panel?.open && !opener.closest('details:not([open])')
        ? opener : panel?.querySelector<HTMLElement>(':scope > summary') ?? summary.current
      target?.focus()
      trackingOpener.current = null
    }
  }, [focusRequest])

  function applyView(next: ObservationView) {
    setConditions(next.conditions)
    setPeriod(next.period)
    setIndustry(next.industry)
    setView(next.view)
    setSelectedId(next.selectedId)
    setLimit(next.limit)
  }

  function restoreTrackedView(previous: ObservationView) {
    activeTrackedPosting.current = null
    applyView(previous)
    setTrackedPosting(null)
  }

  async function handleObservation(nextFile?: File, manualRefresh = false) {
    if (activeRequest.current) return
    const retryingCardOrigin = manualRefresh && error !== null && !file && awaitingCardOrigin.current !== undefined
    retryingBriefFocus.current = manualRefresh && error !== null && awaitingBriefFocus.current
    const request = new AbortController()
    const pending = { controller: request, importing: nextFile !== undefined }
    activeRequest.current = pending
    relinksDuringRead.current = []
    setAction(nextFile ? 'import' : 'read')
    setError(null)
    setMessage(null)
    try {
      const expectedFile = workspaceReceipt.current
      let loaded: MarketObservation | null
      if (nextFile) {
        if (expectedFile !== observationWorkspaceFile) throw new MarketObservationWorkspaceError()
        loaded = await importMarketObservation(nextFile, request.signal, expectedFile
          ? { workspaceFile: expectedFile, expectedFileSha256: observation?.file_sha256 ?? null } : undefined)
      } else {
        const receipt = await getMarketObservationReceipt(request.signal, expectedFile)
        if (request.signal.aborted) return
        if (workspaceReceipt.current && workspaceReceipt.current !== receipt.workspaceFile) {
          throw new MarketObservationWorkspaceError()
        }
        workspaceReceipt.current = receipt.workspaceFile
        setObservationWorkspaceFile(receipt.workspaceFile)
        setHasVerifiedRead(true)
        loaded = receipt.observation
      }
      if (request.signal.aborted) return
      setWorkspaceUnavailable(false)
      const batch = relinksDuringRead.current.reduce(applyRelink, loaded)
      const returning = nextFile ? null : awaitingReturn.current
      awaitingReturn.current = null
      const originChanged = returning !== null && returning.observation.file_sha256 !== batch?.file_sha256
      const origin = nextFile ? undefined : awaitingCardOrigin.current
      awaitingCardOrigin.current = undefined
      const matchingJob = origin && batch?.file_sha256 === origin.fileSha256
        ? batch.jobs.find(job => job.source_posting_id === origin.postingId && job.card_key === origin.cardKey)
        : undefined
      const retryingReturn = expectedFile && manualRefresh && error !== null && document.activeElement === refreshObservations.current
      if (returning && !originChanged && (document.activeElement === summary.current || retryingReturn)
         && summary.current?.closest('details')?.open) {
        setFocusRequest(returning.focus)
      }
      if (observation?.file_sha256 !== batch?.file_sha256) {
        const activeElement = document.activeElement
        // A tracked visit can start or end while the batch read is in flight.
        const visited = activeTrackedPosting.current
        if (visited && visited.fileSha256 !== batch?.file_sha256) {
          trackingOpener.current = null
          restoreTrackedView(visited.previous)
        }
        if (backToTracking.current && activeElement === backToTracking.current) {
          setFocusRequest({ target: 'tracking' })
        } else if (mapRegion.current?.contains(activeElement)) {
          setFocusRequest({ target: batch ? (visited?.previous.view === 'list' ? 'results' : 'map') : 'summary' })
        } else if ([...postingRows.current.values()].some(row => row.contains(activeElement))) {
          setFocusRequest({ target: batch ? 'results' : 'summary' })
        }
        setSelectedId(null)
      } else if (batch && manualRefresh) {
        setObservationRecheck(current => current + 1)
      }
      setObservation(batch)
      setHasRead(true)
      if (matchingJob && batch && summary.current?.closest('details')?.open) {
        applyView(viewForPosting(matchingJob, batch.jobs, { conditions, period, industry, view, selectedId, limit }))
        if (document.activeElement === summary.current ||
          retryingCardOrigin && document.activeElement === refreshObservations.current) {
          setFocusRequest({ target: 'posting', id: matchingJob.source_posting_id })
        }
      }
      const confirmedImport = !nextFile && unverifiedImport !== null && selectedFile.current === unverifiedImport.file &&
        unverifiedImport.fileSha256 === batch?.file_sha256
      if (!nextFile) setUnverifiedImport(null)
      if ((nextFile && selectedFile.current === nextFile) || confirmedImport) {
        selectedFile.current = null
        setFile(null)
        if (fileInput.current) fileInput.current.value = ''
      }
      if (origin && !matchingJob) setMessage('linkedObservationMissing')
      else if (originChanged) setMessage('observationChanged')
      else if (confirmedImport) setMessage('importConfirmed')
      else if (batch) setMessage(nextFile ? 'imported' : 'loaded')
    } catch (reason) {
      if (!request.signal.aborted) {
        if (reason instanceof MarketObservationWorkspaceError) {
          setWorkspaceUnavailable(true)
          onDismissCard()
          setError({ message: 'originalObservationFile' })
        } else if (nextFile && reason instanceof MarketObservationImportNeedsRead) {
          setUnverifiedImport({ file: nextFile, fileSha256: reason.fileSha256 })
          setError({ message: reason.problem })
        } else {
          if (awaitingReturn.current) setHasRead(true)
          setError(reason instanceof MarketObservationReadError ? { message: reason.problem, field: reason.field }
            : { message: nextFile ? 'importFailed' : 'readFailed' })
        }
      }
    } finally {
      if (activeRequest.current === pending) {
        activeRequest.current = null
        if (!request.signal.aborted) setAction(null)
      }
    }
  }

  function refreshFromRelink() {
    refreshObservations.current?.focus()
    void handleObservation(undefined, true)
  }

  function handleRelink(candidate: MarketRelinkCandidate) {
    if (activeRequest.current) relinksDuringRead.current.push(candidate)
    setObservation(current => applyRelink(current, candidate))
  }

  function handleSaveConditions() {
    try {
      localStorage.setItem(preferenceKey, JSON.stringify(conditions))
      setMessage('filtersSaved')
    } catch {
      setMessage('filtersSessionOnly')
    }
  }

  function handleShowMap() {
    setView('map')
    setFocusRequest({ target: 'map' })
  }

  function handleShowWorkplace(job: ObservedJob, index: number) {
    setSelectedId(locationId(job, index))
    handleShowMap()
  }

  function handleShowList() {
    setView('list')
    if (view !== 'map' || !selected) return
    const id = selected.job.source_posting_id
    const index = visibleJobs.findIndex(job => job.source_posting_id === id)
    if (index >= limit) setLimit(Math.ceil((index + 1) / pageSize) * pageSize)
    setFocusRequest({ target: 'posting', id })
  }

  function snapshotFor(focus: ObservationReturnFocus): MarketObservationReturn | undefined {
    if (observation) return { observation, conditions, period, industry, view, selectedId, focus, limit, missingCardKeys,
      workspaceFile: observationWorkspaceFile,
      observedPostingId: focus.target === 'posting' ? focus.id : selected?.job.source_posting_id,
      ...(trackedPosting ? { trackedPosting } : {}) }
  }

  function handleReviewSource(job: ObservedJob, focus: ObservationReturnFocus) {
    const snapshot = snapshotFor(focus)
    if (!snapshot) return
    onReviewSource({
      fileSha256: snapshot.observation.file_sha256, workspaceFile: snapshot.workspaceFile,
      postingId: job.source_posting_id, sourceUrl: job.source_url,
      evidenceUrl: job.source_record_url ?? snapshot.observation.source.url, title: job.title, employer: job.employer,
      publishedOn: job.published_on, workMode: job.work_mode, postedWorkplaceAddress: job.posted_workplace_address ?? null,
    }, snapshot)
  }

  function handleShowTrackedPosting(fileSha256: string, postingId: string, opener: HTMLButtonElement) {
    if (!observation || observation.file_sha256 !== fileSha256) return
    const job = observation.jobs.find(item => item.source_posting_id === postingId)
    if (!job) return
    const active: ObservationView = { conditions, period, industry, view, selectedId, limit }
    const previous = trackedPosting?.previous ?? active
    const target: TrackedPostingReturn = { fileSha256, previous }
    onDismissCard()
    trackingOpener.current = opener
    activeTrackedPosting.current = target
    setTrackedPosting(target)
    applyView(viewForPosting(job, observation.jobs, active))
    setFocusRequest({ target: 'posting', id: postingId })
  }

  function handleBackToTracking() {
    if (!trackedPosting) return
    onDismissCard()
    restoreTrackedView(trackedPosting.previous)
    setFocusRequest({ target: 'tracking' })
  }

  function handleDrilldown(nextPeriod: ObservedPeriod, nextIndustry = industry) {
    setPeriod(nextPeriod)
    setIndustry(nextIndustry)
    setLimit(pageSize)
    setView('list')
    setFocusRequest({ target: 'results' })
  }

  const jobs = observation?.jobs ?? []
  const scopedJobs = jobs.filter(job => matchesObservationScope(job, conditions, industry))
  const visibleJobs = scopedJobs.filter(job => period === 'all' || job.period === period)
  const visiblePlaces = observedWorkplaceChoices(visibleJobs, conditions.region)
  const mapped = visiblePlaces.flatMap(({ job, places }) => places.map(place => ({
    id: locationId(job, place.index), job, place, title: job.title, employer: job.employer, locationLabel: place.workplace.label,
    locationDistinction: place.distinction, hasAlternatives: (job.workplaces?.length ?? 0) > 1,
    employerAddress: (job.workplaces?.length ?? 1) === 1 ? job.posted_workplace_address : undefined,
    latitude: place.workplace.latitude, longitude: place.workplace.longitude, precision: place.workplace.precision,
  })))
  const selected = mapped.find(point => point.id === selectedId)
  const workspaceFileForObservation = observationWorkspaceFile ?? workspaceFile
  const observationReady = hasRead && (!workspaceFile || observationWorkspaceFile === workspaceFile)
  const showBatch = observationReady && !workspaceUnavailable
  const canWriteObservation = showBatch && hasVerifiedRead
  const mappedJobs = visiblePlaces.filter(({ places }) => places.length > 0).length
  const initialReadPending = !hasRead && !error
  const canImport = file !== null && action === null && canWriteObservation && unverifiedImport === null
  const briefChanged = hasRead && !action && !error && briefFileSha256 != null
    && briefFileSha256 !== (observation?.file_sha256 ?? null)
  const trackingConditions = trackedPosting?.previous.conditions ?? conditions
  const trackingRegion = trackingConditions.region === 'unknown' || Object.hasOwn(regions, trackingConditions.region)
    ? trackingConditions.region as TrackingConditions['region'] : null

  return <details className="market-evidence" open={expanded} onToggle={event => {
    if (event.target !== event.currentTarget) return
    const open = event.currentTarget.open
    setExpanded(open)
    if (!open || event.oldState === 'open') onDismissCard()
  }}>
    <summary ref={summary} onClick={event => {
      if (event.currentTarget.closest('details')?.open) onDismissCard()
    }}>{copy('observedJobs')}</summary>
    <div className="market-evidence__content">
      <form className="market-evidence__import" onSubmit={event => {
        event.preventDefault()
        if (file && canImport) void handleObservation(file)
      }}>
        <div className="market-evidence__file-field">
          <label htmlFor={fileInputId}>{observedCopy('observationFile')}</label>
          <span className="market-evidence__file">
            <input id={fileInputId} ref={fileInput} type="file" accept="application/json,.json" onChange={event => {
              selectedFile.current = event.target.files?.[0] ?? null
              setFile(selectedFile.current)
            }} />
            <span aria-hidden="true">{observedCopy('chooseFile')}</span>
            <span aria-hidden="true">{file?.name ?? observedCopy('noFileChosen')}</span>
          </span>
        </div>
        <button type="submit" aria-disabled={!canImport}>{observedCopy('importObservations')}</button>
        <button ref={refreshObservations} type="button" aria-disabled={action !== null}
          onClick={() => void handleObservation(undefined, true)}>{observedCopy(error && !file ? 'retryObservation' : 'refreshObservations')}</button>
        <a href="/market-observation-template.json" download>{observedCopy('downloadTemplate')}</a>
      </form>
      {(action || initialReadPending) && <p role="status">{observedCopy(action === 'import' ? 'checkingFile' : 'readingObservations')}</p>}
      {message && <p role="status">{observedCopy(message)}</p>}
      {error && <p role="alert" className="market-evidence__error">{observedCopy(error.message, error.field ?? '')}
        {observation && showBatch && <> {observedCopy('keepLoaded')}</>}</p>}
      {hasRead && !observationReady && !error && !action && <p role="status">{observedCopy('refreshForCurrent')}</p>}
      {hasRead && !observation && !error && !action && <p role={briefChanged ? 'status' : undefined}>
        {briefChanged && <>{observedCopy('briefUnavailable')}{' '}</>}
        {observedCopy('emptyObservations')}
      </p>}
      {observation && showBatch && <>
        <p className="market-evidence__source">{observation.cohort.label} · {observedCopy('germany')} · {observedCopy('observedDate')}{' '}
          <time dateTime={observation.observed_on}>{formatDate(observation.observed_on, language)}</time> ·{' '}
          {observedCopy(observation.source.reuse_basis === 'licensed' ? 'licensedSource' : 'personalSource')}</p>
        <div className="market-evidence__filters" role="group" aria-label={observedCopy('filters')}>
          <label>{observedCopy('region')}<select value={conditions.region} onChange={event => {
            setConditions(current => ({ ...current, region: event.target.value })); setLimit(pageSize)
          }}><option value="">{observedCopy('allRegions')}</option>{regionCodes.map(key => <option key={key} value={key}>{regionLabel(key)}</option>)}
            <option value="unknown">{observedCopy('unknownRegion')}</option>
          </select></label>
          <label>{observedCopy('role')}<select value={conditions.role} onChange={event => {
            setConditions(current => ({ ...current, role: event.target.value })); setLimit(pageSize)
          }}><option value="">{observedCopy('allRoles')}</option>{roleChoices(jobs, conditions.role).map(role => <option key={role}>{role}</option>)}</select></label>
          {!trackedPosting && <button type="button" onClick={handleSaveConditions}>{observedCopy('saveFilters')}</button>}
          {industry && <button type="button" onClick={() => { setIndustry(''); setLimit(pageSize) }}>{observedCopy('clearIndustry', industry)}</button>}
        </div>
      </>}
      {!(initialReadPending && returnTo?.recheckBeforeFocus) && <MarketTrackingPanel observation={observation}
        workspaceFile={workspaceFileForObservation} observationReady={canWriteObservation} suspended={workspaceUnavailable}
        conditions={{ region: trackingRegion, role: trackingConditions.role || null }}
        onOpenCard={onOpenCard} onDismissCard={onDismissTrackingCard} cardRead={cardRead} missingCardKeys={missingCardKeys}
        disclosure={trackingDisclosure} initiallyOpen={Boolean(returnTo?.trackedPosting)} onShowCurrent={handleShowTrackedPosting} />}
      {cardRead?.status === 'failed' && <p role="alert" className="market-evidence__error">{cardRead.message}</p>}
      {observation && showBatch && <>
        <MarketObservationTrends observation={observation} jobs={scopedJobs} briefHeading={briefHeading} briefChanged={briefChanged} onPeriod={handleDrilldown}
          onIndustry={next => handleDrilldown('current', next)} />
        <h3 ref={resultsTitle} tabIndex={-1}>{observedCopy('postings')}</h3>
        {trackedPosting && <div className="market-evidence__actions">
          <button ref={backToTracking} type="button" onClick={handleBackToTracking}>{observedCopy('backTracked')}</button>
        </div>}
        <div className="market-evidence__view">
          <label>{observedCopy('period')}<select value={period} onChange={event => {
            const value = event.target.value
            if (Object.hasOwn(periodLabels, value)) setPeriod(value as ObservationPeriodSelection)
            setLimit(pageSize)
          }}>{Object.entries(periodLabels).map(([key, label]) => <option key={key} value={key}>{observedCopy(label)}</option>)}</select></label>
          <div className="market-evidence__actions" role="group" aria-label={observedCopy('resultsView')}>
            <button type="button" aria-pressed={view === 'list'} onClick={handleShowList}>{observedCopy('listView')}</button>
            <button type="button" aria-pressed={view === 'map'} onClick={handleShowMap}>{observedCopy('mapView')}</button>
          </div>
        </div>
        <p role="status">{observedCopy(visibleJobs.length === 1 ? 'postingCountOne' : 'postingCountMany', visibleJobs.length, mappedJobs)}</p>
        <div className="market-evidence__results" data-view={view}>
          <div>
            {visibleJobs.length > 0 ? <ul className="market-evidence__jobs" aria-label={observedCopy('results')}>
              {visiblePlaces.slice(0, limit).map(({ job, places }) => <li key={`${observation.file_sha256}:${job.source_posting_id}`} tabIndex={-1}
                ref={row => {
                  if (!row) return
                  const id = job.source_posting_id
                  postingRows.current.set(id, row)
                  return () => { postingRows.current.delete(id) }
                }}><MarketObservedJob job={job} places={places}
                opening={cardRead?.status === 'loading' && cardRead.cardKey === job.card_key}
                linkedCardUnavailable={job.card_key !== null && missingCardKeys.has(job.card_key)}
                onShowMap={index => handleShowWorkplace(job, index)}
                onOpenCard={(key, trigger) => onOpenCard(key, trigger, snapshotFor({ target: 'posting', id: job.source_posting_id }))}
                relinkReference={{ fileSha256: observation.file_sha256, postingId: job.source_posting_id, observedOn: observation.observed_on }}
                onRelink={handleRelink} onRefreshObservations={refreshFromRelink}
                onReviewSource={() => handleReviewSource(job, { target: 'posting', id: job.source_posting_id })} /></li>)}
            </ul> : <p>{observedCopy('noResults')}</p>}
            {visibleJobs.length > limit && <button type="button" onClick={() => setLimit(value => value + pageSize)}>{observedCopy('moreResults')}</button>}
          </div>
          {view === 'map' && <div ref={mapRegion} tabIndex={-1} className="market-evidence__map" role="region" aria-label={observedCopy('mapResults')}>
            <Suspense fallback={<p role="status">{observedCopy('loadingMap')}</p>}><ObservationMap key={observation.file_sha256}
              points={mapped} selectedId={selected?.id ?? null}
              onSelect={id => { setSelectedId(id); setFocusRequest({ target: 'selection' }) }} /></Suspense>
            {selected && <div className="market-evidence__map-selection">
              <h3 tabIndex={-1} ref={selectedTitle}>{observedCopy('selectedWorkplace')}</h3>
              <MarketObservedJob job={selected.job} places={[selected.place]} opening={cardRead?.status === 'loading' && cardRead.cardKey === selected.job.card_key}
                linkedCardUnavailable={selected.job.card_key !== null && missingCardKeys.has(selected.job.card_key)}
                relinkReference={{ fileSha256: observation.file_sha256, postingId: selected.job.source_posting_id, observedOn: observation.observed_on }}
                onRelink={handleRelink} onRefreshObservations={refreshFromRelink}
                onOpenCard={(key, trigger) => onOpenCard(key, trigger, snapshotFor({ target: 'selection' }))}
                onReviewSource={() => handleReviewSource(selected.job, { target: 'selection' })} onShowInList={handleShowList} />
              {expanded && <Suspense fallback={null}><MarketCommute key={observation.file_sha256 + selected.id}
                batch={observation.file_sha256} selection={selected} observationRecheck={observationRecheck}
                onFocusObservationRefresh={() => refreshObservations.current?.focus()} /></Suspense>}
            </div>}
          </div>}
        </div>
      </>}
    </div>
  </details>
}
