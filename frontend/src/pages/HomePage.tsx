import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { HomeGreeting } from '../components/home/HomeGreeting'
import { HomeIntroduction } from '../components/home/HomeIntroduction'
import { HomeRecordPresentation } from '../components/home/HomeRecordPresentation'
import { HomeRecords } from '../components/home/HomeRecords'
import { HomeActivity } from '../components/home/HomeActivity'
import { HomeMarketBrief } from '../components/home/HomeMarketBrief'
import { getHomeActivity, getHomeOverview, HomeApiError, HomeLibraryChangedError, localDate, overviewWindow } from '../home/api/home'
import type { ApplicationActivityIntent, HomeActivityData, HomeApplicationHistoryReturn, HomeCardIntent, HomeOverview } from '../home/types/home'
import type { MarketCardOrigin } from '../market/observationCardOrigin'
import { isPostingCardResponse } from '../postings/api/postingCardResponse'
import { bindPostingCardEditWorkspace } from '../postings/cardEditWorkspace'
import { rememberProjectedPostingCards } from '../postings/currentPostingCards'
import { getSettings } from '../settings/api/settings'
import type { AppSettings } from '../settings/types/appSettings'
import { useFirstVisitLanguage } from '../firstVisitLanguage'
import { formatDate } from '../presentation'
import { IconRefresh } from '@tabler/icons-react'

type ActivityRequest = 'idle' | 'records' | 'manual'

function homeSummary(data: HomeOverview): string {
  const tasks = data.today.tasks.length
  const events = data.today.events.length
  if (!tasks && !events && !data.your_search.active) return 'A new day for your search. Add a next step when you are ready.'
  return `${tasks} pending ${tasks === 1 ? 'task' : 'tasks'} for today, ${events} scheduled ${events === 1 ? 'event' : 'events'} and ${data.your_search.active} active ${data.your_search.active === 1 ? 'application' : 'applications'}.`
}

export function HomePage({ homeIntent, refreshAnchor, onViewApplicationActivity, applicationHistoryReturn, onOpenMarketBrief,
  onBackToMarketObservation, onOpenMarketObservation, overviewWorkspaceFile, onConfirmOverviewWorkspace, onOpenWeeklyReview, onAddPosting }: {
  homeIntent?: HomeCardIntent; refreshAnchor: HTMLDivElement | null; onViewApplicationActivity: (intent: ApplicationActivityIntent) => void
  applicationHistoryReturn?: HomeApplicationHistoryReturn
  onOpenMarketBrief: (fileSha256: string | null, workspaceFile?: string) => void
  onBackToMarketObservation?: () => void
  onOpenMarketObservation?: (origin: MarketCardOrigin) => void
  overviewWorkspaceFile?: string
  onConfirmOverviewWorkspace: (workspaceFile: string) => void
  onOpenWeeklyReview: (workspaceFile: string, trigger: HTMLButtonElement) => void
  onAddPosting: () => void
}) {
  const { t, language } = useFirstVisitLanguage()
  const workspaceFile = homeIntent?.workspaceFile ?? applicationHistoryReturn?.workspaceFile ?? overviewWorkspaceFile
  const confirmedWorkspace = useRef<string | null | undefined>(workspaceFile ?? (homeIntent || applicationHistoryReturn ? null : undefined))
  const [hasScrolledDiscover, setHasScrolledDiscover] = useState(false)
  const [displayName, setDisplayName] = useState<string | null>(null)
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const [settingsLoadAttempt, setSettingsLoadAttempt] = useState(0)
  const settingsRequest = useRef<Promise<AppSettings> | null>(null)
  const [overview, setOverview] = useState<HomeOverview | null>(null)
  const [overviewError, setOverviewError] = useState<'homeFailed' | 'homeLibrary' | null>(null)
  const [overviewLoading, setOverviewLoading] = useState(true)
  const [overviewGeneration, setOverviewGeneration] = useState(0)
  const searchApplicationReturn = applicationHistoryReturn?.expectedCardKey ? applicationHistoryReturn : undefined
  const [acceptedSearchApplicationReturn, setAcceptedSearchApplicationReturn] = useState<HomeApplicationHistoryReturn>()
  const waitingForSearchApplication = !!searchApplicationReturn && acceptedSearchApplicationReturn !== searchApplicationReturn
  const overviewRetryButton = useRef<HTMLButtonElement>(null)
  const overviewRefreshButton = useRef<HTMLButtonElement>(null)
  const bindOverviewRetry = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return
    overviewRetryButton.current = button
    return () => {
      overviewRetryButton.current = null
      if (document.activeElement !== button) return
      queueMicrotask(() => {
        if (!button.isConnected && document.activeElement === document.body) overviewRefreshButton.current?.focus({ preventScroll: true })
      })
    }
  }, [])
  const [activity, setActivity] = useState<HomeActivityData | null>(null)
  const [activityError, setActivityError] = useState<string | null>(null)
  const [activityRequest, setActivityRequest] = useState<ActivityRequest>('records')
  const active = useRef(false)
  const readGeneration = useRef(0)
  const activityGeneration = useRef(0)
  const overviewRequestPending = useRef(true)
  const currentActivityRequest = useRef<ActivityRequest>('records')
  // Use the device's local time; no profile or server timezone is needed yet.
  const [currentTime, setCurrentTime] = useState(() => new Date())

  useEffect(() => {
    active.current = true
    // Read the clock again so delayed ticks do not accumulate drift.
    const intervalId = window.setInterval(() => setCurrentTime(new Date()), 1_000)
    return () => {
      active.current = false
      readGeneration.current += 1
      activityGeneration.current += 1
      window.clearInterval(intervalId)
    }
  }, [])

  useEffect(() => {
    let isActive = true
    // Reuse the request during Strict Mode replay; clock ticks do not reload settings.
    const request = settingsRequest.current ??= getSettings({ fresh: settingsLoadAttempt !== 0 })
    async function loadDisplayName() {
      try {
        const settings = await request
        if (isActive) setDisplayName(settings.user.display_name)
      } catch (caughtError: unknown) {
        if (isActive) setSettingsError(caughtError instanceof Error
          ? caughtError.message : 'Your display name could not be loaded. Please try again.')
      }
    }
    void loadDisplayName()
    // Ignore late results after leaving Home; this does not cancel the HTTP request.
    return () => { isActive = false }
  }, [settingsLoadAttempt])

  function handleRetrySettings() {
    setSettingsError(null)
    settingsRequest.current = null
    setSettingsLoadAttempt((attempt) => attempt + 1)
  }
  const date = localDate(currentTime)
  const year = currentTime.getFullYear()
  const displayDate = formatDate(date, language)

  const refreshActivity = useCallback(async (year: number, manual = false) => {
    const generation = ++activityGeneration.current
    const request = manual ? 'manual' : 'records'
    currentActivityRequest.current = request
    setActivityRequest(request)
    try {
      const result = await getHomeActivity(year, confirmedWorkspace.current ?? undefined)
      if (active.current && generation === activityGeneration.current) { setActivity(result); setActivityError(null) }
    } catch (caught) {
      if (active.current && generation === activityGeneration.current) setActivityError(caught instanceof HomeApiError ? caught.message : 'Activity could not be loaded. Please retry.')
    } finally {
      if (active.current && generation === activityGeneration.current) {
        currentActivityRequest.current = 'idle'
        setActivityRequest('idle')
      }
    }
  }, [])
  const isCurrentOverview = useCallback((generation: number) => active.current && generation === readGeneration.current, [])
  const refreshRecords = useCallback((manual = false) => {
    const now = new Date()
    const generation = ++readGeneration.current
    overviewRequestPending.current = true
    setOverviewGeneration(generation)
    setOverviewLoading(true)
    async function readOverview() {
      try {
        const { data, workspaceFile: receipt } = await getHomeOverview(overviewWindow(localDate(now)), confirmedWorkspace.current ?? undefined)
        if (isCurrentOverview(generation)) {
          if (confirmedWorkspace.current === null && receipt) {
            throw new HomeApiError('Reopen Home to verify the workspace for these records.')
          }
          if (confirmedWorkspace.current === undefined) {
            confirmedWorkspace.current = receipt
            if (receipt) onConfirmOverviewWorkspace(receipt)
          }
          const recentCards = data.recent_jobs.map(({ card }) => card)
            .filter(card => card.revision !== undefined && isPostingCardResponse(card, card.card_key))
          for (const card of recentCards) bindPostingCardEditWorkspace(card, receipt)
          rememberProjectedPostingCards(recentCards)
          setOverview(data)
          setOverviewError(null)
          setAcceptedSearchApplicationReturn(searchApplicationReturn)
        }
        return data
      } catch (caught) {
        if (isCurrentOverview(generation)) setOverviewError(caught instanceof HomeLibraryChangedError ? 'homeLibrary' : 'homeFailed')
        throw caught
      } finally {
        if (isCurrentOverview(generation)) {
          overviewRequestPending.current = false
          setOverviewLoading(false)
        }
      }
    }
    // Refresh both projections after every confirmed write; an activity failure
    // is shown independently and never turns a confirmed save into a failed one.
    const overviewRead = readOverview()
    const refreshRelatedActivity = () => {
      if (isCurrentOverview(generation)) return refreshActivity(now.getFullYear(), manual)
    }
    const activityRead = confirmedWorkspace.current === undefined
      ? overviewRead.then(refreshRelatedActivity, refreshRelatedActivity)
      : refreshRelatedActivity()
    const result = Promise.all([overviewRead, activityRead]).then(([data]) => data)
    return { generation, result }
  }, [refreshActivity, isCurrentOverview, searchApplicationReturn, onConfirmOverviewWorkspace])
  useEffect(() => {
    // Midnight/date changes reload records; the per-second clock does not.
    void refreshRecords().result.catch(() => {})
  }, [date, refreshRecords])

  useLayoutEffect(() => {
    if (applicationHistoryReturn && (!overview || waitingForSearchApplication) && overviewError && !overviewLoading
      && document.activeElement === document.body) {
      overviewRetryButton.current?.focus()
    }
  }, [applicationHistoryReturn, overview, overviewError, overviewLoading, waitingForSearchApplication])

  const homeLoading = overviewLoading || activityRequest === 'manual'
  const firstVisit = overview?.recent_jobs.length === 0 && !overview.saved_jobs?.length && !homeIntent && !applicationHistoryReturn && !overviewError
  const briefMode = !!overview?.saved_jobs?.length && !homeIntent && !applicationHistoryReturn
  const hasTodayRecords = overview && (overview.today.tasks.length > 0 || overview.today.events.length > 0 || overview.your_search.active > 0)
  const reviewWeek = workspaceFile && overview && <button className="home-page__record-action weekly-review-trigger" type="button" aria-haspopup="dialog"
    onClick={event => onOpenWeeklyReview(workspaceFile, event.currentTarget)}>{t('reviewWeek')}</button>
  function handleRefreshHome() {
    // A record check can be superseded once its overview has settled.
    if (overviewRequestPending.current || currentActivityRequest.current === 'manual') return false
    void refreshRecords(true).result.catch(() => {})
    return true
  }
  function handleRefreshUi() {
    if (handleRefreshHome()) handleRetrySettings()
  }
  function handleRetryActivity() {
    if (currentActivityRequest.current === 'idle') void refreshActivity(new Date().getFullYear(), true)
  }
  const actionFirst = firstVisit || briefMode
  const discover = <section className={firstVisit ? 'home-page__discover home-page__discover--compact' : 'home-page__discover'}
    aria-labelledby={firstVisit ? undefined : 'home-discover-title'} data-scrolled={hasScrolledDiscover}>
    {!firstVisit && <header className="home-page__header">
      <div className="home-page__section-heading">
        <h2 className="home-page__discover-title" id="home-discover-title">{t('discover')}</h2>
      </div>
    </header>}
    <div className="home-page__discover-content home-page__scroll-region" role="region" aria-label={t('discover')} tabIndex={0}
      onScroll={event => setHasScrolledDiscover(event.currentTarget.scrollTop > 0)}>
      <HomeMarketBrief workspaceFile={workspaceFile} onOpenMarketBrief={onOpenMarketBrief} />
    </div>
  </section>

  return (
    <>
      {refreshAnchor && createPortal(<>
        <span className="home-page__visually-hidden" role="status">{overview && overviewLoading ? 'Refreshing records…' : ''}</span>
        <button ref={overviewRefreshButton} className="home-page__refresh" type="button" aria-label="Refresh UI" title="Refresh UI"
          aria-disabled={homeLoading} onClick={handleRefreshUi}><IconRefresh aria-hidden="true" focusable="false" /></button>
      </>, refreshAnchor)}
      <section className="home-page__personal" data-layout={actionFirst ? 'action-first' : undefined} aria-label={t('home')}>
        <div className="home-page__overview home-page__scroll-region" role="region" aria-label="Personal overview" tabIndex={0}>
          <div className="home-page__first-screen">
            <header className="home-page__intro">
              {onBackToMarketObservation && <button className="home-page__market-return" type="button"
                onClick={onBackToMarketObservation}>Back to Market observation</button>}
              <div className="home-page__intro-topline home-page__greeting-line" hidden={firstVisit && !displayName}>
                <time className="home-page__eyebrow" dateTime={date}>{displayDate}</time>
                {!briefMode && reviewWeek}
              </div>
              {(!firstVisit || displayName) && <HomeGreeting hour={currentTime.getHours()} displayName={displayName} />}
              {settingsError && <div className="home-page__settings-feedback"><p role="alert">{settingsError}</p><button className="home-page__settings-retry" type="button" onClick={handleRetrySettings} aria-label="Retry loading your display name">Retry</button></div>}
              {overview && !overview.saved_jobs?.length && (!firstVisit || hasTodayRecords) && <p className="home-page__summary">{homeSummary(overview)}</p>}
            </header>
            {firstVisit && <HomeIntroduction named={Boolean(displayName)} onAddPosting={onAddPosting} />}
            <div className="home-page__record-status" aria-busy={overviewLoading}>
              {overviewError && <div className="home-page__load-error"><p role="alert">{t(overview && overviewError === 'homeFailed' ? 'homePrevious' : overviewError)}</p><button ref={bindOverviewRetry} className="home-page__record-action" type="button" aria-disabled={homeLoading} onClick={handleRefreshHome}>{t('retryHome')}</button></div>}
              {overviewLoading && !overview && <p role="status">{t('loadHome')}</p>}
            </div>
            {overview && <HomeRecordPresentation data={overview} skipIntro={!!homeIntent || !!applicationHistoryReturn}>
              <HomeRecords data={overview} today={date} homeIntent={homeIntent} onViewApplicationActivity={onViewApplicationActivity}
                overviewStatus={overviewLoading ? 'loading' : overviewError ? 'failed' : 'ready'}
                applicationHistoryReturn={waitingForSearchApplication ? undefined : applicationHistoryReturn}
                overviewWorkspaceFile={overviewWorkspaceFile}
                briefActions={briefMode ? reviewWeek : undefined}
                onOpenMarketObservation={onOpenMarketObservation}
                refresh={{ generation: overviewGeneration, isCurrent: isCurrentOverview, start: refreshRecords }} />
            </HomeRecordPresentation>}
          </div>
          <HomeActivity overview={overviewError ? null : overview} activity={activity} error={activityError} loading={activityRequest !== 'idle'} year={year} today={date} retry={handleRetryActivity} />
          {actionFirst && discover}
        </div>
      </section>

      {!actionFirst && discover}
    </>
  )
}
