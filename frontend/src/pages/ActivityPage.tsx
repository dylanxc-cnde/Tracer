import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { RecordedApplicationAssessment } from '../components/home/HomeApplicationAssessment'
import { PostingCardDetails } from '../components/posting-card/details/PostingCardDetails'
import { visiblePostingText } from '../components/posting-card/details/PostingCardFormatters'
import { SearchResultViewer } from '../components/search/SearchResultViewer'
import { useFirstVisitLanguage } from '../firstVisitLanguage'
import { formatApplicationStatus } from '../home/applicationStatuses'
import { getHomeActivityInWindow, localDate } from '../home/api/home'
import type { ActivityApplicationStatus, ActivityEvent, ActivityIntent, ActivityLinkedJob, HomeActivityData } from '../home/types/home'
import type { MarketCardOrigin } from '../market/observationCardOrigin'
import { getPostingCard, MissingPostingCardError, PostingCardEditWorkspaceError } from '../postings/api/postings'
import { postingCardEditWorkspace } from '../postings/cardEditWorkspace'
import { rememberMissingPostingCard } from '../postings/currentPostingCards'
import type { PostingCard } from '../postings/types/postingCard'
import { formatDate, formatDateTime } from '../presentation'
import { ActivityApplicationDetail } from './ActivityApplicationDetail'
import { activityMessage, type ActivityMessage } from './activityMessages'
import './ActivityPage.css'

const activityRanges = [7, 30, 90] as const
type ActivityRange = typeof activityRanges[number]

export type ActivityCardReturn = {
  rowKey: string; cardKey: string; workspaceFile: string | null
  days: ActivityRange; applicationsOnly: boolean; scopeCleared: boolean
}

type MarketReturnStatus = 'finding' | 'opening' | 'continue' | 'retry' | 'legacy' | 'gone' | PostingCardEditWorkspaceError['issue']

function marketReturnNotice(status: MarketReturnStatus | null): ActivityMessage | null {
  switch (status) {
    case 'retry': return 'returnRetry'
    case 'legacy': return 'returnLegacy'
    case 'gone': return 'returnGone'
    case 'workspace-changed': return 'workspaceChanged'
    case 'workspace-unverified': return 'workspaceUnverified'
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
type CardTarget = { key: string; cardKey: string; application: boolean }
type InterviewOrigin = NonNullable<HomeActivityData['interview_origins']>[number]

const detailJobKey = (id: string) => `application:${id}:job`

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

function activityInterview(event: ActivityEvent, origin?: InterviewOrigin) {
  if (!origin || !event.card_key) return undefined
  const kind = origin.adjusted_revision === undefined ? 'event_recorded' : 'event_adjusted'
  const subject = kind === 'event_recorded' ? `${kind}:${origin.event_id}` : `${kind}:${origin.event_id}:${origin.adjusted_revision}`
  return event.kind === kind && event.subject_key === subject ? origin : undefined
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

type ActivityScope = { cardKey: string; title: string | null; missing: boolean; unnamedLabel: 'savedJob' | 'untitledJob' }

function updateScope(scope: ActivityScope | undefined, jobs?: ActivityLinkedJob[]) {
  const job = scope && jobs?.find(item => item.card_key === scope.cardKey)
  if (!scope || !job) return scope
  return {
    ...scope,
    title: job.card_missing ? scope.title : job.card_title,
    missing: job.card_missing,
    unnamedLabel: job.card_missing ? scope.unnamedLabel : 'untitledJob',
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
  const { t, language } = useFirstVisitLanguage()
  const m = (message: ActivityMessage) => activityMessage(language, message)
  const locale = language === 'en' ? 'en-GB' : language
  const applicationId = initialIntent?.kind === 'application' ? initialIntent.returnTo.applicationId : undefined
  const applicationWorkspaceFile = initialIntent?.kind === 'application' ? initialIntent.returnTo.workspaceFile : undefined
  const [handedOffJob, setHandedOffJob] = useState<ActivityScope | undefined>(() => {
    if (!initialIntent) return undefined
    if (initialIntent.kind === 'application') {
      const { cardKey, title, missing } = initialIntent
      return { cardKey, title: marketReturn ? null : title, missing: !marketReturn && missing, unnamedLabel: 'savedJob' }
    }
    const card = initialIntent.card
    return {
      cardKey: card.card_key,
      title: marketReturn ? null : visiblePostingText(card.posting_alias) ?? visiblePostingText(card.posting.identity.position_title?.value),
      missing: false,
      unnamedLabel:  'untitledJob',
    }
  })
  const [scopeCleared, setScopeCleared] = useState(marketReturn?.scopeCleared ?? false)
  const scopedJob = scopeCleared ? undefined : handedOffJob
  const [requestedWindow, setRequestedWindow] = useState(() => activityWindow(marketReturn?.days ?? 30))
  const [snapshot, setSnapshot] = useState<ActivitySnapshot | null>(null)
  const [applicationsOnly, setApplicationsOnly] = useState(marketReturn?.applicationsOnly ?? initialIntent?.kind === 'application')
  const [returnStatus, setReturnStatus] = useState<MarketReturnStatus | null>(marketReturn ? 'finding' : null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<ActivityMessage | null>(null)
  const [cardRead, setCardRead] = useState<{ target: CardTarget; error: ActivityMessage | null } | null>(null)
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
  const linkedJobs = new Map(activity?.linked_jobs?.map(job => [job.card_key, job]))
  const applicationStatuses = new Map(activity?.application_statuses?.map(item => [item.event_id, item]))
  const interviewOrigins = new Map(activity?.interview_origins?.map(item => [item.activity_id, item]))
  const workspaceFile = snapshot?.workspaceFile ?? undefined
  const detail = snapshot?.data.application_detail
  const applicationDetail = detail && scopedJob && detail.application_id === applicationId && detail.card_key === scopedJob.cardKey
    && (!marketReturn?.workspaceFile || marketReturn.workspaceFile === workspaceFile)
    ? detail : null
  const detailJob = applicationDetail && {
    key: detailJobKey(applicationDetail.application_id), cardKey: applicationDetail.card_key, application: true,
  }
  const nextInterview = applicationDetail?.next_interview
  const rows = activity && activityRows(activity.events).filter(({ event }) => {
    if (scopedJob && event.card_key !== scopedJob.cardKey) return false
    if (!applicationDetail) return !applicationsOnly || isApplicationEvent(event)
    if (!isApplicationEvent(event)) return activityInterview(event, interviewOrigins.get(event.event_id))?.application_id === applicationId
    const origin = activityApplicationId(event, applicationStatuses.get(event.event_id))
    return origin === undefined || origin === applicationId
  })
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
  const applicationToRead = useEffectEvent(() => scopeCleared ? undefined : applicationId)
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
          workspaceFile: applicationWorkspaceFile, applicationId: applicationToRead(),
        })
        if (request.signal.aborted) return
        const focused = document.activeElement
        if (focused instanceof HTMLButtonElement && focused.dataset.activityRowKey) {
          const row = activityRows(result.events).find(item => item.key === focused.dataset.activityRowKey)
          const detailButton = applicationId && focused.dataset.activityRowKey === detailJobKey(applicationId)
            && result.application_detail?.application_id === applicationId && !result.application_detail.card_missing
          if (!detailButton && (!row || result.linked_jobs?.some(job => job.card_key === row.event.card_key && job.card_missing))) {
            refreshButton.current?.focus({ preventScroll: true })
          }
        }
        setSnapshot({ window: requestedWindow, data: result, workspaceFile: result.workspaceFile })
        setHandedOffJob(scope => {
          const detail = result.application_detail
          return updateScope(scope, detail?.card_key === scope?.cardKey && detail ? [detail] : result.linked_jobs)
        })
        setMissingMatchCards(current => {
          const restored = result.linked_jobs?.filter(job => !job.card_missing && current.has(job.card_key))
          if (!restored?.length) return current
          const remaining = new Set(current)
          for (const job of restored) remaining.delete(job.card_key)
          return remaining
        })
      } catch (caught) {
        if (!request.signal.aborted) setError(applicationWorkspaceFile && caught instanceof PostingCardEditWorkspaceError
          ? marketReturnNotice(caught.issue) : 'loadFailed')
      } finally {
        if (!request.signal.aborted) setIsLoading(false)
      }
    }

    void loadActivity()
    return () => {
      request.abort()
      if (activityRequest.current === request) activityRequest.current = null
    }
  }, [requestedWindow, applicationWorkspaceFile, applicationId])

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
    if (returnStatus || (only && cardRead && !cardRead.target.application)) cancelCardRead()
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
    if (!applicationDetail) setSnapshot(null)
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
    const target = row ? { key: row.key, cardKey: marketReturn.cardKey, application: isApplicationEvent(row.event) }
      : detailJob?.key === marketReturn.rowKey && detailJob.cardKey === marketReturn.cardKey ? detailJob : null
    const button = target && Array.from(page.current?.querySelectorAll<HTMLButtonElement>('button[data-activity-row-key]') ?? [])
      .find(item => item.dataset.activityRowKey === target.key && item.dataset.activityCardKey === marketReturn.cardKey)
    if (!target || !button) {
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
      void handleOpenJob(target, button, marketReturn.workspaceFile)
    } else {
      setReturnStatus('continue')
    }
  }

  async function handleOpenJob(target: CardTarget, button: HTMLButtonElement, workspaceFile?: string) {
    const { cardKey, key } = target
    if (isLoading || (cardRead?.target.key === key && cardRead.error === null)) return
    cardRequest.current?.abort()
    const request = new AbortController()
    cardRequest.current = request
    opener.current = button
    setCardRead({ target, error: null })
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
        card, rowKey: key, canPlanFollowUp: target.application, returnedFromMarket: workspaceFile !== undefined,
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
        setCardRead({ target, error: missing
          ? 'jobUnavailable'
          : caught instanceof PostingCardEditWorkspaceError
            ? 'jobWorkspaceUnverified'
            : 'jobReadFailed' })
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

  function openInterview(eventId: string, applicationId: string, cardKey: string, workspaceFile: string, button: HTMLButtonElement) {
    cancelCardRead()
    opener.current = button
    setOpenedInterview({ eventId, applicationId, cardKey, workspaceFile })
  }

  const DayHeading = applicationDetail ? 'h3' : 'h2'
  const weekly = workspaceFile && <button type="button" aria-haspopup="dialog"
    onClick={event => onOpenWeeklyReview(workspaceFile, event.currentTarget)}>{m('weekly')}</button>
  const controls = <div className="activity-page__controls">
    <label>{m('range')}
      <select value={requestedWindow.days} onChange={event => handleRangeChange(event.target.value)}>
        {activityRanges.map(days => <option key={days} value={days}>{m('lastDays').replace('{days}', String(days))}</option>)}
      </select>
    </label>
    <button ref={refreshButton} type="button" aria-disabled={isLoading} onClick={handleRefresh}>
      {error ? t('retryActivity') : m('refresh')}
    </button>
  </div>

  return (
    <section ref={page} className={applicationDetail ? 'activity-page activity-page--application' : 'activity-page'} aria-labelledby="activity-page-title">
      <header className="activity-page__header">
        <div className="activity-page__title-actions">
          <h1 ref={heading} tabIndex={-1} id="activity-page-title" className="page-title"
            aria-describedby={scopedJob && !applicationDetail ? 'activity-job-scope' : undefined}>{applicationDetail ? m('applicationDetails') : t('activity')}</h1>
          {!applicationDetail && onReturnToApplications && <button type="button" onClick={onReturnToApplications}>{m('back')}</button>}
          {!applicationDetail && weekly}
        </div>
        {applicationDetail && onReturnToApplications && <button type="button" onClick={onReturnToApplications}>{m('back')}</button>}
        {!applicationDetail && controls}
      </header>
      {applicationDetail && detailJob && <ActivityApplicationDetail detail={applicationDetail} jobActionKey={detailJob.key}
        jobLoading={isLoading || (cardRead?.target.key === detailJob.key && cardRead.error === null)}
        jobError={cardRead?.target.key === detailJob.key ? cardRead.error : null}
        onJob={applicationDetail.card_missing || scopedJob?.missing ? undefined : event => void handleOpenJob(detailJob, event.currentTarget)}
        onInterview={workspaceFile && nextInterview ? event =>
          openInterview(nextInterview.event_id, applicationDetail.application_id, applicationDetail.card_key, workspaceFile, event.currentTarget)
          : undefined} />}
      {scopedJob && detail === null && <p role="status">{m('applicationUnavailable')}</p>}
      {scopedJob && !applicationDetail && <div className="activity-page__scope">
        <p id="activity-job-scope">
          {m('scope')} <strong>{maskedScope ? m('selectedJob') : scopedJob.title ?? m(scopedJob.missing ? 'deletedJob' : scopedJob.unnamedLabel)}</strong>
          {!maskedScope && scopedJob.missing && scopedJob.title && ` · ${m('jobDeleted')}`}
        </p>
        <button type="button" onClick={handleClearScope}>{m(applicationsOnly ? 'clearFilter' : 'viewAll')}</button>
      </div>}
      {!applicationDetail && <label className="activity-page__application-filter">
        <input type="checkbox" checked={applicationsOnly} onChange={event => handleApplicationFilter(event.target.checked)} />
        {m('applicationsOnly')}
      </label>}
      {isLoading && <p role="status">{m('loading')}</p>}
      {error && <p role="alert">{m(error)}{rows && ` ${m('lastLoaded')}`}</p>}
      {!isLoading && interviewProofNeeded && <p role="status">
        {m('verifyInterview')}
      </p>}
      {!isLoading && applicationProofNeeded && <p role="status">
        {m('verifyApplication')}
      </p>}
      {(returnNotice || canRetryReturn || returnStatus === 'continue') && <div className="activity-page__market-return">
        {returnNotice && <p role="alert">{m(returnNotice)}</p>}
        {(canRetryReturn || returnStatus === 'continue') && <button ref={retryReturnButton} type="button"
          onClick={() => handleReturnJob(true)}>{m(canRetryReturn ? 'retryJob' : 'openOriginalJob')}</button>}
      </div>}
      <div className={applicationDetail ? 'activity-detail__panel activity-detail__progress' : undefined}>
      {applicationDetail && <div className="activity-detail__progress-heading">
        <h2>{m('progressHistory')}</h2>
        {controls}
      </div>}
      {rows?.length === 0 && <p>
        {m(applicationsOnly ? (scopedJob ? 'emptyScopedApplications' : 'emptyApplications') : (scopedJob ? 'emptyScoped' : 'empty'))
          .replace('{days}', String(requestedWindow.days))}
      </p>}
      {rows && groupActivity(rows).map(day => {
        const date = new Date(day[0].event.occurred_at)
        const dateLabel = applicationDetail ? formatDate(day[0].event.occurred_at, language)
          : date.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
        return <section className="activity-page__day" key={localDate(date)} aria-label={dateLabel}>
          <DayHeading>{dateLabel}</DayHeading>
          <ul>
            {day.map(row => {
              const { event } = row
              const read = cardRead?.target.key === row.key ? cardRead : null
              const isApplicationRecorded = event.kind === 'application_recorded'
              const application = isApplicationEvent(event) ? applicationStatuses.get(event.event_id) : undefined
              const materials = isApplicationRecorded ? application : undefined
              const cardKey = event.card_key
              const interview = activityInterview(event, interviewOrigins.get(event.event_id))
              const scheduledAt = interview?.starts_at ? formatDateTime(interview.starts_at, language) : null
              const recordedAt = interview?.recorded_starts_at
                ? formatDateTime(interview.recorded_starts_at, language) : null
              const currentInterviewStatus = interview?.cancelled === undefined ? null : interview.cancelled ? 'cancelled' : 'scheduled'
              const applicationId = activityApplicationId(event, application)
              const assessment = materials?.assessment
              const cvVersion = visiblePostingText(materials?.cv_version)
              const coverLetterVersion = visiblePostingText(materials?.cover_letter_version)
              const job = event.card_key ? linkedJobs.get(event.card_key) : undefined
              const missing = (event.card_key && missingMatchCards.has(event.card_key)) ||
                (job?.card_missing ?? (handedOffJob?.cardKey === event.card_key && handedOffJob.missing))
              const jobLabel = missing ? m('jobDeleted')
                : job && cardKey !== maskedReturnCardKey ? `${m('currentJob')} ${job.card_title ?? m('untitledJob')}` : null
              const jobLabelId = jobLabel ? `activity-job-${row.index}` : undefined
              const entryId = `activity-entry-${row.index}`
              const interviewStatusId = currentInterviewStatus && scheduledAt ? `${entryId}-interview-status` : undefined
              const label = applicationDetail && interview ? (event.kind === 'event_adjusted' ? 'interviewChanged' : 'interviewScheduled')
                : applicationDetail && isApplicationRecorded ? 'applicationSubmitted' : event.kind
              const status = application && (!applicationDetail || !isApplicationRecorded) ? formatApplicationStatus(application.status, language) : null
              return <li key={row.key}>
                <time dateTime={event.occurred_at}>{new Date(event.occurred_at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</time>
                <div className="activity-page__entry">
                  <span id={entryId}>{m(label)}{status && ` · ${status}`}</span>
                  {jobLabel && <small id={jobLabelId}>{jobLabel}</small>}
                  {interview?.recorded_title && recordedAt && <small>
                    {m('recordedInterview')} {interview.recorded_title} · <time dateTime={interview.recorded_starts_at}>{recordedAt}</time>
                    {` · ${m(interview.recorded_cancelled ? 'cancelled' : 'scheduled')}`}
                  </small>}
                  {interview?.title && scheduledAt && <>
                    <small>
                      {m(event.kind === 'event_adjusted' || recordedAt ? 'currentInterview' : 'interview')} {interview.title} · <time dateTime={interview.starts_at}>{scheduledAt}</time>
                      {currentInterviewStatus && ` · ${m(currentInterviewStatus)}`}
                    </small>
                    {interviewStatusId && currentInterviewStatus && <span id={interviewStatusId} hidden>
                      {m(currentInterviewStatus === 'cancelled' ? 'currentCancelled' : 'currentScheduled')}
                    </span>}
                  </>}
                  {cvVersion && <small>{m('cv')} {cvVersion}</small>}
                  {coverLetterVersion && <small>{m('letter')} {coverLetterVersion}</small>}
                </div>
                {cardKey && !missing && <button type="button" aria-disabled={isLoading || read?.error === null}
                  data-activity-row-key={row.key} data-activity-card-key={event.card_key}
                  aria-describedby={jobLabelId} aria-haspopup="dialog"
                  onClick={e => void handleOpenJob({ key: row.key, cardKey, application: isApplicationEvent(event) }, e.currentTarget)}>
                  {m(read?.error === null ? 'openingJob' : 'openJob')}
                </button>}
                {applicationId && cardKey && workspaceFile && <button type="button" aria-describedby={jobLabelId ? `${entryId} ${jobLabelId}` : entryId}
                  onClick={() => onOpenOriginalApplication(applicationId, cardKey, workspaceFile)}>
                  {m('openApplication')}
                </button>}
                {interview && cardKey && workspaceFile &&
                  <button type="button" className="activity-page__interview-action" aria-haspopup="dialog"
                    aria-label={interview.title && scheduledAt ? `${m('openInterview')}: ${interview.title} · ${scheduledAt}` : undefined}
                    aria-describedby={[entryId, jobLabelId, interviewStatusId].filter(Boolean).join(' ')}
                    onClick={e => openInterview(interview.event_id, interview.application_id, cardKey, workspaceFile, e.currentTarget)}>{m('openInterview')}</button>}
                {applicationId && assessment && cardKey && workspaceFile && <div className="activity-page__assessment">
                  <RecordedApplicationAssessment key={`${workspaceFile}:${applicationId}:${assessment.match_id}:${assessment.revision}`}
                    applicationId={applicationId} cardKey={cardKey} appliedOn={materials?.applied_on} assessment={assessment}
                    titleId={jobLabelId ? `${entryId} ${jobLabelId}` : entryId} workspaceFile={workspaceFile}
                    onOpenApplication={() => onOpenOriginalApplication(applicationId, cardKey, workspaceFile)} />
                </div>}
                {read?.error && <p role="alert">{m(read.error)}</p>}
              </li>
            })}
          </ul>
        </section>
      })}
      {applicationDetail && <div className="activity-page__controls activity-detail__more">
        <button type="button" onClick={() => {
          handleClearScope()
          setApplicationsOnly(false)
        }}>{m('viewAll')}</button>
        {weekly}
      </div>}
      </div>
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
        closeLabel={m('closeInterview')} onClose={() => {
          setOpenedInterview(null)
          restoreOpenerFocus()
        }}
        onOpenApplicationInHome={(applicationId, cardKey) => onOpenOriginalApplication(applicationId, cardKey, openedInterview.workspaceFile)} />}
    </section>
  )
}
