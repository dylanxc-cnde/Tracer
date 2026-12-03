import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent, PointerEvent } from 'react'
import { ChangeRow } from './MarketTrackedChangeRow'
import { useInformationHeight } from '../components/motion/useInformationHeight'
import {
  getMarketTrackingReview, MarketTrackingError, reviewSettingsChanged, sameReviewTrackingSettings, saveMarketTrackingReview, trackedChangeDistinctions, trackingReviewKey,
} from './marketTracking'
import type { MarketTracking, TrackingReviewItem, TrackingReviewStatus } from './marketTracking'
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
type ReviewRead = { items: TrackingReviewItem[]; observation: MarketObservation | null; tracking: MarketTracking }
type ReviewFocus = { control: HTMLElement } | { key: string; trigger: HTMLButtonElement }

function reviewAction(target: EventTarget) {
  return target instanceof Element ? target.closest('a[href], button, summary') : null
}

export function MarketTrackingReview({ workspaceFile, active, observation, tracking, onAdoptTracking, onOpenCard, onDismissCard,
  cardRead, missingCardKeys, onShowCurrent }: {
  workspaceFile: string
  active: boolean
  observation: MarketObservation | null
  tracking: MarketTracking | null
  onAdoptTracking: (previousFile: string | null, refreshed: MarketTracking) => void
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
  const list = useRef<HTMLUListElement>(null)
  const returnFocus = useRef<ReviewFocus | null>(null)
  const movingPointerTarget = useRef<Element | null>(null)
  const settings = tracking?.settings ?? null
  const latestFile = tracking?.latest?.file_sha256 ?? null
  const items = verified && sameReviewTrackingSettings(verified.tracking.settings, settings) &&
    (verified.tracking.latest?.file_sha256 ?? null) === latestFile ? verified.items : undefined
  const { frameRef, contentRef, animateHeight } = useInformationHeight(false)

  useEffect(() => () => { readRequest.current?.abort(); writeRequest.current?.abort() }, [])
  useLayoutEffect(animateHeight, [items, loading, saving, error, feedback, limit, animateHeight])
  useLayoutEffect(() => {
    const focus = returnFocus.current
    returnFocus.current = null
    if (!focus || !active || !open) return
    const focused = document.activeElement
    let target: HTMLElement | null | undefined
    if ('key' in focus) {
      if (focused !== focus.trigger && focused !== document.body) return
      target = Array.from(list.current?.children ?? []).find((row): row is HTMLElement =>
        row instanceof HTMLElement && row.dataset.reviewKey === focus.key)
    } else {
      if (focused !== focus.control && focused !== document.body) return
      target = focus.control.isConnected ? focus.control : summary.current
    }
    if (!target) return
    target.focus({ preventScroll: true })
    const row = target.closest('[data-review-key]')
    const viewportHeight = target.closest('main')?.clientHeight ?? window.innerHeight
    const visibleTarget = row && row.getBoundingClientRect().height < viewportHeight - 24 ? row : target
    visibleTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [items, keptItem, limit, active, open])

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
        if (!sameReviewTrackingSettings(received.tracking.settings, settings)) throw new MarketTrackingError(reviewSettingsChanged)
        if ((received.tracking.latest?.file_sha256 ?? null) !== latestFile) onAdoptTracking(latestFile, received.tracking)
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
  }, [open, active, observation, settings?.revision, reload])

  const canChoose = active && open && !error && !loading && !saving && settings !== null && latestFile !== null &&
    items !== undefined && verified?.observation === observation

  function disclosureIsMoving(panel: HTMLDetailsElement, content: HTMLElement) {
    // Some engines animate this pseudo-element without exposing it in getAnimations().
    const visibleHeight = Number.parseFloat(getComputedStyle(panel, '::details-content').blockSize)
    if (!Number.isFinite(visibleHeight)) return false
    if (!panel.open) return visibleHeight > 1
    const { marginBlockStart, marginBlockEnd } = getComputedStyle(content)
    const settledHeight = content.getBoundingClientRect().height +
      (Number.parseFloat(marginBlockStart) || 0) + (Number.parseFloat(marginBlockEnd) || 0)
    return Math.abs(visibleHeight - settledHeight) > 1
  }

  function reviewIsMoving(target: Element) {
    const frame = frameRef.current
    const panel = disclosure.current
    if (!frame || !panel) return false
    const inProgress = (animation: Animation) => animation.playState !== 'idle' && animation.playState !== 'finished'
    if (frame.getAnimations().some(inProgress) || target.closest('[data-review-key]')?.getAnimations().some(inProgress) ||
      target.closest('.market-tracking__field-comparison dl > div')?.getAnimations().some(inProgress) ||
      disclosureIsMoving(panel, frame)) return true
    // An evidence disclosure can move its own actions and every following row.
    return Array.from(panel.querySelectorAll<HTMLDetailsElement>('.market-tracking__field-comparison')).some(details => {
      const content = details.querySelector<HTMLElement>(':scope > dl')
      return !!content && disclosureIsMoving(details, content)
    })
  }

  function rememberPointerDown(event: PointerEvent<HTMLUListElement>) {
    const target = reviewAction(event.target)
    movingPointerTarget.current = target && reviewIsMoving(target) ? target : null
    if (movingPointerTarget.current) event.preventDefault()
  }

  function blockMovingClick(event: MouseEvent<HTMLUListElement>) {
    // A moving row can occupy another job's prior position. Keep keyboard activation available.
    if (event.detail === 0 && event.button !== 1) return
    const target = reviewAction(event.target)
    const startedWhileMoving = movingPointerTarget.current === target
    movingPointerTarget.current = null
    if (target && (startedWhileMoving || reviewIsMoving(target))) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  async function save(item: TrackingReviewItem, status: TrackingReviewStatus) {
    if (!canChoose || !settings || !latestFile || item.status === status || readRequest.current || writeRequest.current) return
    const request = new AbortController()
    writeRequest.current = request
    setSaving(true)
    setFeedback('')
    try {
      const saved = await saveMarketTrackingReview(item, status, { revision: settings.revision, latestFile }, workspaceFile, request.signal)
      if (request.signal.aborted) return
      const key = trackingReviewKey(item)
      const focused = document.activeElement
      if (focused instanceof HTMLElement && list.current?.contains(focused)) {
        const focusedRow = focused.closest<HTMLElement>('[data-review-key]')
        if (focusedRow?.dataset.reviewKey) {
          returnFocus.current = { control: focused }
          setKeptItem(focusedRow.dataset.reviewKey)
        }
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

  function showMore(trigger: HTMLButtonElement) {
    const firstNew = sorted?.slice(limit).find(item => trackingReviewKey(item) !== keptItem)
    if (firstNew && document.activeElement === trigger) returnFocus.current = { key: trackingReviewKey(firstNew), trigger }
    setLimit(value => value + pageSize)
  }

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
      {visibleItems && visibleItems.length > 0 && <ul ref={list} aria-label="Changes to review" className={open ? 'information-reveal' : undefined}
        onPointerDownCapture={rememberPointerDown} onClickCapture={blockMovingClick} onAuxClickCapture={blockMovingClick}>
        {visibleItems.map((item, index) => {
          const { change, snapshot } = item
          const postingId = change.job.source_posting_id
          const cardKey = change.job.card_key
          const key = trackingReviewKey(item)
          const distinction = distinctions?.get(key)
          return <ChangeRow key={key} change={change} observedOn={snapshot.observed_on} distinction={distinction}
            reviewRow={{ key, arrival: index % pageSize }}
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
                    onClick={() => { void save(item, status as TrackingReviewStatus) }}>{choice.action}</button>)}
              </div>
            </div>
          </ChangeRow>
        })}
      </ul>}
      {items && visibleItems && items.length > visibleItems.length && <div className="market-evidence__actions">
        <button type="button" onClick={event => showMore(event.currentTarget)}>Show more review items</button>
      </div>}
    </div></div>
  </details>
}
