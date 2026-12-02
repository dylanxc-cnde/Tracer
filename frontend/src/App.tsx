import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { IconClock, IconCompass, IconCopy, IconDownload, IconHistory, IconHome, IconSettings, IconUser } from '@tabler/icons-react'
import './App.css'
import { ActivityPage } from './pages/ActivityPage'
import type { ActivityCardReturn } from './pages/ActivityPage'
import { CardLibraryPage } from './pages/CardLibraryPage'
import type { CardLibraryReturn } from './pages/CardLibraryPage'
import { ImportHistoryPage } from './pages/ImportHistoryPage'
import { MarketPage } from './pages/MarketPage'
import { GlobalSearch } from './components/search/GlobalSearch'
import { WeeklyReview } from './components/home/WeeklyReview'
import type { WeeklyReviewSession } from './components/home/WeeklyReview'
import type { ActivityIntent, HomeApplicationHistoryReturn, HomeCardIntent } from './home/types/home'
import type { MarketObservationReturn, ObservedPostingReference } from './market/observationNavigation'
import type { MarketCardOrigin } from './market/observationCardOrigin'
import { postingCardEditWorkspace } from './postings/cardEditWorkspace'
import type { PostingCard } from './postings/types/postingCard'
import { getInitialSettings, readUserAvatar, subscribeUserAvatar } from './settings/api/settings'
import { useProfileSettings } from './settings/useProfileSettings'

const SettingsPage = lazy(() => import('./pages/SettingsPage').then(module => ({ default: module.SettingsPage })))
const HomePage = lazy(() => import('./pages/HomePage').then(module => ({ default: module.HomePage })))
const PostingImportPage = lazy(() => import('./pages/PostingImportPage').then(module => ({ default: module.PostingImportPage })))

type AppPage =
  | 'home'
  | 'market'
  | 'posting-import'
  | 'card-library'
  | 'activity'
  | 'import-history'
  | 'settings'

type AppLocation = {
  page: AppPage; homeIntent?: HomeCardIntent; activityIntent?: ActivityIntent; applicationHistoryReturn?: HomeApplicationHistoryReturn
  homeOverviewWorkspaceFile?: string
  matchReviewCardKey?: string
  matchReviewWorkspaceFile?: string
  libraryCardReturn?: CardLibraryReturn
  activityCardReturn?: ActivityCardReturn
  marketWorkspaceFile?: string
  marketBriefFileSha256?: string | null
  marketCardOrigin?: MarketCardOrigin
  marketSource?: ObservedPostingReference
  marketReturn?: MarketObservationReturn
}

function marketWorkspace(location: AppLocation) {
  return location.activityCardReturn?.workspaceFile ?? location.libraryCardReturn?.workspaceFile
    ?? location.marketWorkspaceFile ?? location.marketReturn?.workspaceFile
}

function homeWorkspace(location: AppLocation) {
  return location.homeIntent?.workspaceFile ?? location.applicationHistoryReturn?.workspaceFile ?? location.homeOverviewWorkspaceFile
}

function marketReturnContext(location: AppLocation) {
  const { marketWorkspaceFile, activityCardReturn, activityIntent, libraryCardReturn } = location
  return { marketWorkspaceFile, activityCardReturn, activityIntent, libraryCardReturn }
}

function App() {
  const [location, setLocation] = useState<AppLocation>({ page: 'posting-import' })
  const [homeActionAnchor, setHomeActionAnchor] = useState<HTMLDivElement | null>(null)
  const [weeklyReview, setWeeklyReview] = useState<{ workspaceFile: string; trigger: HTMLButtonElement; session: WeeklyReviewSession }>()
  const weeklySessions = useRef(new Map<string, WeeklyReviewSession>())
  const profile = useProfileSettings()
  const avatar = useSyncExternalStore(subscribeUserAvatar, readUserAvatar)
  const currentPage = location.page
  const confirmHomeOverviewWorkspace = useCallback((workspaceFile: string) => {
    setLocation(current => current.page === 'home' && !homeWorkspace(current)
      ? { ...current, homeOverviewWorkspaceFile: workspaceFile }
      : current)
  }, [])

  useEffect(() => {
    void getInitialSettings().catch(() => {})
  }, [])

  function navigate(page: AppPage) {
    setLocation((current) => {
      if (current.page === page) return current
      if ((current.page === 'posting-import' || current.page === 'home') && page === 'market' && current.marketReturn) {
        return { page, marketReturn: current.marketReturn, ...marketReturnContext(current) }
      }
      return { page }
    })
  }

  function handleReviewObservedSource(source: ObservedPostingReference, returnTo: MarketObservationReturn) {
    setLocation(current => ({ page: 'posting-import', marketSource: source, marketReturn: returnTo, ...marketReturnContext(current) }))
  }

  function handleOpenMarketBrief(fileSha256: string | null, workspaceFile?: string) {
    setLocation({ page: 'market', marketBriefFileSha256: fileSha256, marketWorkspaceFile: workspaceFile })
  }

  function handleOpenMarketObservation(marketCardOrigin: MarketCardOrigin) {
    setLocation(current => {
      if (current.page !== 'market') return { page: 'market', marketCardOrigin, marketWorkspaceFile: marketCardOrigin.workspaceFile }
      const previous = current.marketCardOrigin
      const sameOrigin = previous?.cardKey === marketCardOrigin.cardKey &&
        previous.postingId === marketCardOrigin.postingId && previous.fileSha256 === marketCardOrigin.fileSha256
      if (sameOrigin && marketWorkspace(current) === marketCardOrigin.workspaceFile) return { ...current, marketCardOrigin }
      return { ...current, marketCardOrigin, marketWorkspaceFile: marketCardOrigin.workspaceFile,
        libraryCardReturn: undefined, activityCardReturn: undefined, activityIntent: undefined }
    })
  }

  function handleOpenMarketFromLibrary(marketCardOrigin: MarketCardOrigin, libraryCardReturn: CardLibraryReturn) {
    setLocation({ page: 'market', marketCardOrigin, libraryCardReturn })
  }

  function handleReturnToSavedCard() {
    setLocation(current => current.page === 'market' && current.libraryCardReturn
      ? { page: 'card-library', libraryCardReturn: current.libraryCardReturn }
      : current)
  }

  function handleOpenMarketFromActivity(marketCardOrigin: MarketCardOrigin, activityCardReturn: ActivityCardReturn) {
    setLocation(current => current.page === 'activity'
      ? { page: 'market', marketCardOrigin, activityCardReturn, activityIntent: current.activityIntent }
      : current)
  }

  function handleReturnToActivity() {
    setLocation(current => current.page === 'market' && current.activityCardReturn
      ? { page: 'activity', activityCardReturn: current.activityCardReturn, activityIntent: current.activityIntent }
      : current)
  }

  function handleDismissMarketSource() {
    setLocation(current => current.page === 'posting-import'
      ? { ...current, marketSource: undefined }
      : current)
  }

  function openHomeCardIntent(homeIntent: HomeCardIntent, marketReturn?: MarketObservationReturn) {
    setLocation(current => {
      const marketFile = current.page === 'market' ? marketWorkspace(current) ?? marketReturn?.workspaceFile : undefined
      const workspaceFile = marketFile ?? postingCardEditWorkspace(homeIntent.card)
      return {
        page: 'home', homeIntent: workspaceFile ? { ...homeIntent, workspaceFile } : homeIntent, marketReturn,
        ...(marketReturn && current.page === 'market' ? marketReturnContext(current) : undefined),
      }
    })
  }

  function handlePlanFollowUp(card: PostingCard, marketReturn?: MarketObservationReturn) {
    openHomeCardIntent({ kind: 'follow-up', card }, marketReturn)
  }

  function handleRecordApplication(card: PostingCard, marketReturn?: MarketObservationReturn) {
    openHomeCardIntent({ kind: 'application', card }, marketReturn)
  }

  function handleOpenActivity(intent: ActivityIntent) {
    setLocation({ page: 'activity', activityIntent: intent })
  }

  function handleOpenMatchInLibrary(cardKey: string, workspaceFile?: string) {
    setLocation({ page: 'card-library', matchReviewCardKey: cardKey, matchReviewWorkspaceFile: workspaceFile })
  }

  function handleReturnToApplications() {
    if (location.activityIntent?.kind === 'application') {
      setLocation({ page: 'home', applicationHistoryReturn: location.activityIntent.returnTo })
    }
  }

  function handleOpenOriginalApplication(applicationId: string, expectedCardKey?: string, workspaceFile?: string) {
    setLocation(current => {
      const currentWorkspace = homeWorkspace(current)
      return {
        ...(current.page === 'home' && (!currentWorkspace || currentWorkspace === workspaceFile) ? current : undefined),
        page: 'home',
        applicationHistoryReturn: { applicationId, versionFilter: '', dateRange: 'all', statusFilter: 'all', expectedCardKey, workspaceFile },
      }
    })
  }

  function handleOpenWeeklyReview(workspaceFile: string, trigger: HTMLButtonElement) {
    let session = weeklySessions.current.get(workspaceFile)
    if (!session) {
      session = { drafts: new Map(), attempts: new Map() }
      weeklySessions.current.set(workspaceFile, session)
    }
    setWeeklyReview({ workspaceFile, trigger, session })
  }

  function handleCloseWeeklyReview() {
    const trigger = weeklyReview?.trigger
    setWeeklyReview(undefined)
    requestAnimationFrame(() => trigger?.focus({ preventScroll: true }))
  }

  return (
    <div className="app-shell">
      <header className="app-shell__topbar">
        <p className="app-shell__brand">Tracer</p>

        <GlobalSearch initialWorkspaceFile={currentPage === 'home' ? homeWorkspace(location) : undefined}
          onGoHome={() => navigate('home')} onOpenApplicationInHome={handleOpenOriginalApplication}
          onOpenMarketObservation={handleOpenMarketObservation} />

        <div className="app-shell__topbar-actions">
          <div ref={setHomeActionAnchor} className="app-shell__home-actions" />
          <span className="app-shell__avatar" role="img" aria-label="Profile avatar">
            {avatar ? <bdi>{avatar}</bdi> : <IconUser aria-hidden="true" focusable="false" />}
          </span>
        </div>
      </header>

      <nav className="app-shell__navigation" aria-label="Main navigation">
        <button
          className="app-shell__navigation-button"
          type="button"
          onClick={() => navigate('home')}
          aria-current={currentPage === 'home' ? 'page' : undefined}
        >
          <IconHome aria-hidden="true" focusable="false" />
          <span className="app-shell__navigation-label">Home</span>
        </button>

        <button
          className="app-shell__navigation-button"
          type="button"
          onClick={() => navigate('market')}
          aria-current={currentPage === 'market' ? 'page' : undefined}
        >
          <IconCompass aria-hidden="true" focusable="false" />
          <span className="app-shell__navigation-label">Market</span>
        </button>

        <button
          className="app-shell__navigation-button"
          type="button"
          onClick={() => navigate('card-library')}
          aria-current={currentPage === 'card-library' ? 'page' : undefined}
        >
          <IconCopy aria-hidden="true" focusable="false" />
          <span className="app-shell__navigation-label">Card library</span>
        </button>

        <button
          className="app-shell__navigation-button"
          type="button"
          onClick={() => navigate('posting-import')}
          aria-current={currentPage === 'posting-import' ? 'page' : undefined}
        >
          <IconDownload aria-hidden="true" focusable="false" />
          <span className="app-shell__navigation-label">Import posting</span>
        </button>

        <button
          className="app-shell__navigation-button"
          type="button"
          onClick={() => navigate('activity')}
          aria-current={currentPage === 'activity' ? 'page' : undefined}
        >
          <IconClock aria-hidden="true" focusable="false" />
          <span className="app-shell__navigation-label">Activity</span>
        </button>

        <button
          className="app-shell__navigation-button"
          type="button"
          onClick={() => navigate('import-history')}
          aria-current={currentPage === 'import-history' ? 'page' : undefined}
        >
          <IconHistory aria-hidden="true" focusable="false" />
          <span className="app-shell__navigation-label">Import history</span>
        </button>

        <button
          className="app-shell__navigation-button app-shell__navigation-button--settings"
          type="button"
          onClick={() => navigate('settings')}
          aria-current={currentPage === 'settings' ? 'page' : undefined}
        >
          <IconSettings aria-hidden="true" focusable="false" />
          <span className="app-shell__navigation-label">Settings</span>
        </button>
      </nav>

      {/* Recreate only the page container so its scroll position starts at the top. */}
      <main key={currentPage} className={`app-shell__content app-shell__content--${currentPage}`}>
        {currentPage === 'home' && <Suspense fallback={<p role="status">Loading Home…</p>}>
          <HomePage key={location.homeOverviewWorkspaceFile ? undefined : homeWorkspace(location)} homeIntent={location.homeIntent}
            refreshAnchor={homeActionAnchor} onViewApplicationActivity={handleOpenActivity}
            applicationHistoryReturn={location.applicationHistoryReturn} onOpenMarketBrief={handleOpenMarketBrief}
            overviewWorkspaceFile={location.homeOverviewWorkspaceFile} onConfirmOverviewWorkspace={confirmHomeOverviewWorkspace}
            onOpenWeeklyReview={handleOpenWeeklyReview}
            onBackToMarketObservation={location.marketReturn ? () => navigate('market') : undefined}
            onOpenMarketObservation={handleOpenMarketObservation} />
        </Suspense>}
        {currentPage === 'market' && <MarketPage key={marketWorkspace(location)}
          onPlanFollowUp={handlePlanFollowUp} onRecordApplication={handleRecordApplication}
          returnTo={location.marketReturn} briefFileSha256={location.marketBriefFileSha256} cardOrigin={location.marketCardOrigin}
          observationWorkspaceFile={marketWorkspace(location)}
          onOpenMatchInLibrary={handleOpenMatchInLibrary} onReviewObservedSource={handleReviewObservedSource}
          onOpenMarketObservation={handleOpenMarketObservation}
          returnAction={location.activityCardReturn ? { label: 'Back to Activity', onReturn: handleReturnToActivity }
            : location.libraryCardReturn ? { label: 'Back to saved Card', onReturn: handleReturnToSavedCard } : undefined} />}
        {currentPage === 'posting-import' && <Suspense fallback={<p role="status">Loading import…</p>}>
          <PostingImportPage marketSource={location.marketSource}
            onDismissMarketSource={handleDismissMarketSource} onBackToMarket={location.marketReturn ? () => navigate('market') : undefined} />
        </Suspense>}
        {currentPage === 'card-library' && (
          <CardLibraryPage
            matchReviewCardKey={location.matchReviewCardKey}
            matchReviewWorkspaceFile={location.matchReviewWorkspaceFile}
            marketReturn={location.libraryCardReturn}
            onPlanFollowUp={handlePlanFollowUp}
            onRecordApplication={handleRecordApplication}
            onViewActivity={card => handleOpenActivity({ kind: 'job', card })}
            onOpenMarketObservation={handleOpenMarketFromLibrary}
          />
        )}
        {currentPage === 'activity' && <ActivityPage initialIntent={location.activityIntent} onPlanFollowUp={handlePlanFollowUp}
          marketReturn={location.activityCardReturn} onOpenMarketObservation={handleOpenMarketFromActivity}
          onOpenMatchInLibrary={handleOpenMatchInLibrary}
          onOpenOriginalApplication={handleOpenOriginalApplication}
          onOpenWeeklyReview={handleOpenWeeklyReview}
          onReturnToApplications={location.activityIntent?.kind === 'application' ? handleReturnToApplications : undefined} />}
        {currentPage === 'import-history' && <ImportHistoryPage />}
        {currentPage === 'settings' && <Suspense fallback={<p role="status">Loading settings…</p>}><SettingsPage profile={profile} /></Suspense>}
      </main>
      {weeklyReview && <WeeklyReview key={weeklyReview.workspaceFile} workspaceFile={weeklyReview.workspaceFile}
        session={weeklyReview.session}
        onClose={handleCloseWeeklyReview}
        onOpenApplication={(applicationId, cardKey, workspaceFile) => {
          setWeeklyReview(undefined)
          handleOpenOriginalApplication(applicationId, cardKey, workspaceFile)
        }} />}
    </div>
  )
}

export default App
