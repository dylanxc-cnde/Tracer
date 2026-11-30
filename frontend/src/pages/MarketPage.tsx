import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { PostingCardDetails } from '../components/posting-card/details/PostingCardDetails'
import { MarketEvidenceExplorer } from '../market/MarketEvidenceExplorer'
import { MarketNationalContext } from '../market/MarketNationalContext'
import type { MarketObservationReturn, ObservedPostingReference } from '../market/observationNavigation'
import { getPostingCard, listPostingCards, MissingPostingCardError } from '../postings/api/postings'
import { preferCurrentPostingCard, rememberMissingPostingCard } from '../postings/currentPostingCards'
import type { PostingCard } from '../postings/types/postingCard'
import { savedCardsWithRoleDomains, savedJobCompany, savedJobDistinctions, savedJobTitle } from './marketJobs'
import type { MarketJobRead } from './marketJobs'
import { MarketRoleDomains } from './MarketRoleDomains'
import { MarketMatchComparison } from './MarketMatchComparison'
import type { MarketMatchComparisonHandle } from './MarketMatchComparison'
import { MarketWatchlist } from './MarketWatchlist'
import type { MarketWatchlistHandle } from './MarketWatchlist'
import './MarketPage.css'

type SavedJobs =
  | { status: 'loading' | 'failed' }
  | { status: 'ready'; cards: PostingCard[] }

type DetailScope = 'related' | 'watchlist' | 'role-domains' | 'observation'
type FocusTargets = (HTMLElement | null)[]
type Comparison = { reference: PostingCard; related: PostingCard; referenceDistinction?: string; relatedDistinction?: string }
type Detail = (
  | (MarketJobRead & { missing?: boolean; focusTargets?: FocusTargets })
  | { status: 'opened'; card: PostingCard; focusTargets: FocusTargets }
) & { scope: DetailScope }

function restoreJobFocus(targets: FocusTargets) {
  for (const target of targets) {
    if (!target?.isConnected || target.matches(':disabled, [aria-disabled="true"]')) continue
    const disclosure = target.closest('details')
    if (disclosure && !disclosure.open && disclosure.firstElementChild !== target) continue
    target.focus({ preventScroll: true })
    return
  }
}

const emptyCards: PostingCard[] = []

export function MarketPage({ onPlanFollowUp, onRecordApplication, onOpenMatchInLibrary, returnTo, onReviewObservedSource }: {
  onPlanFollowUp: (card: PostingCard) => void
  onRecordApplication: (card: PostingCard) => void
  onOpenMatchInLibrary: (cardKey: string) => void
  returnTo?: MarketObservationReturn
  onReviewObservedSource: (source: ObservedPostingReference, returnTo: MarketObservationReturn) => void
}) {
  const [savedJobs, setSavedJobs] = useState<SavedJobs>({ status: 'loading' })
  const [listAttempt, setListAttempt] = useState(0)
  const [referenceKey, setReferenceKey] = useState('')
  const [detail, setDetail] = useState<Detail | null>(null)
  const [comparison, setComparison] = useState<Comparison | null>(null)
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
    let active = true

    async function loadSavedJobs() {
      // Let Strict Mode discard its first setup before issuing a read.
      await Promise.resolve()
      if (!active) return

      const confirmedDuringList = new Map<string, PostingCard>()
      pendingListDetails.current = confirmedDuringList
      try {
        const cards = await listPostingCards()
        if (!active) return
        // A pending list can predate a detail read accepted while it was loading.
        const reconciled = new Map(cards.map(card => [card.card_key, card]))
        for (const [key, card] of confirmedDuringList) {
          const listed = reconciled.get(key)
          reconciled.set(key, listed ? preferCurrentPostingCard(listed, card) : card)
        }
        for (const key of confirmedMissingCards.current) reconciled.delete(key)
        setSavedJobs({ status: 'ready', cards: [...reconciled.values()] })
      } catch {
        if (active) setSavedJobs({ status: 'failed' })
      } finally {
        if (pendingListDetails.current === confirmedDuringList) pendingListDetails.current = null
      }
    }

    void loadSavedJobs()
    return () => { active = false }
  }, [listAttempt])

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
    setSavedJobs({ status: 'loading' })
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
      const index = current.cards.findIndex((card) => card.card_key === cardKey)
      if (index === -1) return updated ? { status: 'ready', cards: [...current.cards, updated] } : current
      const cards = current.cards.slice()
      if (updated) cards[index] = (cards[index].revision ?? 0) > (updated.revision ?? 0) ? cards[index] : updated
      else cards.splice(index, 1)
      return { status: 'ready', cards }
    })
  }, [])

  const handleMissingCard = useCallback((cardKey: string) => {
    rememberMissingPostingCard(cardKey)
    reconcileSavedJob(cardKey)
    watchlist.current?.observeCardIdentity(cardKey, null)
    const next = new Set(confirmedMissingCards.current).add(cardKey)
    confirmedMissingCards.current = next
    setMissingCardKeys(next)
    setReferenceKey(current => current === cardKey ? '' : current)
  }, [reconcileSavedJob])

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
  ) {
    if (detailRequest.current?.cardKey === cardKey && detailRequest.current.scope === scope) return
    comparisonActions.current?.cancelAction()
    discardPendingDetail()
    const disclosure = opener.closest('details')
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
      const card = await getPostingCard(cardKey, request.controller.signal)
      if (isCurrent()) {
        reconcileSavedJob(cardKey, card)
        watchlist.current?.observeCardIdentity(cardKey, card)
        setDetail({ status: 'opened', card, focusTargets, scope })
      }
    } catch (error) {
      if (isCurrent()) {
        const missing = error instanceof MissingPostingCardError
        if (missing) handleMissingCard(cardKey)
        setDetail({
          status: 'failed',
          cardKey,
          scope,
          missing,
          focusTargets: missing && document.activeElement === opener ? focusTargets : undefined,
          message: missing
            ? 'This saved job is no longer available.'
            : 'Could not open the saved job. Try again.',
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

  const cards = savedJobs.status === 'ready' ? savedJobs.cards : emptyCards
  const domainCards = useMemo(() => savedCardsWithRoleDomains(cards), [cards])
  const optionDistinctions = useMemo(() => savedJobDistinctions(cards), [cards])
  const reference = domainCards.find(({ card }) => card.card_key === referenceKey)
  const referenceTitle = reference
    ? [savedJobTitle(reference.card), optionDistinctions.get(referenceKey)].filter(Boolean).join(' · ')
    : null
  const referenceDomains = reference?.domains
  const relatedJobs = referenceDomains?.size ? domainCards.flatMap(({ card, domains }) => {
    if (card.card_key === referenceKey) return []
    const sharedDomains = [...domains]
      .filter(([key]) => referenceDomains.has(key))
      .map(([, label]) => label)
    return sharedDomains.length ? [{ card, sharedDomains }] : []
  }) : []
  const resultDistinctions = savedJobDistinctions(relatedJobs.map(({ card }) => card))
  const comparedKey = comparison?.related.card_key
  const currentReference = comparison && cards.find(card => card.card_key === comparison.reference.card_key)
  const currentRelated = comparison && cards.find(card => card.card_key === comparison.related.card_key)
  const missingNotice = detail?.status === 'failed' && detail.missing ? detail.message : null

  let resultStatus: string | undefined
  if (savedJobs.status === 'ready') {
    if (cards.length === 0) resultStatus = 'No saved jobs yet.'
    else if (!referenceDomains) resultStatus = 'Choose a reference saved job to see related saved jobs.'
    else if (referenceDomains.size === 0) resultStatus = 'This saved job has no recorded role domains.'
    else if (relatedJobs.length === 0) resultStatus = 'No other saved jobs share a role domain.'
  }

  return (
    <div className="market-page">
      <h1 className="page-title">Market</h1>
      <MarketEvidenceExplorer returnTo={returnTo} onReviewSource={(source, snapshot) => {
        comparisonActions.current?.cancelAction()
        discardPendingDetail()
        onReviewObservedSource(source, snapshot)
      }}
        onOpenCard={(cardKey, opener) => void handleOpenJob(cardKey, opener, 'observation')}
        onDismissCard={() => dismissDetails('observation')}
        onDismissTrackingCard={discardPendingDetail}
        missingCardKeys={missingCardKeys}
        cardRead={detail?.scope === 'observation' && detail.status !== 'opened' ? detail : null} />
      <MarketNationalContext />
      <MarketWatchlist
        ref={watchlist}
        cards={cards}
        detailRead={detail?.scope === 'watchlist' && detail.status !== 'opened' ? detail : null}
        onOpenJob={(cardKey, opener) => void handleOpenJob(cardKey, opener, 'watchlist')}
        onDismiss={() => dismissDetails('watchlist')}
      />
      <section aria-labelledby="market-related-jobs-title">
        <h2 id="market-related-jobs-title" tabIndex={-1} ref={heading}>Related saved jobs</h2>
        <p className="market-page__description">Compare role domains recorded in your saved Cards.</p>
        {savedJobs.status === 'loading' && <p role="status">Loading saved jobs…</p>}
        {savedJobs.status === 'failed' && <>
          <p className="market-page__error" role="alert">Could not load saved jobs.</p>
          <button className="market-page__action" type="button" onClick={handleRetryList}>Retry loading saved jobs</button>
        </>}
        {cards.length > 0 && <label className="market-page__reference market-page__reference--related">
          Reference saved job
          <select ref={referenceSelect} value={referenceKey} onChange={(event) => handleReferenceChange(event.target.value)}>
            <option value="">Choose a saved job</option>
            {cards.map((card) => <option key={card.card_key} value={card.card_key}>
              {[savedJobTitle(card), optionDistinctions.get(card.card_key), savedJobCompany(card)].filter(Boolean).join(' · ')}
            </option>)}
          </select>
        </label>}
        {referenceTitle && <p className="market-page__reference-title" aria-hidden="true">{referenceTitle}</p>}
        {resultStatus && <p className="market-page__result-status" role="status">{resultStatus}</p>}
        {detail?.scope === 'related' && missingNotice && <p className="market-page__error" role="alert">{missingNotice}</p>}
        {relatedJobs.length > 0 && <ul
          key={referenceKey}
          className="market-page__jobs"
          aria-labelledby="market-related-jobs-title"
        >
          {relatedJobs.map(({ card, sharedDomains }) => {
            const title = savedJobTitle(card)
            const distinction = resultDistinctions.get(card.card_key)
            const status = detail?.scope === 'related' && detail.status !== 'opened' && detail.cardKey === card.card_key ? detail : null
            const isOpening = status?.status === 'loading'
            return <li key={card.card_key} className="market-page__job">
              <div className="market-page__job-copy">
                <h3 id={`market-related-${card.card_key}`}>{title}</h3>
                <p className="market-page__company">{savedJobCompany(card)}</p>
                {distinction && <p id={`market-related-context-${card.card_key}`} className="market-page__job-distinction">{distinction}</p>}
                <dl className="market-page__reason">
                  <dt>Shared role domains</dt>
                  <dd>{sharedDomains.join(' · ')}</dd>
                </dl>
              </div>
              <button
                className="market-page__action"
                type="button"
                aria-label={distinction ? `View saved job: ${title} · ${distinction}` : `View saved job: ${title}`}
                aria-haspopup="dialog"
                aria-disabled={isOpening}
                onClick={(event) => void handleOpenJob(card.card_key, event.currentTarget, 'related')}
              >{isOpening ? 'Opening…' : 'View saved job'}</button>
              <button className="market-page__action" type="button" aria-expanded={comparedKey === card.card_key}
                aria-controls={comparedKey === card.card_key ? 'market-match-comparison' : undefined}
                aria-describedby={`market-related-${card.card_key}${distinction ? ` market-related-context-${card.card_key}` : ''}`}
                ref={comparedKey === card.card_key ? comparisonTrigger : undefined}
                onClick={() => {
                  if (!reference) return
                  discardPendingDetail()
                  comparisonActions.current?.cancelAction()
                  if (comparedKey === card.card_key) comparisonActions.current?.focus()
                  else setComparison({ reference: reference.card, related: card,
                    referenceDistinction: optionDistinctions.get(referenceKey), relatedDistinction: optionDistinctions.get(card.card_key) })
                }}>Compare saved matches</button>
              {status?.status === 'failed' && <p className="market-page__error" role="alert">{status.message}</p>}
            </li>
          })}
        </ul>}
        {comparison && <MarketMatchComparison key={`${comparison.reference.card_key}:${comparison.related.card_key}`}
          ref={comparisonActions} reference={currentReference ?? comparison.reference} related={currentRelated ?? comparison.related}
          referenceDistinction={currentReference ? optionDistinctions.get(currentReference.card_key) : comparison.referenceDistinction}
          relatedDistinction={currentRelated ? optionDistinctions.get(currentRelated.card_key) : comparison.relatedDistinction}
          missingCardKeys={missingCardKeys} onClose={handleCloseComparison}
          onActionStart={discardPendingDetail} onCardMissing={handleMissingCard}
          onPlanFollowUp={onPlanFollowUp} onRecordApplication={onRecordApplication} onOpenMatchInLibrary={onOpenMatchInLibrary} />}
      </section>
      {savedJobs.status === 'ready' && <MarketRoleDomains
        cards={domainCards}
        detailRead={detail?.scope === 'role-domains' && detail.status !== 'opened' ? detail : null}
        missingJobNotice={detail?.scope === 'role-domains' ? missingNotice : null}
        onOpenJob={(cardKey, opener, groupTrigger) => void handleOpenJob(cardKey, opener, 'role-domains', groupTrigger)}
        onDismiss={() => dismissDetails('role-domains')}
      />}
      {detail?.status === 'opened' && <PostingCardDetails
        card={detail.card}
        isReadOnly
        onPlanFollowUp={onPlanFollowUp}
        onRecordApplication={onRecordApplication}
        onSourceCheckObserved={detail.scope === 'watchlist'
          ? (observation) => watchlist.current?.observeSourceCheck(detail.card.card_key, observation)
          : undefined}
        onClose={handleCloseJob}
        onUpdate={async () => { throw new Error('Edit this job in Card library.') }}
      />}
    </div>
  )
}
