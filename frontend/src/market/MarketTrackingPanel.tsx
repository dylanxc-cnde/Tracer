import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { ChangeRow } from './MarketTrackedChangeRow'
import { MarketTrackingReview } from './MarketTrackingReview'
import { useTrackingCopy, type TrackingMessage } from './marketTrackingCopy'
import type { MarketObservation } from './observations'
import { getMarketTracking, MarketTrackingError,
  sameReviewTrackingSettings, sameTrackingConditions, sameTrackingScope, saveMarketTracking } from './marketTracking'
import type {
  MarketTracking, SaveMarketTracking, TrackingChoice, TrackingConditions, TrackingScope,
} from './marketTracking'
import type { MarketJobRead } from '../pages/marketJobs'
import './MarketTrackingPanel.css'

type Draft = { intent: 'start' | 'conditions' | 'state'; choice: TrackingChoice; scope: TrackingScope; baseline?: string }
type Recovery = { draft: Draft; checked: boolean; previouslyChecked?: boolean }
type Feedback = { error: boolean; text: TrackingMessage }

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

export function MarketTrackingPanel({ observation, conditions, onOpenCard, onDismissCard, cardRead, missingCardKeys,
  disclosure, initiallyOpen, onShowCurrent, workspaceFile, observationReady, suspended }: {
  observation: MarketObservation | null
  conditions: TrackingConditions
  onOpenCard: (key: string, trigger: HTMLButtonElement) => void
  onDismissCard: (disclosure: HTMLDetailsElement) => void
  cardRead: MarketJobRead | null
  missingCardKeys: ReadonlySet<string>
  disclosure: RefObject<HTMLDetailsElement | null>
  initiallyOpen: boolean
  workspaceFile?: string
  observationReady: boolean
  suspended: boolean
  onShowCurrent: (fileSha256: string, postingId: string, trigger: HTMLButtonElement) => void
}) {
  const { copy, day, conditions: conditionName, distinguish, observedCopy } = useTrackingCopy()
  const [open, setOpen] = useState(initiallyOpen)
  const [tracking, setTracking] = useState<MarketTracking | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [readError, setReadError] = useState<TrackingMessage | null>(null)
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
  const readFailed = readError !== null

  useEffect(() => () => { readRequest.current?.abort(); writeRequest.current?.abort() }, [])
  useEffect(() => {
    const previous = recoveryFocus.current
    if (previous && !recovery) {
      recoveryFocus.current = null
      if (document.activeElement === previous || document.activeElement === document.body) summary.current?.focus()
    }
  }, [recovery])

  async function read(forRecovery = false, trigger?: HTMLButtonElement) {
    if (suspended || !observationReady) return
    if (writeRequest.current) { reloadAfterWrite.current = true; return }
    readRequest.current?.abort()
    const request = new AbortController()
    readRequest.current = request
    const previous = recovery
    setRecovery(current => current?.checked ? { ...current, checked: false } : current)
    setLoading(true)
    setReadError(null)
    if (forRecovery) setFeedback(null)
    try {
      const result = await getMarketTracking(request.signal, workspaceFile)
      if (request.signal.aborted || readRequest.current !== request) return
      setTracking(result)
      setLimit(15)
      if (!forRecovery || !previous) return
      if (matchesChoice(result, previous.draft)) {
        if (trigger && document.activeElement === trigger) recoveryFocus.current = trigger
        setRecovery(null)
        setFeedback({ error: false, text: 'retainedMatches' })
      } else {
        setRecovery({ draft: previous.draft, checked: true, previouslyChecked: true })
        setFeedback({ error: false, text: 'retainedRead' })
      }
    } catch (error) {
      if (!request.signal.aborted && readRequest.current === request) {
        setReadError(error instanceof MarketTrackingError ? error.problem : 'readFailed')
      }
    } finally {
      if (readRequest.current === request) {
        readRequest.current = null
        if (!request.signal.aborted) setLoading(false)
      }
    }
  }

  const onLatestObservation = useEffectEvent(() => { void read() })
  useEffect(() => { if (open && !suspended && observationReady) onLatestObservation() }, [open, observation, observationReady, suspended, workspaceFile])

  async function save(draft: Draft, trigger: HTMLButtonElement, fromRecovery = false) {
    if (suspended || !observationReady || readRequest.current || writeRequest.current || !tracking || readFailed) return
    if (settings ? !sameTrackingScope(settings, draft.scope) : !candidate || candidate.file_sha256 !== draft.baseline) return
    const body: SaveMarketTracking = { ...desiredChoice(draft, settings ?? null), expected_revision: settings?.revision ?? 0,
      ...(!settings && draft.baseline ? { baseline_file_sha256: draft.baseline } : {}) }
    const request = new AbortController()
    writeRequest.current = request
    setSaving(true)
    setFeedback(null)
    try {
      const result = await saveMarketTracking(body, request.signal, workspaceFile)
      if (request.signal.aborted || writeRequest.current !== request) return
      if (!result.settings || !sameTrackingScope(result.settings, draft.scope)) {
        throw new MarketTrackingError('trackingScope')
      }
      if (fromRecovery && document.activeElement === trigger) recoveryFocus.current = trigger
      setTracking(result)
      setLimit(15)
      setRecovery(null)
      setFeedback({ error: false, text: draft.intent === 'state' ? (body.state === 'paused' ? 'trackingPaused' : 'trackingResumed') : 'conditionsSaved' })
    } catch (caught) {
      if (request.signal.aborted || writeRequest.current !== request) return
      const message = caught instanceof MarketTrackingError ? caught.problem : 'trackingUnconfirmed'
      setRecovery({ draft: { ...draft, choice: { state: body.state, conditions: body.conditions } }, checked: false, previouslyChecked: fromRecovery })
      setFeedback({ error: true, text: message })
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
  const canChange = observationReady && !busy && !readFailed && tracking !== null
  const comparison = tracking?.comparison
  const distinctions = comparison && distinguish(comparison.changes.map(change => ({
    change, key: change.job.source_posting_id, observedOn: comparison.current.observed_on,
  })))
  const currentPostingIds = observation && comparison?.current.file_sha256 === observation.file_sha256
    ? new Set(observation.jobs.map(job => job.source_posting_id)) : null
  const savedLatest = tracking?.latest
  const draft = recovery?.draft
  const canReapply = !!draft && !!recovery?.checked && canChange && (settings
    ? sameTrackingScope(settings, draft.scope)
    : !!candidate && sameTrackingScope(candidate, draft.scope))

  function adoptReviewTracking(previousFile: string | null, refreshed: MarketTracking) {
    setTracking(current => current && (current.latest?.file_sha256 ?? null) === previousFile &&
      sameReviewTrackingSettings(current.settings, refreshed.settings) ? refreshed : current)
  }

  return <details ref={disclosure} className="market-tracking" hidden={suspended} open={open} onToggle={event => {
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
    }}>{copy('tracking')}</summary>
    <div className="market-tracking__body">
      {!tracking && !readFailed && observationReady && <p role="status">{copy('reading')}</p>}
      {tracking && loading && <p role="status">{copy('reading')}</p>}
      {saving && <p role="status">{copy('saving')}</p>}
      {readError && <p role="alert" className="market-evidence__error">{copy(readError)}{settings && ` ${copy('lastShown')}`}</p>}
      {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'market-evidence__error' : undefined}>{copy(feedback.text)}</p>}
      {!settings && tracking && <p>{copy('setup')}{' '}
        {candidate ? <>{copy('startingDate')} <time dateTime={candidate.observed_on}>{day(candidate.observed_on)}</time>{copy('dateEnd')}</> : copy('importFirst')}</p>}
      {settings && <div className="market-tracking__scope">
        <h3>{conditionName(settings.conditions)}</h3>
        <p>{copy(settings.state)} · <a href={settings.source.url} target="_blank" rel="noreferrer">{settings.source.name}</a></p>
        <p>{settings.cohort.label} · {observedCopy('method')} {settings.cohort.method_version} · {observedCopy('germany')}</p>
        {settings.source.attribution && <p>{settings.source.attribution}</p>}
        {settings.source.license_url && <a href={settings.source.license_url} target="_blank" rel="noreferrer">{copy('reuseTerms')}</a>}
        {savedLatest && <p>{copy('latest')} <time dateTime={savedLatest.observed_on}>{day(savedLatest.observed_on)}</time></p>}
        {savedLatest && observation && observation.file_sha256 !== savedLatest.file_sha256 && <p>
          {copy('separateBatchBefore')} <time dateTime={observation.observed_on}>{day(observation.observed_on)}</time>{' '}{copy('separateBatchAfter')}
        </p>}
      </div>}
      {tracking && !recovery && <div className="market-tracking__controls">
        <p>{copy('chosenFilters')} · {conditionName(conditions)}</p>
        <div className="market-evidence__actions">
          <button type="button" aria-disabled={!canChange || (!settings && !candidate) || (!!settings && sameTrackingConditions(conditions, settings.conditions))}
            onClick={event => {
              if (!canChange || (settings && sameTrackingConditions(conditions, settings.conditions))) return
              const scope = settings ?? candidate
              if (scope) void save({ intent: settings ? 'conditions' : 'start', scope, baseline: candidate?.file_sha256,
                choice: { state: settings?.state ?? 'active', conditions } }, event.currentTarget)
            }}>{copy('saveFilters')}</button>
          {settings && <button type="button" aria-disabled={!canChange} onClick={event => {
            if (canChange) void save({ intent: 'state', scope: settings, choice: {
              conditions: settings.conditions, state: settings.state === 'active' ? 'paused' : 'active',
            } }, event.currentTarget)
          }}>{copy(settings.state === 'active' ? 'pause' : 'resume')}</button>}
        </div>
      </div>}
      {recovery && <div className="market-tracking__recovery">
        <p>{copy('retained')} · {conditionName(recovery.draft.choice.conditions)} · {copy(recovery.draft.choice.state === 'active' ? 'activeChoice' : 'pausedChoice')}</p>
        {canReapply && !settings && candidate && <p>{copy('proposedBaseline')} <time dateTime={candidate.observed_on}>{day(candidate.observed_on)}</time>{copy('proposedBaselineEnd')}</p>}
        {recovery.checked && !canReapply && !busy && <p>{copy('discardFirst')}</p>}
        <div className="market-evidence__actions">
          <button type="button" aria-disabled={busy} onClick={event => { if (!busy) void read(true, event.currentTarget) }}>{copy('readSaved')}</button>
          {recovery.previouslyChecked && <button type="button" aria-disabled={!canReapply} onClick={event => {
            if (canReapply) void save({ ...recovery.draft, baseline: candidate?.file_sha256 }, event.currentTarget, true)
          }}>{copy('applyRetained')}</button>}
          <button type="button" aria-disabled={busy} onClick={event => {
            if (busy) return
            if (document.activeElement === event.currentTarget) recoveryFocus.current = event.currentTarget
            setRecovery(null)
            setFeedback(null)
          }}>{copy('discard')}</button>
        </div>
      </div>}
      {!recovery && <div className="market-evidence__actions"><button type="button" aria-disabled={busy || !observationReady}
        onClick={() => { if (!busy) void read() }}>{copy(readFailed ? 'retryTracking' : 'refresh')}</button></div>}
      {workspaceFile && <MarketTrackingReview key={workspaceFile} workspaceFile={workspaceFile}
        active={open && observationReady && !suspended && !busy && !readFailed && tracking !== null}
        observation={observation} tracking={tracking} onAdoptTracking={adoptReviewTracking} onOpenCard={onOpenCard}
        onDismissCard={onDismissCard} cardRead={cardRead} missingCardKeys={missingCardKeys} onShowCurrent={onShowCurrent} />}
      {settings && !comparison && <p>{copy('importLater')}</p>}
      {comparison && <>
        <div className="market-tracking__comparison"><h3>{copy('changes')}</h3>
          <p>{copy('dateFrom')} <time dateTime={comparison.previous.observed_on}>{day(comparison.previous.observed_on)}</time>
            {' '}{copy('dateTo')} <time dateTime={comparison.current.observed_on}>{day(comparison.current.observed_on)}</time></p></div>
        {comparison.changes.length === 0 && <p>{copy('noChanges')}</p>}
        {comparison.changes.length > 0 && <ul aria-label={copy('jobChanges')}>
          {comparison.changes.slice(0, limit).map(change => <ChangeRow key={change.job.source_posting_id} change={change}
            observedOn={comparison.current.observed_on} onOpenCard={onOpenCard} distinction={distinctions?.get(change.job.source_posting_id)}
            opening={cardRead?.status === 'loading' && cardRead.cardKey === change.job.card_key}
            cardMissing={change.job.card_key !== null && missingCardKeys.has(change.job.card_key)}
            onShowCurrent={currentPostingIds?.has(change.job.source_posting_id)
              ? trigger => onShowCurrent(comparison.current.file_sha256, change.job.source_posting_id, trigger) : undefined} />)}
        </ul>}
        {comparison.changes.length > limit && <div className="market-evidence__actions">
          <button type="button" onClick={() => setLimit(value => value + 15)}>{copy('moreChanges')}</button></div>}
      </>}
    </div>
  </details>
}
