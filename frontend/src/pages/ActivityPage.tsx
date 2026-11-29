import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PostingCardDetails } from '../components/posting-card/details/PostingCardDetails'
import { visiblePostingText } from '../components/posting-card/details/PostingCardFormatters'
import { activityLabels } from '../home/activityLabels'
import { applicationStatusLabels } from '../home/applicationStatuses'
import { getHomeActivityInWindow, localDate } from '../home/api/home'
import type { ActivityEvent, ActivityLinkedJob, HomeActivityData } from '../home/types/home'
import { getPostingCard, MissingPostingCardError } from '../postings/api/postings'
import type { PostingCard } from '../postings/types/postingCard'
import './ActivityPage.css'

const activityRanges = [7, 30, 90] as const
type ActivityRange = typeof activityRanges[number]

function activityWindow(days: ActivityRange) {
  const now = new Date()
  const midnight = (offset: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)
  return { days, from: midnight(1 - days), to: midnight(1) }
}

type ActivityWindow = ReturnType<typeof activityWindow>
type ActivitySnapshot = { window: ActivityWindow; data: HomeActivityData }

function groupActivity(events: ActivityEvent[]) {
  const days = new Map<string, ActivityEvent[]>()
  const latestFirst = [...events].sort((left, right) => Date.parse(right.occurred_at) - Date.parse(left.occurred_at))
  for (const event of latestFirst) {
    const date = localDate(new Date(event.occurred_at))
    const day = days.get(date)
    if (day) day.push(event)
    else days.set(date, [event])
  }
  return [...days.values()]
}

type ActivityScope = { cardKey: string; title: string; missing: boolean }

function updateScope(scope: ActivityScope | undefined, jobs?: ActivityLinkedJob[]) {
  const job = scope && jobs?.find(item => item.card_key === scope.cardKey)
  if (!scope || !job) return scope
  return {
    ...scope,
    title: job.card_missing ? scope.title : job.card_title ?? 'Untitled job',
    missing: job.card_missing,
  }
}

export function ActivityPage({ initialJob }: { initialJob?: PostingCard }) {
  const [scopedJob, setScopedJob] = useState<ActivityScope | undefined>(() => initialJob && {
    cardKey: initialJob.card_key,
    title: visiblePostingText(initialJob.posting_alias) ?? visiblePostingText(initialJob.posting.identity.position_title?.value) ?? 'Untitled job',
    missing: false,
  })
  const [requestedWindow, setRequestedWindow] = useState(() => activityWindow(30))
  const [snapshot, setSnapshot] = useState<ActivitySnapshot | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [cardRead, setCardRead] = useState<{ eventId: string; error: string | null } | null>(null)
  const [openedCard, setOpenedCard] = useState<PostingCard | null>(null)
  const activityRequest = useRef<AbortController | null>(null)
  const cardRequest = useRef<AbortController | null>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const refreshButton = useRef<HTMLButtonElement | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const activity = snapshot?.window.from.getTime() === requestedWindow.from.getTime() &&
    snapshot.window.to.getTime() === requestedWindow.to.getTime() ? snapshot.data : null
  const events = scopedJob ? activity?.events.filter(event => event.card_key === scopedJob.cardKey) : activity?.events
  const linkedJobs = new Map(activity?.linked_jobs?.map(job => [job.card_key, job]))
  const applicationStatuses = new Map(activity?.application_statuses?.map(item => [item.event_id, item]))

  useLayoutEffect(() => {
    if (initialJob && document.activeElement === document.body) heading.current?.focus({ preventScroll: true })
  }, [initialJob])

  useEffect(() => {
    const request = new AbortController()
    activityRequest.current = request

    async function loadActivity() {
      // Let Strict Mode discard the first setup before it can issue a read.
      await Promise.resolve()
      if (request.signal.aborted) return
      try {
        const result = await getHomeActivityInWindow(requestedWindow.from, requestedWindow.to, {
          signal: request.signal, includeLinkedJobs: true, includeApplicationStatuses: true,
        })
        if (request.signal.aborted) return
        const focused = document.activeElement
        if (focused instanceof HTMLButtonElement && focused.dataset.activityEventId) {
          const { activityEventId, activityCardKey } = focused.dataset
          const event = result.events.find(item => item.event_id === activityEventId)
          if (!event || event.card_key !== activityCardKey ||
            result.linked_jobs?.some(job => job.card_key === event.card_key && job.card_missing)) {
            refreshButton.current?.focus({ preventScroll: true })
          }
        }
        setSnapshot({ window: requestedWindow, data: result })
        setScopedJob(scope => updateScope(scope, result.linked_jobs))
      } catch {
        if (!request.signal.aborted) setError('Activity could not be loaded. Please retry.')
      } finally {
        if (!request.signal.aborted) setIsLoading(false)
      }
    }

    void loadActivity()
    return () => {
      request.abort()
      if (activityRequest.current === request) activityRequest.current = null
    }
  }, [requestedWindow])

  useEffect(() => () => cardRequest.current?.abort(), [])

  function cancelCardRead() {
    cardRequest.current?.abort()
    cardRequest.current = null
    setCardRead(null)
  }

  function handleClearScope() {
    cancelCardRead()
    setScopedJob(undefined)
    heading.current?.focus({ preventScroll: true })
  }

  function startActivityRead(days: ActivityRange) {
    activityRequest.current?.abort()
    cancelCardRead()
    setError(null)
    setIsLoading(true)
    setRequestedWindow(activityWindow(days))
  }

  function handleRefresh() {
    if (!isLoading) startActivityRead(requestedWindow.days)
  }

  function handleRangeChange(value: string) {
    const nextRange = activityRanges.find(days => String(days) === value)
    if (nextRange === undefined || nextRange === requestedWindow.days) return
    setSnapshot(null)
    startActivityRead(nextRange)
  }

  function updateLinkedJob(job: ActivityLinkedJob) {
    setScopedJob(scope => updateScope(scope, [job]))
    if (!linkedJobs.has(job.card_key)) return
    const focused = document.activeElement
    if (job.card_missing && focused instanceof HTMLButtonElement && focused.dataset.activityCardKey === job.card_key) {
      refreshButton.current?.focus({ preventScroll: true })
    }
    setSnapshot(current => current?.data.linked_jobs ? {
      ...current,
      data: {
        ...current.data,
        linked_jobs: current.data.linked_jobs.map(value => value.card_key === job.card_key ? job : value),
      },
    } : current)
  }

  async function handleOpenJob(event: ActivityEvent, button: HTMLButtonElement) {
    const cardKey = event.card_key
    if (isLoading || !cardKey || (cardRead?.eventId === event.event_id && cardRead.error === null)) return
    cardRequest.current?.abort()
    const request = new AbortController()
    cardRequest.current = request
    opener.current = button
    setCardRead({ eventId: event.event_id, error: null })
    try {
      const card = await getPostingCard(cardKey, request.signal)
      if (request.signal.aborted) return
      setCardRead(null)
      updateLinkedJob({ card_key: cardKey, card_missing: false,
        card_title: visiblePostingText(card.posting_alias) ?? visiblePostingText(card.posting.identity.position_title?.value) })
      if (button.isConnected) setOpenedCard(card)
    } catch (caught) {
      if (request.signal.aborted || !button.isConnected) return
      const missing = caught instanceof MissingPostingCardError
      if (missing) updateLinkedJob({ card_key: cardKey, card_missing: true, card_title: null })
      setCardRead({ eventId: event.event_id, error: missing
        ? 'This saved job is no longer available. Its activity remains here.'
        : 'Could not open the saved job. Try again.' })
    } finally {
      if (cardRequest.current === request) cardRequest.current = null
    }
  }

  function handleCloseJob() {
    const button = opener.current
    opener.current = null
    setOpenedCard(null)
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body && document.activeElement !== button) return
      (button?.isConnected ? button : refreshButton.current)?.focus({ preventScroll: true })
    })
  }

  return (
    <section className="activity-page" aria-labelledby="activity-page-title">
      <header className="activity-page__header">
        <h1 ref={heading} tabIndex={-1} id="activity-page-title" className="page-title"
          aria-describedby={scopedJob ? 'activity-job-scope' : undefined}>Activity</h1>
        <div className="activity-page__controls">
          <label>Time range
            <select value={requestedWindow.days} onChange={event => handleRangeChange(event.target.value)}>
              {activityRanges.map(days => <option key={days} value={days}>Last {days} days</option>)}
            </select>
          </label>
          <button ref={refreshButton} type="button" aria-disabled={isLoading} onClick={handleRefresh}>
            {error ? 'Retry activity' : 'Refresh activity'}
          </button>
        </div>
      </header>
      {scopedJob && <div className="activity-page__scope">
        <p id="activity-job-scope">Activity for <strong>{scopedJob.title}</strong>{scopedJob.missing && ' · Job deleted'}</p>
        <button type="button" onClick={handleClearScope}>View all activity</button>
      </div>}
      {isLoading && <p role="status">Loading activity…</p>}
      {error && <p role="alert">{error}{events && ' Showing the last loaded activity.'}</p>}
      {events?.length === 0 && <p>{scopedJob
        ? `No activity recorded for this job in the last ${requestedWindow.days} days.`
        : `No activity recorded in the last ${requestedWindow.days} days.`}</p>}
      {events && groupActivity(events).map(day => {
        const date = new Date(day[0].occurred_at)
        const dateLabel = date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
        return <section className="activity-page__day" key={localDate(date)} aria-label={dateLabel}>
          <h2>{dateLabel}</h2>
          <ul>
            {day.map(event => {
              const read = cardRead?.eventId === event.event_id ? cardRead : null
              const isApplicationRecorded = event.kind === 'application_recorded'
              const application = isApplicationRecorded || event.kind === 'application_status_changed'
                ? applicationStatuses.get(event.event_id) : undefined
              const materials = isApplicationRecorded ? application : undefined
              const cvVersion = visiblePostingText(materials?.cv_version)
              const coverLetterVersion = visiblePostingText(materials?.cover_letter_version)
              const job = event.card_key ? linkedJobs.get(event.card_key) : undefined
              const jobLabel = job ? (job.card_missing ? 'Job deleted' : `Current job: ${job.card_title ?? 'Untitled job'}`) : null
              const jobLabelId = jobLabel ? `activity-job-${event.event_id}` : undefined
              return <li key={event.event_id}>
                <time dateTime={event.occurred_at}>{new Date(event.occurred_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</time>
                <div className="activity-page__entry">
                  <span>{activityLabels[event.kind]}{application && ` · ${applicationStatusLabels[application.status]}`}</span>
                  {jobLabel && <small id={jobLabelId}>{jobLabel}</small>}
                  {cvVersion && <small>CV version: {cvVersion}</small>}
                  {coverLetterVersion && <small>Cover letter version: {coverLetterVersion}</small>}
                </div>
                {event.card_key && !job?.card_missing && <button type="button" aria-disabled={isLoading || read?.error === null}
                  data-activity-event-id={event.event_id} data-activity-card-key={event.card_key}
                  aria-describedby={jobLabelId} aria-haspopup="dialog" onClick={e => void handleOpenJob(event, e.currentTarget)}>
                  {read?.error === null ? 'Opening job…' : 'Open job'}
                </button>}
                {read?.error && <p role="alert">{read.error}</p>}
              </li>
            })}
          </ul>
        </section>
      })}
      {openedCard && <PostingCardDetails card={openedCard} isReadOnly onClose={handleCloseJob}
        onUpdate={async () => { throw new Error('Edit this job in Card library.') }} />}
    </section>
  )
}
