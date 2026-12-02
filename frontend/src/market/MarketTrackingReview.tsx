import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { ChangeRow } from './MarketTrackedChangeRow'
import { useInformationHeight } from '../components/motion/useInformationHeight'
import {
  getMarketTrackingReview, MarketTrackingError, reviewSettingsChanged, sameReviewTrackingSettings, saveMarketTrackingReview, trackedChangeDistinctions, trackingReviewKey,
} from './marketTracking'
import type { TrackingReviewItem, TrackingReviewStatus, TrackingSettings } from './marketTracking'
import { formatDay } from './observations'
import type { MarketObservation } from './observations'
import type { MarketJobRead } from '../pages/marketJobs'

const reviewChoices = {
  pending: { label: 'Pending', action: 'Mark pending', priority: 0 },
  handled: { label: 'Handled', action: 'Mark handled', priority: 2 },
  later: { label: 'Later', action: 'Review later', priority: 1 },
} as const
const numberFormat = new Intl.NumberFormat('en-GB')
const pageSize = 15
type ReviewRead = { items: TrackingReviewItem[]; observation: MarketObservation | null; settings: TrackingSettings | null }

export function MarketTrackingReview({ workspaceFile, active, observation, settings, onOpenCard, onDismissCard,
  cardRead, missingCardKeys, onShowCurrent }: {
  workspaceFile: string
  active: boolean
  observation: MarketObservation | null
  settings: TrackingSettings | null
  onOpenCard: (key: string, trigger: HTMLButtonElement) => void
  onDismissCard: (disclosure: HTMLDetailsElement) => void
  cardRead: MarketJobRead | null
  missingCardKeys: ReadonlySet<string>
  onShowCurrent: (fileSha256: string, postingId: string, trigger: HTMLButtonElement) => void
}) {
  const [open, setOpen] = useState(false)
  const [verified, setVerified] = useState<ReviewRead | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [feedback, setFeedback] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const [keptItem, setKeptItem] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const readRequest = useRef<AbortController | null>(null)
  const writeRequest = useRef<AbortController | null>(null)
  const reloadAfterWrite = useRef(false)
  const disclosure = useRef<HTMLDetailsElement>(null)
  const summary = useRef<HTMLElement>(null)
  const returnFocus = useRef<HTMLButtonElement | null>(null)
  const items = verified && sameReviewTrackingSettings(verified.settings, settings) ? verified.items : undefined
  const { frameRef, contentRef, animateHeight } = useInformationHeight(false)

  useEffect(() => () => { readRequest.current?.abort(); writeRequest.current?.abort() }, [])
  useLayoutEffect(animateHeight, [items, loading, saving, error, feedback, limit, animateHeight])
  useLayoutEffect(() => {
    const control = returnFocus.current
    returnFocus.current = null
    if (!control || !active || !open) return
    if (document.activeElement === document.body) {
      (control.isConnected ? control : summary.current)?.focus({ preventScroll: true })
    }
    if (document.activeElement !== control) return
    const row = control.closest('li')
    const viewportHeight = control.closest('main')?.clientHeight ?? window.innerHeight
    const visibleTarget = row && row.getBoundingClientRect().height < viewportHeight - 24 ? row : control
    visibleTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [items, active, open])

  async function read() {
    if (!active || !open) return
    if (writeRequest.current) { reloadAfterWrite.current = true; return }
    readRequest.current?.abort()
    const request = new AbortController()
    readRequest.current = request
    setLoading(true)
    setError(null)
    setFeedback('')
    try {
      const received = await getMarketTrackingReview(workspaceFile, request.signal)
      if (readRequest.current === request && !request.signal.aborted) {
        if (!sameReviewTrackingSettings(received.settings, settings)) throw new MarketTrackingError(reviewSettingsChanged)
        setVerified({ ...received, observation })
      }
    } catch (caught) {
      if (readRequest.current === request && !request.signal.aborted) {
        setError(caught instanceof MarketTrackingError ? caught.message : 'Could not read the saved review. Try again.')
      }
    } finally {
      if (readRequest.current === request) {
        readRequest.current = null
        if (!request.signal.aborted) setLoading(false)
      }
    }
  }

  const readOnObservation = useEffectEvent(() => { void read() })
  const dismissReviewCard = useEffectEvent(() => {
    if (disclosure.current) onDismissCard(disclosure.current)
  })
  useEffect(() => {
    if (open && active) { readOnObservation(); return }
    if (open) dismissReviewCard()
    const request = readRequest.current
    if (!request) return
    request.abort()
    readRequest.current = null
    setLoading(false)
  }, [open, active, observation, settings, reload])

  const canChoose = active && open && !error && !loading && !saving && settings !== null &&
    items !== undefined && verified?.observation === observation
  async function save(item: TrackingReviewItem, status: TrackingReviewStatus, trigger: HTMLButtonElement) {
    if (!canChoose || !settings || item.status === status || readRequest.current || writeRequest.current) return
    const request = new AbortController()
    writeRequest.current = request
    setSaving(true)
    setFeedback('')
    try {
      const saved = await saveMarketTrackingReview(item, status, settings.revision, workspaceFile, request.signal)
      if (request.signal.aborted) return
      const key = trackingReviewKey(item)
      if (document.activeElement === trigger) {
        returnFocus.current = trigger
        setKeptItem(key)
      }
      setVerified(current => current && { ...current, items: current.items.map(entry =>
        trackingReviewKey(entry) === key ? { ...entry, status: saved.status, revision: saved.revision } : entry) })
      setFeedback(`Review status saved for ${item.change.job.title}. ${reviewChoices[saved.status].label}.`)
    } catch (caught) {
      if (!request.signal.aborted) {
        setError(caught instanceof MarketTrackingError ? caught.message : 'Could not confirm the saved status. Read the saved review before choosing again.')
      }
    } finally {
      writeRequest.current = null
      if (!request.signal.aborted) {
        setSaving(false)
        if (reloadAfterWrite.current) setReload(value => value + 1)
        reloadAfterWrite.current = false
      }
    }
  }

  const currentPostingIds = new Set(observation?.jobs.map(job => job.source_posting_id))
  const sorted = items && [...items].sort((left, right) => reviewChoices[left.status].priority - reviewChoices[right.status].priority)
  const visibleItems = sorted?.filter((item, index) => index < limit || trackingReviewKey(item) === keptItem)
  const distinctions = items && trackedChangeDistinctions(items.map(item => ({
    key: trackingReviewKey(item), change: item.change, observedOn: item.snapshot.observed_on,
  })))
  const pending = items?.filter(item => item.status === 'pending').length ?? 0
  const later = items?.filter(item => item.status === 'later').length ?? 0
  return <details ref={disclosure} className="market-tracking__review information-details" open={open} onToggle={event => {
    if (event.target !== event.currentTarget) return
    if (!event.currentTarget.open) onDismissCard(event.currentTarget)
    setOpen(event.currentTarget.open)
  }}>
    <summary ref={summary}>Changes to review</summary>
    <div className="information-height" ref={frameRef}><div ref={contentRef} className="market-tracking__review-body">
      <div className="market-tracking__review-header">
        {items && items.length > 0 && <p>{numberFormat.format(pending)} pending · {numberFormat.format(later)} later</p>}
        <div className="market-evidence__actions">
          <button type="button" aria-disabled={!active || loading || saving} onClick={() => {
            if (active && !loading && !saving) void read()
          }}>{error ? 'Retry loading review' : 'Refresh review'}</button>
        </div>
      </div>
      {(loading || (!items && !error)) && <p role="status">Reading saved review…</p>}
      {saving && <p role="status">Saving review status…</p>}
      {feedback && <p role="status">{feedback}</p>}
      {error && <p role="alert" className="market-evidence__error">{error}{items && ' Showing the last saved review.'}</p>}
      {items?.length === 0 && <p>No tracked changes to review.</p>}
      {visibleItems && visibleItems.length > 0 && <ul aria-label="Changes to review">
        {visibleItems.map(item => {
          const { change, snapshot } = item
          const postingId = change.job.source_posting_id
          const cardKey = change.job.card_key
          const key = trackingReviewKey(item)
          const distinction = distinctions?.get(key)
          return <ChangeRow key={key} change={change} observedOn={snapshot.observed_on} distinction={distinction}
            onOpenCard={onOpenCard} opening={!canChoose || (cardRead?.status === 'loading' && cardRead.cardKey === cardKey)}
            cardMissing={cardKey !== null && missingCardKeys.has(cardKey)}
            showCurrentDisabled={!canChoose}
            onShowCurrent={snapshot.file_sha256 === observation?.file_sha256 && currentPostingIds.has(postingId)
              ? trigger => onShowCurrent(snapshot.file_sha256, postingId, trigger) : undefined}>
            <div className="market-tracking__review-status" role="group"
              aria-label={`Review status for ${distinction?.label ?? `${change.job.title}, ${formatDay(snapshot.observed_on)}`}`}>
              <p>Review status · <strong>{reviewChoices[item.status].label}</strong></p>
              <div className="market-evidence__actions">
                {Object.entries(reviewChoices).map(([status, choice]) =>
                  <button key={status} type="button" aria-disabled={!canChoose || status === item.status}
                    aria-label={distinction && `${choice.action}, ${distinction.label}`}
                    onClick={event => void save(item, status as TrackingReviewStatus, event.currentTarget)}>{choice.action}</button>)}
              </div>
            </div>
          </ChangeRow>
        })}
      </ul>}
      {items && visibleItems && items.length > visibleItems.length && <div className="market-evidence__actions">
        <button type="button" onClick={() => setLimit(value => value + pageSize)}>Show more review items</button>
      </div>}
    </div></div>
  </details>
}
