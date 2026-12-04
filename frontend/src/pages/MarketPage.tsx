import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { PostingCardDetails } from '../components/posting-card/details/PostingCardDetails'
import { MarketEvidenceExplorer } from '../market/MarketEvidenceExplorer'
import { MarketNationalContext } from '../market/MarketNationalContext'
import { MarketSavedDecisions } from '../market/MarketSavedDecisions'
import type { MarketObservationReturn, ObservedPostingReference } from '../market/observationNavigation'
import type { MarketCardOrigin } from '../market/observationCardOrigin'
import { getPostingCard, listPostingCardsInMarket, MissingPostingCardError, PostingCardEditWorkspaceError } from '../postings/api/postings'
import { postingCardEditWorkspace } from '../postings/cardEditWorkspace'
import { preferCurrentPostingCard, rememberMissingPostingCard } from '../postings/currentPostingCards'
import type { PostingCard } from '../postings/types/postingCard'
import { savedCardsWithRoleDomains, savedJobCompany, savedJobDistinctions, savedJobTitle } from './marketJobs'
import type { MarketJobRead } from './marketJobs'
import { MarketRoleDomains } from './MarketRoleDomains'
import { MarketMatchComparison } from './MarketMatchComparison'
import type { MarketMatchComparisonHandle } from './MarketMatchComparison'
import { MarketObservationComparisonControls } from './MarketObservationComparisonControls'
import { MarketWatchlist } from './MarketWatchlist'
import type { MarketWatchlistHandle } from './MarketWatchlist'
import { useJobPageCopy } from './jobPageCopy'
import './MarketPage.css'

type SavedJobs = (
  | { status: 'loading' }
  | { status: 'failed'; workspace?: boolean }
  | { status: 'ready'; cards: PostingCard[] }
) & { workspaceFile?: string }

type DetailScope = 'related' | 'watchlist' | 'role-domains' | 'observation'
type FocusTargets = (HTMLElement | null)[]
type ObservationPosition = { viewport: HTMLElement; openerTop: number }
type ObservationComparison = { card: PostingCard; focusTargets: FocusTargets; position?: ObservationPosition;
  previousReference: string; returnTo?: MarketObservationReturn }
type Comparison = { reference: PostingCard; related: PostingCard; manuallySelected: boolean; referenceDistinction?: string; relatedDistinction?: string }
type DetailProblem = 'jobUnavailable' | 'originalJobFile' | 'jobOpenFailed'
type Detail = (
  | { status: 'loading'; cardKey: string }
  | { status: 'failed'; cardKey: string; problem: DetailProblem; focusTargets?: FocusTargets }
  | { status: 'opened'; card: PostingCard; focusTargets: FocusTargets; observationPosition?: ObservationPosition;
    observationReturn?: MarketObservationReturn }
) & { scope: DetailScope }

function restoreJobFocus(targets: FocusTargets, preventScroll = true) {
  for (const target of targets) {
    if (!target?.isConnected || target.matches(':disabled, [aria-disabled="true"]')) continue
    const disclosure = target.closest('details')
    if (disclosure && !disclosure.open && disclosure.firstElementChild !== target) continue
    target.focus({ preventScroll })
    return target
  }
}

const emptyCards: PostingCard[] = []

export function MarketPage({ onPlanFollowUp, onRecordApplication, onOpenMatchInLibrary, returnTo, briefFileSha256, cardOrigin,
  observationWorkspaceFile, onReviewObservedSource, onOpenMarketObservation, returnAction }: {
  onPlanFollowUp: (card: PostingCard, returnTo?: MarketObservationReturn) => void
  onRecordApplication: (card: PostingCard, returnTo?: MarketObservationReturn) => void
  onOpenMatchInLibrary: (cardKey: string, workspaceFile?: string) => void
  returnTo?: MarketObservationReturn
  briefFileSha256?: string | null
  cardOrigin?: MarketCardOrigin
  observationWorkspaceFile?: string
  onReviewObservedSource: (source: ObservedPostingReference, returnTo: MarketObservationReturn) => void
  onOpenMarketObservation: (origin: MarketCardOrigin) => void
  returnAction?: { kind: 'backActivity' | 'backSavedCard'; onReturn: () => void }
}) {
  const { t, copy } = useJobPageCopy()
  const jobId = copy('jobId')
  const noDetails = copy('noDistinction')
  const [savedJobs, setSavedJobs] = useState<SavedJobs>({ status: 'loading', workspaceFile: observationWorkspaceFile })
  const savedJobsWorkspaceFile = savedJobs.workspaceFile
  const verifiedMarketWorkspace = useRef(observationWorkspaceFile)
  const [listAttempt, setListAttempt] = useState(0)
  const [referenceKey, setReferenceKey] = useState('')
  const [detail, setDetail] = useState<Detail | null>(null)
  const [comparison, setComparison] = useState<Comparison | null>(null)
  const [observationComparison, setObservationComparison] = useState<ObservationComparison | null>(null)
  const [missingCardKeys, setMissingCardKeys] = useState<ReadonlySet<string>>(() => returnTo?.missingCardKeys ?? new Set())
  const confirmedMissingCards = useRef(missingCardKeys)
  const pendingListDetails = useRef<Map<string, PostingCard> | null>(null)
  const comparisonTrigger = useRef<HTMLButtonElement>(null)
  const comparisonActions = useRef<MarketMatchComparisonHandle>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const referenceSelect = useRef<HTMLSelectElement>(null)
  const watchlist = useRef<MarketWatchlistHandle>(null)
  const detailRequest = useRef<{
    cardKey: string; scope: DetailScope; controller: AbortController; disclosure: HTMLDetailsElement | null
  }>(null)

  useEffect(() => {
    const controller = new AbortController()

    async function loadSavedJobs() {
      // Let Strict Mode discard its first setup before issuing a read.
      await Promise.resolve()
      if (controller.signal.aborted) return

      const confirmedDuringList = new Map<string, PostingCard>()
      pendingListDetails.current = confirmedDuringList
      try {
        const expectedFile = observationWorkspaceFile ?? verifiedMarketWorkspace.current
        const { cards, workspaceFile } = await listPostingCardsInMarket(controller.signal, expectedFile)
        if (controller.signal.aborted) return
        if (verifiedMarketWorkspace.current && workspaceFile !== verifiedMarketWorkspace.current) {
          throw new PostingCardEditWorkspaceError(workspaceFile ? 'workspace-changed' : 'workspace-unverified')
        }
        if (workspaceFile && !expectedFile) {
          // Earlier unscoped details cannot establish identity for a now verified list.
          detailRequest.current?.controller.abort()
          detailRequest.current = null
          if (confirmedMissingCards.current.size) {
            confirmedMissingCards.current = new Set()
            setMissingCardKeys(confirmedMissingCards.current)
          }
          setDetail(current => current?.status === 'opened' && postingCardEditWorkspace(current.card) === workspaceFile ? current : null)
        }
        verifiedMarketWorkspace.current = workspaceFile ?? undefined
        // A pending list can predate a detail read accepted while it was loading.
        const reconciled = new Map(cards.map(card => [card.card_key, card]))
        for (const [key, card] of confirmedDuringList) {
          if (workspaceFile && postingCardEditWorkspace(card) !== workspaceFile) continue
          const listed = reconciled.get(key)
          reconciled.set(key, listed ? preferCurrentPostingCard(listed, card) : card)
        }
        for (const key of confirmedMissingCards.current) reconciled.delete(key)
        setSavedJobs({ status: 'ready', cards: [...reconciled.values()], workspaceFile: verifiedMarketWorkspace.current })
      } catch (error) {
        if (!controller.signal.aborted) setSavedJobs({ status: 'failed', workspace: error instanceof PostingCardEditWorkspaceError,
          workspaceFile: verifiedMarketWorkspace.current })
      } finally {
        if (pendingListDetails.current === confirmedDuringList) pendingListDetails.current = null
      }
    }

    void loadSavedJobs()
    return () => controller.abort()
  }, [listAttempt, observationWorkspaceFile])

  useEffect(() => () => detailRequest.current?.controller.abort(), [])

  useLayoutEffect(() => {
    if (detail?.status !== 'failed' || !detail.focusTargets) return
    const active = document.activeElement
    if (active === document.body || active === detail.focusTargets[0]) {
      restoreJobFocus(detail.focusTargets)
    }
  }, [detail])

  function handleRetryList() {
    if (savedJobs.status !== 'failed') return
    heading.current?.focus({ preventScroll: true })
    setSavedJobs({ status: 'loading', workspaceFile: savedJobs.workspaceFile })
    setListAttempt((attempt) => attempt + 1)
  }

  function dismissDetails(scope: DetailScope) {
    if (detailRequest.current?.scope === scope) {
      detailRequest.current.controller.abort()
      detailRequest.current = null
    }
    setDetail((current) => current?.scope === scope ? null : current)
  }

  function handleReferenceChange(cardKey: string) {
    dismissDetails('related')
    comparisonActions.current?.cancelAction()
    setComparison(null)
    setReferenceKey(cardKey)
  }

  function handleCloseComparison() {
    comparisonActions.current?.cancelAction()
    setComparison(null)
    restoreJobFocus([comparisonTrigger.current, referenceSelect.current, heading.current])
  }

  const reconcileSavedJob = useCallback((cardKey: string, updated?: PostingCard) => {
    if (updated) pendingListDetails.current?.set(cardKey, updated)
    else pendingListDetails.current?.delete(cardKey)
    setSavedJobs((current) => {
      if (current.status !== 'ready') return current
      if (updated && current.workspaceFile && postingCardEditWorkspace(updated) !== current.workspaceFile) return current
      const index = current.cards.findIndex((card) => card.card_key === cardKey)
      if (index === -1) return updated ? { ...current, cards: [...current.cards, updated] } : current
      const cards = current.cards.slice()
      if (updated) cards[index] = (cards[index].revision ?? 0) > (updated.revision ?? 0) ? cards[index] : updated
      else cards.splice(index, 1)
      return { ...current, cards }
    })
  }, [])

  const handleMissingCard = useCallback((cardKey: string) => {
    if (!savedJobsWorkspaceFile) rememberMissingPostingCard(cardKey)
    reconcileSavedJob(cardKey)
    watchlist.current?.observeCardIdentity(cardKey, null)
    const next = new Set(confirmedMissingCards.current).add(cardKey)
    confirmedMissingCards.current = next
    setMissingCardKeys(next)
    setReferenceKey(current => current === cardKey ? '' : current)
  }, [savedJobsWorkspaceFile, reconcileSavedJob])

  function discardPendingDetail(disclosure?: HTMLDetailsElement) {
    const current = detailRequest.current
    if (!current || (disclosure && current.disclosure !== disclosure)) return
    current.controller.abort()
    detailRequest.current = null
    setDetail(current => current?.status === 'loading' ? null : current)
  }

  async function handleOpenJob(
    cardKey: string,
    opener: HTMLButtonElement,
    scope: DetailScope,
    groupTrigger: HTMLButtonElement | null = null,
    observationReturn?: MarketObservationReturn,
  ) {
    if (detailRequest.current?.cardKey === cardKey && detailRequest.current.scope === scope) return
    comparisonActions.current?.cancelAction()
    discardPendingDetail()
    const disclosure = opener.closest('details')
    const viewport = scope === 'observation' ? opener.closest('main') : null
    const observationPosition = viewport ? { viewport, openerTop: opener.getBoundingClientRect().top } : undefined
    const request = { cardKey, scope, controller: new AbortController(), disclosure }
    detailRequest.current = request
    setDetail({ status: 'loading', cardKey, scope })
    const focusTargets = [
      opener,
      groupTrigger,
      disclosure?.querySelector<HTMLElement>(':scope > summary') ?? null,
      referenceSelect.current,
      heading.current,
    ]

    function isCurrent() {
      return detailRequest.current === request && !request.controller.signal.aborted && opener.isConnected &&
        !opener.closest('details:not([open])') &&
        (scope !== 'observation' || opener.dataset.cardKey === cardKey)
    }

    try {
      const card = await getPostingCard(cardKey, request.controller.signal, verifiedMarketWorkspace.current)
      if (isCurrent()) {
        reconcileSavedJob(cardKey, card)
        watchlist.current?.observeCardIdentity(cardKey, card)
        setDetail({ status: 'opened', card, focusTargets, scope, observationPosition, observationReturn })
      }
    } catch (error) {
      if (isCurrent()) {
        const missing = error instanceof MissingPostingCardError
        if (missing) handleMissingCard(cardKey)
        setDetail({
          status: 'failed',
          cardKey,
          scope,
          focusTargets: missing && document.activeElement === opener ? focusTargets : undefined,
          problem: missing
            ? 'jobUnavailable'
            : error instanceof PostingCardEditWorkspaceError && savedJobsWorkspaceFile
              ? 'originalJobFile'
              : 'jobOpenFailed',
        })
      }
    } finally {
      if (detailRequest.current === request) {
        detailRequest.current = null
        setDetail((current) => current?.status === 'loading' ? null : current)
      }
    }
  }

  function handleCloseJob() {
    if (detail?.status !== 'opened') return
    setDetail(null)
    restoreJobFocus(detail.focusTargets)
  }

  function handleCompareObservedJob(opened: Extract<Detail, { status: 'opened' }>, card: PostingCard) {
    handleReferenceChange(card.card_key)
    setObservationComparison(current => ({ card, focusTargets: opened.focusTargets, position: opened.observationPosition,
      previousReference: current?.previousReference ?? referenceKey, returnTo: opened.observationReturn }))
    heading.current?.scrollIntoView({ block: 'start' })
    heading.current?.focus({ preventScroll: true })
  }

  function homeReturn(snapshot?: MarketObservationReturn): MarketObservationReturn | undefined {
    if (snapshot) return { ...snapshot, missingCardKeys, recheckBeforeFocus: true }
  }

  function handleBackToObservation() {
    if (!observationComparison) return
    const { card, focusTargets, position, previousReference } = observationComparison
    handleReferenceChange(missingCardKeys.has(previousReference) ? '' : previousReference)
    setObservationComparison(null)
    const [opener, ...fallbacks] = focusTargets
    const target = restoreJobFocus([opener?.dataset.cardKey === card.card_key ? opener : null, ...fallbacks], false)
    if (target && target === opener && position) {
      position.viewport.scrollTop += target.getBoundingClientRect().top - position.openerTop
    }
  }

  const cards = useMemo(() => {
    if (savedJobs.status !== 'ready') return emptyCards
    const confirmed = observationComparison?.card
    if (!confirmed || missingCardKeys.has(confirmed.card_key)) return savedJobs.cards
    const listed = savedJobs.cards.find(card => card.card_key === confirmed.card_key)
    if (!listed) return [...savedJobs.cards, confirmed]
    const current = preferCurrentPostingCard(listed, confirmed)
    return current === listed ? savedJobs.cards : savedJobs.cards.map(card => card === listed ? current : card)
  }, [savedJobs, observationComparison, missingCardKeys])
  const domainCards = useMemo(() => savedCardsWithRoleDomains(cards), [cards])
  const optionDistinctions = useMemo(() => savedJobDistinctions(cards, { jobId, noDetails }), [cards, jobId, noDetails])
  const reference = domainCards.find(({ card }) => card.card_key === referenceKey)
  const referenceTitle = reference
    ? [savedJobTitle(reference.card, copy('unknownPosition')), optionDistinctions.get(referenceKey)].filter(Boolean).join(' · ')
    : null
  const referenceDomains = reference?.domains
  const relatedJobs = referenceDomains?.size ? domainCards.flatMap(({ card, domains }) => {
    if (card.card_key === referenceKey) return []
    const sharedDomains = [...domains]
      .filter(([key]) => referenceDomains.has(key))
      .map(([, label]) => label)
    return sharedDomains.length ? [{ card, sharedDomains }] : []
  }) : []
  const resultDistinctions = savedJobDistinctions(relatedJobs.map(({ card }) => card), { jobId, noDetails })
  const comparedKey = comparison?.related.card_key
  const currentReference = comparison && cards.find(card => card.card_key === comparison.reference.card_key)
  const currentRelated = comparison && cards.find(card => card.card_key === comparison.related.card_key)
  const observedReturn = observationComparison?.returnTo
  const observedPostingId = observedReturn?.observedPostingId
  const decisionObservation = observedReturn && observedReturn.workspaceFile === savedJobsWorkspaceFile && observedPostingId &&
    observedReturn.observation.jobs.some(job => job.source_posting_id === observedPostingId && job.card_key === comparison?.reference.card_key)
    ? { file_sha256: observedReturn.observation.file_sha256, posting_id: observedPostingId,
      observedOn: observedReturn.observation.observed_on, publisher: observedReturn.observation.source.name }
    : undefined
  const detailRead: MarketJobRead | null = detail?.status === 'failed' ? { ...detail, message: copy(detail.problem) }
    : detail?.status === 'loading' ? detail : null
  const missingNotice = detail?.status === 'failed' && detail.problem === 'jobUnavailable' ? copy('jobUnavailable') : null

  function handleCompareJob(card: PostingCard, trigger: HTMLButtonElement, manuallySelected = false) {
    if (!reference) return
    discardPendingDetail()
    comparisonActions.current?.cancelAction()
    comparisonTrigger.current = trigger
    if (comparedKey === card.card_key) comparisonActions.current?.focus()
    setComparison({ reference: reference.card, related: card, manuallySelected,
      referenceDistinction: optionDistinctions.get(referenceKey), relatedDistinction: optionDistinctions.get(card.card_key) })
  }

  let resultStatus: string | undefined
  if (savedJobs.status === 'ready') {
    if (cards.length === 0) resultStatus = copy('relatedEmpty')
    else if (!referenceDomains) resultStatus = copy('chooseReference')
    else if (referenceDomains.size === 0) resultStatus = copy('noDomains')
    else if (relatedJobs.length === 0) resultStatus = copy('noRelated')
  }

  return (
    <div className="market-page">
      <h1 className="page-title">{t('market')}</h1>
      {returnAction && <div className="market-page__return">
        <button className="market-page__action" type="button" onClick={returnAction.onReturn}>{copy(returnAction.kind)}</button>
      </div>}
      <MarketEvidenceExplorer returnTo={returnTo} briefFileSha256={briefFileSha256} cardOrigin={cardOrigin}
        workspaceFile={observationWorkspaceFile ?? savedJobsWorkspaceFile} workspaceReceipt={verifiedMarketWorkspace}
        onReviewSource={(source, snapshot) => {
        comparisonActions.current?.cancelAction()
        discardPendingDetail()
        onReviewObservedSource(source, snapshot)
      }}
        onOpenCard={(cardKey, opener, snapshot) => void handleOpenJob(cardKey, opener, 'observation', null, snapshot)}
        onDismissCard={() => dismissDetails('observation')}
        onDismissTrackingCard={discardPendingDetail}
        missingCardKeys={missingCardKeys}
        cardRead={detail?.scope === 'observation' ? detailRead : null} />
      <MarketNationalContext />
      <MarketWatchlist
        ref={watchlist}
        cards={cards}
        detailRead={detail?.scope === 'watchlist' ? detailRead : null}
        onOpenJob={(cardKey, opener) => void handleOpenJob(cardKey, opener, 'watchlist')}
        onDismiss={() => dismissDetails('watchlist')}
      />
      <section aria-labelledby="market-related-jobs-title">
        <h2 id="market-related-jobs-title" tabIndex={-1} ref={heading}>{copy('relatedJobs')}</h2>
        <p className="market-page__description">{copy('compareDomains')}</p>
        {savedJobs.status === 'loading' && <p role="status">{copy('loadingJobs')}</p>}
        {savedJobs.status === 'failed' && <>
          <p className="market-page__error" role="alert">{copy(savedJobs.workspace ? 'originalJobsFile' : 'jobsReadFailed')}</p>
          <button className="market-page__action" type="button" onClick={handleRetryList}>{copy('retryJobs')}</button>
        </>}
        {cards.length > 0 && <label className="market-page__reference market-page__reference--related">
          {copy('referenceJob')}
          <select ref={referenceSelect} value={referenceKey} onChange={(event) => handleReferenceChange(event.target.value)}>
            <option value="">{copy('chooseSavedJob')}</option>
            {cards.map((card) => <option key={card.card_key} value={card.card_key}>
              {[savedJobTitle(card, copy('unknownPosition')), optionDistinctions.get(card.card_key), savedJobCompany(card, copy('unknownCompany'))].filter(Boolean).join(' · ')}
            </option>)}
          </select>
        </label>}
        {referenceTitle && <p className="market-page__reference-title" aria-hidden="true">{referenceTitle}</p>}
        {resultStatus && <p className="market-page__result-status" role="status">{resultStatus}</p>}
        {observationComparison && <MarketObservationComparisonControls key={`observation:${referenceKey}`}
          cards={cards} referenceKey={reference?.card.card_key} distinctions={optionDistinctions}
          onBack={handleBackToObservation} onCompare={(card, trigger) => handleCompareJob(card, trigger, true)} />}
        {detail?.scope === 'related' && missingNotice && <p className="market-page__error" role="alert">{missingNotice}</p>}
        {relatedJobs.length > 0 && <ul
          key={referenceKey}
          className="market-page__jobs"
          aria-labelledby="market-related-jobs-title"
        >
          {relatedJobs.map(({ card, sharedDomains }) => {
            const title = savedJobTitle(card, copy('unknownPosition'))
            const distinction = resultDistinctions.get(card.card_key)
            const status = detail?.scope === 'related' && detailRead?.cardKey === card.card_key ? detailRead : null
            const isOpening = status?.status === 'loading'
            return <li key={card.card_key} className="market-page__job">
              <div className="market-page__job-copy">
                <h3 id={`market-related-${card.card_key}`}>{title}</h3>
                <p className="market-page__company">{savedJobCompany(card, copy('unknownCompany'))}</p>
                {distinction && <p id={`market-related-context-${card.card_key}`} className="market-page__job-distinction">{distinction}</p>}
                <dl className="market-page__reason">
                  <dt>{copy('sharedDomains')}</dt>
                  <dd>{sharedDomains.join(' · ')}</dd>
                </dl>
              </div>
              <button
                className="market-page__action"
                type="button"
                aria-label={`${copy('viewSaved')}: ${title}${distinction ? ` · ${distinction}` : ''}`}
                aria-haspopup="dialog"
                aria-disabled={isOpening}
                onClick={(event) => void handleOpenJob(card.card_key, event.currentTarget, 'related')}
              >{copy(isOpening ? 'openingCard' : 'viewSaved')}</button>
              <button className="market-page__action" type="button" aria-expanded={comparedKey === card.card_key}
                aria-controls={comparedKey === card.card_key ? 'market-match-comparison' : undefined}
                aria-describedby={`market-related-${card.card_key}${distinction ? ` market-related-context-${card.card_key}` : ''}`}
                onClick={event => handleCompareJob(card, event.currentTarget)}>{copy('compareMatches')}</button>
              {status?.status === 'failed' && <p className="market-page__error" role="alert">{status.message}</p>}
            </li>
          })}
        </ul>}
        {comparison && <MarketMatchComparison key={`${comparison.reference.card_key}:${comparison.related.card_key}`}
          ref={comparisonActions} reference={currentReference ?? comparison.reference} related={currentRelated ?? comparison.related}
          revealOnOpen={Boolean(observationComparison)}
          workspaceFile={savedJobsWorkspaceFile}
          decisionObservation={decisionObservation}
          manuallySelected={comparison.manuallySelected}
          referenceDistinction={currentReference ? optionDistinctions.get(currentReference.card_key) : comparison.referenceDistinction}
          relatedDistinction={currentRelated ? optionDistinctions.get(currentRelated.card_key) : comparison.relatedDistinction}
          missingCardKeys={missingCardKeys} onClose={handleCloseComparison}
          onActionStart={discardPendingDetail} onCardMissing={handleMissingCard}
          onPlanFollowUp={card => onPlanFollowUp(card, homeReturn(observationComparison?.returnTo))}
          onRecordApplication={card => onRecordApplication(card, homeReturn(observationComparison?.returnTo))}
          onOpenMatchInLibrary={onOpenMatchInLibrary} />}
      </section>
      {savedJobsWorkspaceFile && <MarketSavedDecisions key={savedJobsWorkspaceFile} workspace={savedJobsWorkspaceFile} />}
      {savedJobs.status === 'ready' && <MarketRoleDomains
        cards={domainCards}
        detailRead={detail?.scope === 'role-domains' ? detailRead : null}
        missingJobNotice={detail?.scope === 'role-domains' ? missingNotice : null}
        onOpenJob={(cardKey, opener, groupTrigger) => void handleOpenJob(cardKey, opener, 'role-domains', groupTrigger)}
        onDismiss={() => dismissDetails('role-domains')}
      />}
      {detail?.status === 'opened' && <PostingCardDetails
        card={detail.card}
        isReadOnly
        onPlanFollowUp={card => onPlanFollowUp(card, homeReturn(detail.observationReturn))}
        onRecordApplication={card => onRecordApplication(card, homeReturn(detail.observationReturn))}
        onCompareSavedJob={detail.scope === 'observation'
          ? card => handleCompareObservedJob(detail, card) : undefined}
        onSourceCheckObserved={detail.scope === 'watchlist'
          ? (observation) => watchlist.current?.observeSourceCheck(detail.card.card_key, observation)
          : undefined}
        onOpenMarketObservation={detail.scope === 'watchlist' ? onOpenMarketObservation : undefined}
        onClose={handleCloseJob}
        onUpdate={async () => { throw new Error('Edit this job in Card library.') }}
      />}
    </div>
  )
}
