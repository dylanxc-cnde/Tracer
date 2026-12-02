import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { RecordedApplicationAssessment } from '../components/home/HomeApplicationAssessment'
import { PostingCardDetails } from '../components/posting-card/details/PostingCardDetails'
import { visiblePostingText } from '../components/posting-card/details/PostingCardFormatters'
import { SearchResultViewer } from '../components/search/SearchResultViewer'
import { activityLabels } from '../home/activityLabels'
import { applicationStatusLabels } from '../home/applicationStatuses'
import { getHomeActivityInWindow, localDate } from '../home/api/home'
import type { ActivityApplicationStatus, ActivityEvent, ActivityIntent, ActivityLinkedJob, HomeActivityData } from '../home/types/home'
import type { MarketCardOrigin } from '../market/observationCardOrigin'
import { getPostingCard, MissingPostingCardError, PostingCardEditWorkspaceError } from '../postings/api/postings'
import { postingCardEditWorkspace } from '../postings/cardEditWorkspace'
import { rememberMissingPostingCard } from '../postings/currentPostingCards'
import type { PostingCard } from '../postings/types/postingCard'
import './ActivityPage.css'

const activityRanges = [7, 30, 90] as const
const interviewScheduleFormat = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium', timeStyle: 'short',
})
type ActivityRange = typeof activityRanges[number]

export type ActivityCardReturn = {
  rowKey: string; cardKey: string; workspaceFile: string | null
  days: ActivityRange; applicationsOnly: boolean; scopeCleared: boolean
}

type MarketReturnStatus = 'finding' | 'opening' | 'continue' | 'retry' | 'legacy' | 'gone' | PostingCardEditWorkspaceError['issue']

function marketReturnNotice(status: MarketReturnStatus | null) {
  switch (status) {
    case 'retry': return 'Could not open the original saved job. Try again.'
    case 'legacy': return 'Could not verify the original workspace. Open the job from Activity.'
    case 'gone': return 'This saved job or its original activity row is no longer available.'
    case 'workspace-changed': return 'The local workspace changed. Reopen the original workspace and try again.'
    case 'workspace-unverified': return 'Could not verify the original workspace. Try again.'
    default: return null
  }
}

function activityWindow(days: ActivityRange) {
  const now = new Date()
  const midnight = (offset: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)
  return { days, from: midnight(1 - days), to: midnight(1) }
}

type ActivityWindow = ReturnType<typeof activityWindow>
type ActivitySnapshot = { window: ActivityWindow; data: HomeActivityData; workspaceFile: string | null }
type ActivityRow = { key: string; index: number; event: ActivityEvent }

function isApplicationEvent(event: ActivityEvent) {
  return event.kind === 'application_recorded' || event.kind === 'application_status_changed'
}

function activityApplicationId(event: ActivityEvent, application?: ActivityApplicationStatus) {
  if (!event.card_key) return undefined
  if (event.kind === 'application_recorded' && application?.application_id &&
    event.subject_key === `application_recorded:${application.application_id}`) return application.application_id
  const transition = application?.transition_origin
  if (event.kind === 'application_status_changed' && transition &&
    event.subject_key === `application_status_changed:${transition.transition_id}`) return transition.application_id
  return undefined
}

function activityRows(events: ActivityEvent[]): ActivityRow[] {
  // Legacy payloads can repeat event IDs. Assign row keys before filtering.
  const occurrences = new Map<string, number>()
  return events.map((event, index) => {
    const identity = JSON.stringify([event.event_id, event.kind, event.occurred_at, event.subject_key, event.card_key])
    const occurrence = (occurrences.get(identity) ?? 0) + 1
    occurrences.set(identity, occurrence)
    return { key: `${identity}:${occurrence}`, index, event }
  })
}

function groupActivity(rows: ActivityRow[]) {
  const days = new Map<string, ActivityRow[]>()
  const latestFirst = [...rows].sort((left, right) => Date.parse(right.event.occurred_at) - Date.parse(left.event.occurred_at))
  for (const row of latestFirst) {
    const date = localDate(new Date(row.event.occurred_at))
    const day = days.get(date)
    if (day) day.push(row)
    else days.set(date, [row])
  }
  return [...days.values()]
}

type ActivityScope = { cardKey: string; title: string | null; missing: boolean; unnamedLabel: 'Saved job' | 'Untitled job' }

function updateScope(scope: ActivityScope | undefined, jobs?: ActivityLinkedJob[]) {
  const job = scope && jobs?.find(item => item.card_key === scope.cardKey)
  if (!scope || !job) return scope
  return {
    ...scope,
    title: job.card_missing ? scope.title : job.card_title,
    missing: job.card_missing,
    unnamedLabel: job.card_missing ? scope.unnamedLabel : 'Untitled job',
  }
}

export function ActivityPage({ initialIntent, marketReturn, onReturnToApplications, onPlanFollowUp, onOpenMatchInLibrary,
  onOpenOriginalApplication, onOpenMarketObservation, onOpenWeeklyReview }: {
  initialIntent?: ActivityIntent; marketReturn?: ActivityCardReturn
  onReturnToApplications?: () => void; onPlanFollowUp: (card: PostingCard) => void
  onOpenMatchInLibrary: (cardKey: string, workspaceFile?: string) => void
  onOpenOriginalApplication: (applicationId: string, cardKey: string, workspaceFile?: string) => void
  onOpenMarketObservation: (origin: MarketCardOrigin, returnTo: ActivityCardReturn) => void
  onOpenWeeklyReview: (workspaceFile: string, trigger: HTMLButtonElement) => void
}) {
  const applicationWorkspaceFile = initialIntent?.kind === 'application' ? initialIntent.returnTo.workspaceFile : undefined
  const [handedOffJob, setHandedOffJob] = useState<ActivityScope | undefined>(() => {
    if (!initialIntent) return undefined
    if (initialIntent.kind === 'application') {
      const { cardKey, title, missing } = initialIntent
      return { cardKey, title: marketReturn ? null : title, missing: !marketReturn && missing, unnamedLabel: 'Saved job' }
    }
    const card = initialIntent.card
    return {
      cardKey: card.card_key,
      title: marketReturn ? null : visiblePostingText(card.posting_alias) ?? visiblePostingText(card.posting.identity.position_title?.value),
      missing: false,
      unnamedLabel: 'Untitled job',
    }
  })
  const [scopeCleared, setScopeCleared] = useState(marketReturn?.scopeCleared ?? false)
  const scopedJob = scopeCleared ? undefined : handedOffJob
  const [requestedWindow, setRequestedWindow] = useState(() => activityWindow(marketReturn?.days ?? 30))
  const [snapshot, setSnapshot] = useState<ActivitySnapshot | null>(null)
  const [applicationsOnly, setApplicationsOnly] = useState(marketReturn?.applicationsOnly ?? initialIntent?.kind === 'application')
  const [returnStatus, setReturnStatus] = useState<MarketReturnStatus | null>(marketReturn ? 'finding' : null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [cardRead, setCardRead] = useState<{ row: ActivityRow; error: string | null } | null>(null)
  const [openedCard, setOpenedCard] = useState<{
    card: PostingCard; rowKey: string; canPlanFollowUp: boolean; returnedFromMarket: boolean
  } | null>(null)
  const [openedInterview, setOpenedInterview] = useState<{
    eventId: string; applicationId: string; cardKey: string; workspaceFile: string
  } | null>(null)
  const [missingMatchCards, setMissingMatchCards] = useState<ReadonlySet<string>>(() => new Set())
  const activityRequest = useRef<AbortController | null>(null)
  const cardRequest = useRef<AbortController | null>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const refreshButton = useRef<HTMLButtonElement | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const page = useRef<HTMLElement>(null)
  const retryReturnButton = useRef<HTMLButtonElement>(null)
  const activity = snapshot?.window.from.getTime() === requestedWindow.from.getTime() &&
    snapshot.window.to.getTime() === requestedWindow.to.getTime() ? snapshot.data : null
  const rows = activity && activityRows(activity.events).filter(({ event }) =>
    (!scopedJob || event.card_key === scopedJob.cardKey) && (!applicationsOnly || isApplicationEvent(event)))
  const linkedJobs = new Map(activity?.linked_jobs?.map(job => [job.card_key, job]))
  const applicationStatuses = new Map(activity?.application_statuses?.map(item => [item.event_id, item]))
  const interviewOrigins = new Map(activity?.interview_origins?.map(item => [item.activity_id, item]))
  const workspaceFile = snapshot?.workspaceFile ?? undefined
  const interviewProofNeeded = !workspaceFile && rows?.some(({ event }) => interviewOrigins.has(event.event_id))
  const applicationProofNeeded = !workspaceFile && rows?.some(({ event }) => activityApplicationId(event, applicationStatuses.get(event.event_id)))
  const maskedReturnCardKey = returnStatus ? marketReturn?.cardKey : undefined
  const maskedScope = scopedJob?.cardKey === maskedReturnCardKey
  const returnNotice = marketReturnNotice(returnStatus)
  const canRetryReturn = returnStatus === 'retry' || returnStatus === 'workspace-changed' || returnStatus === 'workspace-unverified'

  useLayoutEffect(() => {
    if ((initialIntent || marketReturn) && document.activeElement === document.body) heading.current?.focus({ preventScroll: true })
  }, [initialIntent, marketReturn])

  const resumeMarketReturn = useEffectEvent(() => handleReturnJob(false))
  useEffect(() => {
    if (returnStatus === 'finding' && activity && !error && !isLoading) resumeMarketReturn()
  }, [returnStatus, activity, error, isLoading])

  useLayoutEffect(() => {
    if (canRetryReturn && (document.activeElement === opener.current || document.activeElement === heading.current)) {
      retryReturnButton.current?.focus()
    }
  }, [canRetryReturn])

  useEffect(() => {
    const request = new AbortController()
    activityRequest.current = request

    async function loadActivity() {
      // Let Strict Mode discard the first setup before it can issue a read.
      await Promise.resolve()
      if (request.signal.aborted) return
      try {
        const result = await getHomeActivityInWindow(requestedWindow.from, requestedWindow.to, {
          signal: request.signal, includeLinkedJobs: true, includeApplicationStatuses: true, includeInterviewOrigins: true,
          workspaceFile: applicationWorkspaceFile,
        })
        if (request.signal.aborted) return
        const focused = document.activeElement
        if (focused instanceof HTMLButtonElement && focused.dataset.activityRowKey) {
          const row = activityRows(result.events).find(item => item.key === focused.dataset.activityRowKey)
          if (!row || result.linked_jobs?.some(job => job.card_key === row.event.card_key && job.card_missing)) {
            refreshButton.current?.focus({ preventScroll: true })
          }
        }
        setSnapshot({ window: requestedWindow, data: result, workspaceFile: result.workspaceFile })
        setHandedOffJob(scope => updateScope(scope, result.linked_jobs))
        setMissingMatchCards(current => {
          const restored = result.linked_jobs?.filter(job => !job.card_missing && current.has(job.card_key))
          if (!restored?.length) return current
          const remaining = new Set(current)
          for (const job of restored) remaining.delete(job.card_key)
          return remaining
        })
      } catch (caught) {
        if (!request.signal.aborted) setError(applicationWorkspaceFile && caught instanceof PostingCardEditWorkspaceError
          ? marketReturnNotice(caught.issue) : 'Activity could not be loaded. Please retry.')
      } finally {
        if (!request.signal.aborted) setIsLoading(false)
      }
    }

    void loadActivity()
    return () => {
      request.abort()
      if (activityRequest.current === request) activityRequest.current = null
    }
  }, [requestedWindow, applicationWorkspaceFile])

  useEffect(() => () => cardRequest.current?.abort(), [])

  function cancelCardRead(keepReturn = false) {
    cardRequest.current?.abort()
    cardRequest.current = null
    setCardRead(null)
    if (!keepReturn) setReturnStatus(null)
  }

  function handleClearScope() {
    cancelCardRead()
    setScopeCleared(true)
    heading.current?.focus({ preventScroll: true })
  }

  function handleApplicationFilter(only: boolean) {
    if (returnStatus || (only && cardRead && !isApplicationEvent(cardRead.row.event))) cancelCardRead()
    setApplicationsOnly(only)
  }

  function startActivityRead(days: ActivityRange, keepReturn = false) {
    activityRequest.current?.abort()
    cancelCardRead(keepReturn)
    setError(null)
    setIsLoading(true)
    setRequestedWindow(activityWindow(days))
  }

  function handleRefresh() {
    if (!isLoading) startActivityRead(requestedWindow.days, returnStatus === 'finding')
  }

  function handleRangeChange(value: string) {
    const nextRange = activityRanges.find(days => String(days) === value)
    if (nextRange === undefined || nextRange === requestedWindow.days) return
    setSnapshot(null)
    startActivityRead(nextRange)
  }

  function updateLinkedJob(job: ActivityLinkedJob) {
    setHandedOffJob(scope => updateScope(scope, [job]))
    const isProjected = linkedJobs.has(job.card_key)
    const focused = document.activeElement
    if (job.card_missing && (isProjected || handedOffJob?.cardKey === job.card_key) &&
      focused instanceof HTMLButtonElement && focused.dataset.activityCardKey === job.card_key) {
      refreshButton.current?.focus({ preventScroll: true })
    }
    if (!isProjected) return
    setSnapshot(current => current?.data.linked_jobs ? {
      ...current,
      data: {
        ...current.data,
        linked_jobs: current.data.linked_jobs.map(value => value.card_key === job.card_key ? job : value),
      },
    } : current)
  }

  function handleMatchCardMissing(cardKey: string) {
    setOpenedCard(current => current?.card.card_key === cardKey ? { ...current, canPlanFollowUp: false } : current)
    setMissingMatchCards(cards => new Set(cards).add(cardKey))
    updateLinkedJob({ card_key: cardKey, card_missing: true, card_title: null })
  }

  function handleReturnJob(explicit: boolean) {
    if (!marketReturn || isLoading) return
    const row = rows?.find(item => item.key === marketReturn.rowKey && item.event.card_key === marketReturn.cardKey)
    const button = row && Array.from(page.current?.querySelectorAll<HTMLButtonElement>('button[data-activity-row-key]') ?? [])
      .find(item => item.dataset.activityRowKey === row.key && item.dataset.activityCardKey === marketReturn.cardKey)
    if (!row || !button) {
      if (explicit) heading.current?.focus()
      setReturnStatus('gone')
      return
    }
    const ownsFocus = explicit || document.activeElement === heading.current
    if (!marketReturn.workspaceFile) {
      if (ownsFocus) button.focus()
      setReturnStatus('legacy')
    } else if (ownsFocus) {
      button.focus()
      void handleOpenJob(row, button, marketReturn.workspaceFile)
    } else {
      setReturnStatus('continue')
    }
  }

  async function handleOpenJob(row: ActivityRow, button: HTMLButtonElement, workspaceFile?: string) {
    const cardKey = row.event.card_key
    if (isLoading || !cardKey || (cardRead?.row.key === row.key && cardRead.error === null)) return
    cardRequest.current?.abort()
    const request = new AbortController()
    cardRequest.current = request
    opener.current = button
    setCardRead({ row, error: null })
    setReturnStatus(workspaceFile === undefined ? null : 'opening')
    try {
      const card = await getPostingCard(cardKey, request.signal, workspaceFile ?? snapshot?.workspaceFile ?? undefined)
      if (request.signal.aborted) return
      setCardRead(null)
      if (workspaceFile !== undefined && !button.isConnected) {
        if (document.activeElement === document.body) refreshButton.current?.focus()
        setReturnStatus('gone')
        return
      }
      if (workspaceFile !== undefined && document.activeElement !== button) {
        setReturnStatus('continue')
        return
      }
      setReturnStatus(null)
      updateLinkedJob({ card_key: cardKey, card_missing: false,
        card_title: visiblePostingText(card.posting_alias) ?? visiblePostingText(card.posting.identity.position_title?.value) })
      if (button.isConnected) setOpenedCard({
        card, rowKey: row.key, canPlanFollowUp: isApplicationEvent(row.event), returnedFromMarket: workspaceFile !== undefined,
      })
    } catch (caught) {
      if (request.signal.aborted || !button.isConnected) return
      const missing = caught instanceof MissingPostingCardError
      if (missing) {
        rememberMissingPostingCard(cardKey)
        updateLinkedJob({ card_key: cardKey, card_missing: true, card_title: null })
      }
      if (workspaceFile !== undefined) {
        setCardRead(null)
        setReturnStatus(missing ? 'gone' : caught instanceof PostingCardEditWorkspaceError ? caught.issue : 'retry')
      } else {
        setCardRead({ row, error: missing
          ? 'This saved job is no longer available. Its activity remains here.'
          : caught instanceof PostingCardEditWorkspaceError
            ? 'Could not verify the original workspace. Reopen it and try this job again.'
            : 'Could not open the saved job. Try again.' })
      }
    } finally {
      if (cardRequest.current === request) cardRequest.current = null
    }
  }

  function handleOpenMarketObservation(origin: MarketCardOrigin) {
    if (!openedCard || openedCard.card.card_key !== origin.cardKey) return
    onOpenMarketObservation(origin, {
      rowKey: openedCard.rowKey, cardKey: origin.cardKey, workspaceFile: postingCardEditWorkspace(openedCard.card),
      days: requestedWindow.days, applicationsOnly, scopeCleared,
    })
  }

  function restoreOpenerFocus(scrollToRow = false) {
    const button = opener.current
    opener.current = null
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body && document.activeElement !== button) return
      (button?.isConnected ? button : refreshButton.current)?.focus({ preventScroll: !scrollToRow })
    })
  }

  return (
    <section ref={page} className="activity-page" aria-labelledby="activity-page-title">
      <header className="activity-page__header">
        <div className="activity-page__title-actions">
          <h1 ref={heading} tabIndex={-1} id="activity-page-title" className="page-title"
            aria-describedby={scopedJob ? 'activity-job-scope' : undefined}>Activity</h1>
          {onReturnToApplications && <button type="button" onClick={onReturnToApplications}>Back to recorded applications</button>}
          {workspaceFile && <button type="button" aria-haspopup="dialog"
            onClick={event => onOpenWeeklyReview(workspaceFile, event.currentTarget)}>Review the week</button>}
        </div>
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
        <p id="activity-job-scope">
          Activity for <strong>{maskedScope ? 'the selected job' : scopedJob.title ?? (scopedJob.missing ? 'a deleted job' : scopedJob.unnamedLabel)}</strong>
          {!maskedScope && scopedJob.missing && scopedJob.title && ' · Job deleted'}
        </p>
        <button type="button" onClick={handleClearScope}>{applicationsOnly ? 'Clear job filter' : 'View all activity'}</button>
      </div>}
      <label className="activity-page__application-filter">
        <input type="checkbox" checked={applicationsOnly} onChange={event => handleApplicationFilter(event.target.checked)} />
        Application activity only
      </label>
      {isLoading && <p role="status">Loading activity…</p>}
      {error && <p role="alert">{error}{rows && ' Showing the last loaded activity.'}</p>}
      {!isLoading && interviewProofNeeded && <p role="status">
        Refresh activity to verify the original workspace before opening a saved interview.
      </p>}
      {!isLoading && applicationProofNeeded && <p role="status">
        Refresh activity to verify the workspace before opening a recorded application or its assessment.
      </p>}
      {(returnNotice || canRetryReturn || returnStatus === 'continue') && <div className="activity-page__market-return">
        {returnNotice && <p role="alert">{returnNotice}</p>}
        {(canRetryReturn || returnStatus === 'continue') && <button ref={retryReturnButton} type="button"
          onClick={() => handleReturnJob(true)}>{canRetryReturn ? 'Retry saved job' : 'Open original saved job'}</button>}
      </div>}
      {rows?.length === 0 && <p>
        No {applicationsOnly ? 'application activity' : 'activity'} recorded{scopedJob ? ' for this job' : ''} in the last {requestedWindow.days} days.
      </p>}
      {rows && groupActivity(rows).map(day => {
        const date = new Date(day[0].event.occurred_at)
        const dateLabel = date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
        return <section className="activity-page__day" key={localDate(date)} aria-label={dateLabel}>
          <h2>{dateLabel}</h2>
          <ul>
            {day.map(row => {
              const { event } = row
              const read = cardRead?.row.key === row.key ? cardRead : null
              const isApplicationRecorded = event.kind === 'application_recorded'
              const application = isApplicationEvent(event) ? applicationStatuses.get(event.event_id) : undefined
              const materials = isApplicationRecorded ? application : undefined
              const cardKey = event.card_key
              const origin = interviewOrigins.get(event.event_id)
              const originKind = origin?.adjusted_revision === undefined ? 'event_recorded' : 'event_adjusted'
              const originSubject = origin && (originKind === 'event_recorded'
                ? `event_recorded:${origin.event_id}`
                : `event_adjusted:${origin.event_id}:${origin.adjusted_revision}`)
              const interview = cardKey && event.kind === originKind && event.subject_key === originSubject ? origin : undefined
              const scheduledAt = interview?.starts_at ? interviewScheduleFormat.format(new Date(interview.starts_at)) : null
              const recordedAt = interview?.recorded_starts_at
                ? interviewScheduleFormat.format(new Date(interview.recorded_starts_at)) : null
              const currentInterviewStatus = interview?.cancelled === undefined ? null : interview.cancelled ? 'Cancelled' : 'Scheduled'
              const applicationId = activityApplicationId(event, application)
              const assessment = materials?.assessment
              const cvVersion = visiblePostingText(materials?.cv_version)
              const coverLetterVersion = visiblePostingText(materials?.cover_letter_version)
              const job = event.card_key ? linkedJobs.get(event.card_key) : undefined
              const missing = (event.card_key && missingMatchCards.has(event.card_key)) ||
                (job?.card_missing ?? (handedOffJob?.cardKey === event.card_key && handedOffJob.missing))
              const jobLabel = missing ? 'Job deleted'
                : job && cardKey !== maskedReturnCardKey ? `Current job: ${job.card_title ?? 'Untitled job'}` : null
              const jobLabelId = jobLabel ? `activity-job-${row.index}` : undefined
              const entryId = `activity-entry-${row.index}`
              const interviewStatusId = currentInterviewStatus && scheduledAt ? `${entryId}-interview-status` : undefined
              return <li key={row.key}>
                <time dateTime={event.occurred_at}>{new Date(event.occurred_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</time>
                <div className="activity-page__entry">
                  <span id={entryId}>{activityLabels[event.kind]}{application && ` · ${applicationStatusLabels[application.status]}`}</span>
                  {jobLabel && <small id={jobLabelId}>{jobLabel}</small>}
                  {interview?.recorded_title && recordedAt && <small>
                    Recorded interview: {interview.recorded_title} · <time dateTime={interview.recorded_starts_at}>{recordedAt}</time>
                    {interview.recorded_cancelled ? ' · Cancelled' : ' · Scheduled'}
                  </small>}
                  {interview?.title && scheduledAt && <>
                    <small>
                      {originKind === 'event_adjusted' || recordedAt ? 'Current interview' : 'Interview'}: {interview.title} · <time dateTime={interview.starts_at}>{scheduledAt}</time>
                      {currentInterviewStatus && ` · ${currentInterviewStatus}`}
                    </small>
                    {interviewStatusId && currentInterviewStatus && <span id={interviewStatusId} hidden>
                      {`Current interview is ${currentInterviewStatus.toLowerCase()}.`}
                    </span>}
                  </>}
                  {cvVersion && <small>CV version: {cvVersion}</small>}
                  {coverLetterVersion && <small>Cover letter version: {coverLetterVersion}</small>}
                </div>
                {event.card_key && !missing && <button type="button" aria-disabled={isLoading || read?.error === null}
                  data-activity-row-key={row.key} data-activity-card-key={event.card_key}
                  aria-describedby={jobLabelId} aria-haspopup="dialog" onClick={e => void handleOpenJob(row, e.currentTarget)}>
                  {read?.error === null ? 'Opening job…' : 'Open job'}
                </button>}
                {applicationId && cardKey && workspaceFile && <button type="button" aria-describedby={jobLabelId ? `${entryId} ${jobLabelId}` : entryId}
                  onClick={() => onOpenOriginalApplication(applicationId, cardKey, workspaceFile)}>
                  Open recorded application
                </button>}
                {interview && cardKey && workspaceFile &&
                  <button type="button" className="activity-page__interview-action" aria-haspopup="dialog"
                    aria-label={interview.title && scheduledAt ? `Open saved interview: ${interview.title} · ${scheduledAt}` : undefined}
                    aria-describedby={[entryId, jobLabelId, interviewStatusId].filter(Boolean).join(' ')}
                    onClick={e => {
                      cancelCardRead()
                      opener.current = e.currentTarget
                      setOpenedInterview({
                        eventId: interview.event_id, applicationId: interview.application_id, cardKey,
                        workspaceFile,
                      })
                    }}>Open saved interview</button>}
                {applicationId && assessment && cardKey && workspaceFile && <div className="activity-page__assessment">
                  <RecordedApplicationAssessment key={`${workspaceFile}:${applicationId}:${assessment.match_id}:${assessment.revision}`}
                    applicationId={applicationId} cardKey={cardKey} appliedOn={materials?.applied_on} assessment={assessment}
                    titleId={jobLabelId ? `${entryId} ${jobLabelId}` : entryId} workspaceFile={workspaceFile}
                    onOpenApplication={() => onOpenOriginalApplication(applicationId, cardKey, workspaceFile)} />
                </div>}
                {read?.error && <p role="alert">{read.error}</p>}
              </li>
            })}
          </ul>
        </section>
      })}
      {openedCard && <PostingCardDetails card={openedCard.card} isReadOnly showSavedMatch onClose={() => {
        setOpenedCard(null)
        restoreOpenerFocus(openedCard.returnedFromMarket)
      }}
        onMatchCardMissing={handleMatchCardMissing}
        onOpenMatchInLibrary={onOpenMatchInLibrary}
        onPlanFollowUp={openedCard.canPlanFollowUp ? onPlanFollowUp : undefined}
        onOpenMarketObservation={missingMatchCards.has(openedCard.card.card_key) ? undefined : handleOpenMarketObservation}
        expectedMatchWorkspaceFile={postingCardEditWorkspace(openedCard.card) ?? undefined}
        expectedMarketWorkspaceFile={postingCardEditWorkspace(openedCard.card) ?? undefined}
        onUpdate={async () => { throw new Error('Edit this job in Card library.') }} />}
      {openedInterview && <SearchResultViewer target={{ kind: 'event', id: openedInterview.eventId }}
        expectedCard={openedInterview.cardKey} expectedInterviewApplication={openedInterview.applicationId}
        expectedWorkspaceFile={openedInterview.workspaceFile}
        closeLabel="Close interview" onClose={() => {
          setOpenedInterview(null)
          restoreOpenerFocus()
        }}
        onOpenApplicationInHome={(applicationId, cardKey) => onOpenOriginalApplication(applicationId, cardKey, openedInterview.workspaceFile)} />}
    </section>
  )
}
