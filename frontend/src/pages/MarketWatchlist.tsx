import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import type { Ref, SyntheticEvent } from 'react'
import { visiblePostingText } from '../components/posting-card/details/PostingCardFormatters'
import { changePostingWatch, getPostingWatchlist, MissingPostingCardError, PostingWatchlistChangedError, PostingWatchlistUncertainError } from '../postings/api/postings'
import { postingSourceCheckLabels } from '../postings/sourceCheckLabels'
import type { PostingCard, PostingSourceObservation, PostingWatchChange, WatchedPostingCard, WatchedPostingCardIdentity } from '../postings/types/postingCard'
import { jobIdentityDistinctions, savedJobCompany, savedJobIdentity, savedJobTitle } from './marketJobs'
import type { MarketJobRead } from './marketJobs'
import { useJobPageCopy } from './jobPageCopy'
import './MarketWatchlist.css'

type Recovery = { change: PostingWatchChange; status: 'check' | 'retry' | 'changed' }
type Feedback = { error: boolean; message: string }

export type MarketWatchlistHandle = {
  observeCardIdentity: (cardKey: string, card: PostingCard | null) => void
  observeSourceCheck: (cardKey: string, observation: PostingSourceObservation) => void
}

type WatchlistProps = {
  ref: Ref<MarketWatchlistHandle>
  cards: PostingCard[]
  detailRead: MarketJobRead | null
  onOpenJob: (cardKey: string, opener: HTMLButtonElement) => void
  onDismiss: () => void
}

type ReadOptions = {
  verify?: Recovery
  trigger?: HTMLButtonElement
  replace?: boolean
}

function submillisecondPart(timestamp: string) {
  const fraction = timestamp.match(/\.\d{3}(\d+)/)?.[1]
  return fraction ? Number(`0.${fraction}`) : 0
}

function newestSourceCheck(previous: WatchedPostingCard['last_source_check'], received: WatchedPostingCard['last_source_check']) {
  if (!previous) return received
  if (!received) return previous
  // Date.parse truncates the server's microsecond timestamps to milliseconds.
  const difference = Date.parse(received.recorded_at) - Date.parse(previous.recorded_at) ||
    submillisecondPart(received.recorded_at) - submillisecondPart(previous.recorded_at)
  return difference > 0 ? received : previous
}

function keepLatestProjection(row: WatchedPostingCard, previous: WatchedPostingCard['last_source_check']) {
  const latest = newestSourceCheck(previous, row.last_source_check)
  return latest === row.last_source_check ? row : { ...row, last_source_check: latest, last_source_check_unavailable: false }
}

function cardIdentity(card: PostingCard): WatchedPostingCardIdentity {
  return {
    posting_alias: card.posting_alias,
    position_title: card.posting.identity.position_title?.value ?? null,
    company_name: card.posting.identity.company_name?.value ?? null,
    primary_address: card.posting.work_conditions.primary_address?.value ?? null,
    external_job_id: card.posting.identity.external_job_id?.value ?? null,
  }
}

function watchJobPresentation(row: WatchedPostingCard | undefined, cachedCard: PostingCard | undefined) {
  // An explicit null from the Watchlist is authoritative even if the library has an older Card.
  const identity = row?.card_identity !== undefined ? row.card_identity : cachedCard && cardIdentity(cachedCard)
  // Older Watchlist payloads do not verify the location or posting ID.
  const facts = row ? row.card_identity : identity
  const title = identity
    ? visiblePostingText(identity.posting_alias) ?? visiblePostingText(identity.position_title) ?? 'Unknown position'
    : 'Saved job details unavailable'
  const company = visiblePostingText(identity?.company_name)
  return {
    title, company, actionName: company ? `${title} at ${company}` : title, available: Boolean(identity),
    address: visiblePostingText(facts?.primary_address), jobId: visiblePostingText(facts?.external_job_id),
  }
}

export function MarketWatchlist({ ref, cards, detailRead, onOpenJob, onDismiss }: WatchlistProps) {
  const { copy } = useJobPageCopy()
  const [isOpen, setIsOpen] = useState(false)
  const [watched, setWatched] = useState<WatchedPostingCard[] | null>(null)
  const [selection, setSelection] = useState('')
  const [isReading, setIsReading] = useState(false)
  const [readError, setReadError] = useState(false)
  const [isWriting, setIsWriting] = useState(false)
  const [recovery, setRecovery] = useState<Recovery | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const active = useRef(false)
  const readRequest = useRef<{
    controller: AbortController
    observedIdentities: Map<string, WatchedPostingCardIdentity | null>
    observedSourceChecks: Map<string, PostingSourceObservation>
  }>(null)
  const writing = useRef(false)
  const summary = useRef<HTMLElement>(null)
  const selectionControl = useRef<HTMLSelectElement>(null)
  const focusAfterDismiss = useRef<PostingWatchChange>(null)

  useImperativeHandle(ref, () => ({
    observeCardIdentity(cardKey, card) {
      const identity = card ? cardIdentity(card) : null
      readRequest.current?.observedIdentities.set(cardKey, identity)
      setWatched((current) => current?.map((row) =>
        row.card_key === cardKey ? { ...row, card_identity: identity } : row) ?? current)
    },
    observeSourceCheck(cardKey, observation) {
      if (!summary.current?.closest('details')?.open) return
      const observations = readRequest.current?.observedSourceChecks
      if (observations) {
        observations.set(cardKey, newestSourceCheck(observations.get(cardKey), observation) ?? observation)
      }
      setWatched((current) => {
        const row = current?.find((entry) => entry.card_key === cardKey)
        if (!current || !row) return current
        const latest = newestSourceCheck(row.last_source_check, observation)
        if (latest === row.last_source_check) return current
        return current.map((entry) => entry === row
          ? { ...entry, last_source_check: latest, last_source_check_unavailable: false }
          : entry)
      })
    },
  }), [])

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      readRequest.current?.controller.abort()
    }
  }, [])

  useLayoutEffect(() => {
    const change = focusAfterDismiss.current
    if (!change || recovery) return
    focusAfterDismiss.current = null
    const heading = summary.current
    if (document.activeElement !== heading || !heading?.closest('details')?.open) return
    const target = change.watching
      ? selectionControl.current
      : document.getElementById(`market-watch-stop-${change.watchId}`)
    if (target?.matches(':enabled:not([aria-disabled="true"])')) target.focus()
  }, [recovery])

  function finishChange(change: PostingWatchChange) {
    if (change.watching) setSelection('')
    setRecovery(null)
    setFeedback({ error: false, message: 'Watchlist updated.' })
  }

  function returnFocus(trigger: HTMLButtonElement | undefined) {
    const heading = summary.current
    if (trigger && document.activeElement === trigger && heading?.closest('details')?.open) {
      heading.focus({ preventScroll: true })
    }
  }

  async function readWatchlist({ verify, trigger, replace }: ReadOptions = {}) {
    if (writing.current || (readRequest.current && !replace)) return
    readRequest.current?.controller.abort()
    const controller = new AbortController()
    const observedIdentities = new Map<string, WatchedPostingCardIdentity | null>()
    const observedSourceChecks = new Map<string, PostingSourceObservation>()
    readRequest.current = { controller, observedIdentities, observedSourceChecks }
    setIsReading(true)
    setRecovery((current) => current?.status === 'retry' ? { ...current, status: 'check' } : current)

    try {
      const rows = await getPostingWatchlist(controller.signal)
      if (controller.signal.aborted) return
      setWatched((current) => {
        const previous = new Map(current?.map((row) => [row.card_key, row.last_source_check]))
        return rows.map((row) => {
          const observed = observedIdentities.get(row.card_key)
          const accepted = observed === undefined ? row : { ...row, card_identity: observed }
          // A cached earlier check cannot stand in for an unreadable latest check.
          const knownCheck = row.last_source_check_unavailable
            ? observedSourceChecks.get(row.card_key)
            : previous.get(row.card_key)
          return keepLatestProjection(accepted, knownCheck)
        })
      })
      setSelection(current => rows.some(row => row.card_key === current) ? '' : current)
      setReadError(false)
      if (verify) {
        const { change, status } = verify
        const current = rows.find((row) => row.card_key === change.cardKey)
        if (!change.watching && current && current.watch_id !== change.watchId) {
          setRecovery(null)
          setFeedback({ error: false, message: 'The newer watch is still active.' })
        } else if (Boolean(current) === change.watching) {
          finishChange(change)
        } else if (status === 'changed') {
          setRecovery(null)
          setFeedback({ error: false, message: 'Watchlist refreshed.' })
        } else {
          setRecovery({ change, status: 'retry' })
        }
      }
      returnFocus(trigger)
    } catch {
      if (!controller.signal.aborted) setReadError(true)
    } finally {
      if (!controller.signal.aborted) {
        readRequest.current = null
        setIsReading(false)
      }
    }
  }

  function handleToggle(event: SyntheticEvent<HTMLDetailsElement>) {
    if (event.target !== event.currentTarget) return
    const open = event.currentTarget.open
    setIsOpen(open)
    if (open) {
      void readWatchlist({ replace: true })
    } else {
      readRequest.current?.controller.abort()
      readRequest.current = null
      setIsReading(false)
      onDismiss()
    }
  }

  const watchlistReady = watched !== null && !readError && !isWriting
  const canChange = watchlistReady && !isReading
  const editLocked = !canChange || recovery !== null
  const watchedKeys = new Set(watched?.map((row) => row.card_key))
  const cardsByKey = new Map(cards.map((card) => [card.card_key, card]))
  const watchedJobs = (watched ?? []).map(row => ({ row, presentation: watchJobPresentation(row, cardsByKey.get(row.card_key)) }))
  const availableJobs = cards.filter((card) => !watchedKeys.has(card.card_key))
  const distinctions = jobIdentityDistinctions([
    ...availableJobs.map(savedJobIdentity),
    ...watchedJobs.flatMap(({ row, presentation: { available, title, company, address, jobId } }) =>
      available ? [{ cardKey: row.card_key, title, company: company ?? 'Unknown company', address, jobId }] : []),
  ])
  const selectedCard = availableJobs.find(card => card.card_key === selection)
  const canWatch = !editLocked && selectedCard !== undefined
  const pendingCard = recovery ? cardsByKey.get(recovery.change.cardKey) : undefined
  const pendingRow = recovery ? watched?.find((row) => row.card_key === recovery.change.cardKey) : undefined
  const pendingDistinction = recovery && distinctions.get(recovery.change.cardKey)
  const pendingLabel = pendingRow || pendingCard
    ? [watchJobPresentation(pendingRow, pendingCard).actionName, pendingDistinction].filter(Boolean).join(' · ')
    : 'saved job'

  function handleDismissChange(trigger: HTMLButtonElement) {
    if (recovery?.status !== 'retry' || !canChange || readRequest.current || writing.current ||
      !summary.current?.closest('details')?.open) return
    const { change } = recovery
    if (change.watching) setSelection('')
    if (document.activeElement === trigger) {
      focusAfterDismiss.current = change
      returnFocus(trigger)
    }
    setRecovery(null)
    setFeedback({ error: false, message: 'Pending watchlist change dismissed.' })
  }

  async function writeChange(change: PostingWatchChange, trigger: HTMLButtonElement) {
    if (!canChange || readRequest.current || writing.current) return
    if (recovery && (recovery.status !== 'retry' || recovery.change !== change)) return
    writing.current = true
    setIsWriting(true)
    setRecovery(null)
    setFeedback(null)

    try {
      const saved = await changePostingWatch(change)
      if (!active.current) return
      setWatched((current) => {
        const others = (current ?? []).filter((row) =>
          row.card_key !== change.cardKey || (!change.watching && row.watch_id !== change.watchId))
        const previous = saved && !saved.last_source_check_unavailable
          ? current?.find((row) => row.card_key === change.cardKey)?.last_source_check
          : undefined
        return saved ? [keepLatestProjection(saved, previous), ...others].sort((left, right) =>
          Date.parse(right.watched_at) - Date.parse(left.watched_at)) : others
      })
      finishChange(change)
      returnFocus(trigger)
    } catch (error) {
      if (!active.current) return
      if (error instanceof PostingWatchlistChangedError) {
        setRecovery({ change, status: 'changed' })
      } else if (error instanceof PostingWatchlistUncertainError) {
        setRecovery({ change, status: 'check' })
      } else {
        setFeedback({
          error: true,
          message: error instanceof MissingPostingCardError
            ? 'This saved job is no longer available.'
            : 'Could not update watchlist.',
        })
      }
    } finally {
      writing.current = false
      if (active.current) setIsWriting(false)
    }
  }

  return (
    <details className="market-watchlist" onToggle={handleToggle}>
      <summary ref={summary}>{copy('watchlist')}</summary>
      {isOpen && <div className="market-watchlist__body">
        <div role="status">
          {(isReading || (watched === null && !readError)) && <p>Loading watchlist…</p>}
          {watched?.length === 0 && !isReading && !readError && <p>No watched jobs yet.</p>}
        </div>
        {readError && !isReading && <p className="market-page__error" role="alert">Could not load watchlist.</p>}
        {readError && recovery === null && <button className="market-page__action" type="button"
          aria-disabled={isReading} onClick={(event) => void readWatchlist({ trigger: event.currentTarget })}>
          Retry loading watchlist
        </button>}
        {feedback && <p className={feedback.error ? 'market-page__error' : undefined} role={feedback.error ? 'alert' : 'status'}>
          {feedback.message}
        </p>}
        {recovery && <div className="market-watchlist__recovery">
          <p>{recovery.change.watching ? 'Watch' : 'Stop watching'} <strong>{pendingLabel}</strong></p>
          {recovery.status === 'retry' ? <>
            <p role="status">The watchlist does not reflect this change.</p>
            <div className="market-watchlist__recovery-actions">
              <button className="market-page__action" type="button" aria-disabled={!canChange}
                onClick={(event) => void writeChange(recovery.change, event.currentTarget)}>Retry same change</button>
              <button className="market-page__action" type="button" aria-disabled={!canChange}
                onClick={(event) => handleDismissChange(event.currentTarget)}>Dismiss change</button>
            </div>
          </> : <>
            <p className="market-page__error" role="alert">
              {recovery.status === 'changed'
                ? 'This saved job was watched again. Check the watchlist to refresh it.'
                : 'Change outcome unknown. Check the watchlist before trying again.'}
            </p>
            <button className="market-page__action" type="button" aria-disabled={isReading}
              onClick={(event) => void readWatchlist({ verify: recovery, trigger: event.currentTarget })}>Check watchlist</button>
          </>}
        </div>}
        {cards.length > 0 && <div className="market-watchlist__controls" role="group" aria-label="Add to watchlist">
          <div className="market-page__reference">
            <label htmlFor="market-watchlist-selection">Saved job to watch</label>
            <select ref={selectionControl} id="market-watchlist-selection" value={selectedCard?.card_key ?? ''}
              disabled={!watchlistReady || recovery !== null}
              onChange={(event) => setSelection(event.target.value)}>
              <option value="">{availableJobs.length > 0 ? 'Choose a saved job' : 'No unwatched saved jobs'}</option>
              {availableJobs.map((card) => <option key={card.card_key} value={card.card_key}>
                {[savedJobTitle(card), distinctions.get(card.card_key), savedJobCompany(card)].filter(Boolean).join(' · ')}
              </option>)}
            </select>
          </div>
          <button className="market-page__action" type="button" aria-disabled={!canWatch} onClick={(event) => {
            if (canWatch) void writeChange({ cardKey: selection, watching: true }, event.currentTarget)
          }}>Watch job</button>
          {selectedCard && <p className="market-page__reference-title" aria-hidden="true">
            {[savedJobTitle(selectedCard), distinctions.get(selectedCard.card_key)].filter(Boolean).join(' · ')}
          </p>}
        </div>}
        {watchedJobs.length > 0 && <ul aria-label="Watched jobs" className="market-page__jobs">
          {watchedJobs.map(({ row, presentation: { title, company, actionName, available } }) => {
            const distinction = distinctions.get(row.card_key)
            const actionLabel = [actionName, distinction].filter(Boolean).join(' · ')
            const detail = detailRead?.cardKey === row.card_key ? detailRead : null
            const isOpening = detail?.status === 'loading'
            const canStop = available && !editLocked
            return <li key={row.watch_id} className="market-page__job">
              <div className="market-page__job-copy">
                <h3>{title}</h3>
                {available && <p className="market-page__company">{company ?? 'Unknown company'}</p>}
                {distinction && <p className="market-page__job-distinction">{distinction}</p>}
                <time dateTime={row.watched_at}>{new Date(row.watched_at).toLocaleString('en-GB', {
                  dateStyle: 'medium', timeStyle: 'short',
                })}</time>
                {row.last_source_check !== undefined && <dl className="market-page__reason">
                  <dt>Last source check</dt>
                  <dd>{row.last_source_check ? <>
                    <span>{postingSourceCheckLabels[row.last_source_check.result]}</span>
                    {' · '}
                    <time dateTime={row.last_source_check.recorded_at}>
                      {new Date(row.last_source_check.recorded_at).toLocaleString('en-GB', {
                        dateStyle: 'medium', timeStyle: 'medium',
                      })}
                    </time>
                  </> : row.last_source_check_unavailable ? 'Source check unavailable.' : 'No source check recorded.'}</dd>
                </dl>}
              </div>
              <div className="market-watchlist__row-actions">
                <button className="market-page__action" type="button" aria-label={`View saved job: ${actionLabel}`}
                  aria-haspopup="dialog" aria-disabled={isOpening}
                  onClick={(event) => onOpenJob(row.card_key, event.currentTarget)}>
                  {isOpening ? 'Opening…' : 'View saved job'}
                </button>
                <button id={`market-watch-stop-${row.watch_id}`} className="market-page__action" type="button"
                  aria-label={`Stop watching: ${actionLabel}`}
                  aria-disabled={!canStop} onClick={(event) => {
                    if (canStop) void writeChange({ cardKey: row.card_key, watching: false, watchId: row.watch_id }, event.currentTarget)
                  }}>Stop watching</button>
              </div>
              {detail?.status === 'failed' && <p className="market-page__error" role="alert">{detail.message}</p>}
            </li>
          })}
        </ul>}
      </div>}
    </details>
  )
}
