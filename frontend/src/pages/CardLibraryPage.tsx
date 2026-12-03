import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { IconCopy, IconRefresh } from '@tabler/icons-react'
import { CardLibrary } from '../components/card-library/CardLibrary'
import {
  deletePostingCardInWorkspace,
  getPostingCard,
  listPostingCardsInLibrary,
  MissingPostingCardError,
  PostingCardEditWorkspaceError,
  PostingCardRevisionConflictError,
  updatePostingCard,
  getOriginalPostingCard,
} from '../postings/api/postings'
import { postingCardEditWorkspace } from '../postings/cardEditWorkspace'
import { preferCurrentPostingCard, rememberMissingPostingCard } from '../postings/currentPostingCards'
import { usePostingImportSession } from '../postings/context/usePostingImportSession'
import type {
  PostingCard,
  UpdatePostingCardRequest,
  PostingCardUpdateExpectations,
} from '../postings/types/postingCard'
import { PostingCardDetails } from '../components/posting-card/details/PostingCardDetails'
import type { MarketCardOrigin } from '../market/observationCardOrigin'
import { useJobPageCopy } from './jobPageCopy'
import './CardLibraryPage.css'

type DetailRequest = { cardKey: string; controller?: AbortController }
type HandoffStatus = 'retry' | 'missing' | 'continue' | PostingCardEditWorkspaceError['issue']
type RefreshChange = { workspaceFile: string | null; card: PostingCard | null }
const libraryReadFailed = Symbol('saved jobs read failed')

export type CardLibraryReturn = { cardKey: string; workspaceFile: string | null; confirmedCards?: PostingCard[] }

function marketReturnMessage(status: HandoffStatus | null) {
  switch (status) {
    case 'retry': return 'Could not open the saved Card. Try again.'
    case 'missing': return 'This saved Card is no longer available.'
    case 'workspace-changed': return 'The local workspace changed. Reopen the original workspace and try again.'
    case 'workspace-unverified': return 'Could not verify the original workspace. Try again.'
    default: return null
  }
}

function libraryError(error: Error) {
  if (error instanceof PostingCardRevisionConflictError) {
    return 'The saved Card changed. Refresh Card library and review it before deleting.'
  }
  return (error instanceof PostingCardEditWorkspaceError && marketReturnMessage(error.issue)) || error.message
}

type CardLibraryPageProps = {
  matchReviewCardKey?: string
  matchReviewWorkspaceFile?: string
  marketReturn?: CardLibraryReturn
  onPlanFollowUp: (card: PostingCard) => void
  onRecordApplication: (card: PostingCard) => void
  onViewActivity: (card: PostingCard) => void
  onOpenMarketObservation: (origin: MarketCardOrigin, returnTo: CardLibraryReturn) => void
}

export function CardLibraryPage({
  matchReviewCardKey, matchReviewWorkspaceFile, marketReturn, onPlanFollowUp, onRecordApplication, onViewActivity, onOpenMarketObservation,
}: CardLibraryPageProps) {
  const { language, t, copy } = useJobPageCopy()
  const { syncPostingCardDeletion, syncPostingCardUpdate } =
    usePostingImportSession()
  const [cards, setCards] = useState<PostingCard[]>([])
  const [isLoadingCards, setIsLoadingCards] = useState(true)
  const [hasLoadedCards, setHasLoadedCards] = useState(false)
  const [deletingCardKeys, setDeletingCardKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [error, setError] = useState<string | typeof libraryReadFailed | null>(null)
  const [openedCard, setOpenedCard] = useState<PostingCard | null>(null)
  const [isShowingOriginal, setIsShowingOriginal] = useState(false)
  const [openMatchInitially, setOpenMatchInitially] = useState(false)
  const [handoffStatus, setHandoffStatus] = useState<HandoffStatus | null>(null)
  const [openedFromMarket, setOpenedFromMarket] = useState(false)
  const [matchCardMissing, setMatchCardMissing] = useState(false)
  const [openingCardKey, setOpeningCardKey] = useState<string | null>(null)
  const handoffWorkspaceFile = marketReturn ? marketReturn.workspaceFile ?? undefined : matchReviewWorkspaceFile
  const initialCardsRequest = useRef<{
    workspaceFile?: string
    request: ReturnType<typeof listPostingCardsInLibrary>
  } | null>(null)
  const pendingDetail = useRef<DetailRequest | null>(null)
  const pendingRefresh = useRef<Map<string, RefreshChange> | null>(null)
  const currentLibraryFile = useRef<string | null>(null)
  const listRegion = useRef<HTMLDivElement>(null)
  const currentOpener = useRef<HTMLButtonElement>(null)
  const returnAction = useRef<HTMLButtonElement>(null)

  const openInitialHandoff = useEffectEvent(() => {
    if (marketReturn) void handleOpenCard(marketReturn.cardKey, null, listRegion.current, marketReturn)
    else if (matchReviewCardKey) void handleOpenCard(matchReviewCardKey, null)
  })

  useLayoutEffect(() => {
    if (matchReviewCardKey || marketReturn) listRegion.current?.focus({ preventScroll: true })
  }, [matchReviewCardKey, marketReturn])

  useLayoutEffect(() => {
    if ((marketReturn || matchReviewWorkspaceFile) && handoffStatus && document.activeElement === listRegion.current) {
      returnAction.current?.focus({ preventScroll: true })
    }
  }, [handoffStatus, marketReturn, matchReviewWorkspaceFile])

  useEffect(() => {
    let isActive = true

    // Reuse the initial request when Strict Mode replays this effect in development.
    if (!initialCardsRequest.current || initialCardsRequest.current.workspaceFile !== handoffWorkspaceFile) {
      initialCardsRequest.current = {
        workspaceFile: handoffWorkspaceFile, request: listPostingCardsInLibrary(handoffWorkspaceFile),
      }
    }
    const request = initialCardsRequest.current.request

    async function loadInitialCards() {
      try {
        const { cards: storedCards, workspaceFile } = await request
        if (isActive) {
          currentLibraryFile.current = workspaceFile
          setCards(storedCards)
          setHasLoadedCards(true)
        }
      } catch (caughtError: unknown) {
        if (isActive && !(matchReviewWorkspaceFile && caughtError instanceof PostingCardEditWorkspaceError)) {
          setError(caughtError instanceof PostingCardEditWorkspaceError ? libraryError(caughtError) : libraryReadFailed)
        }
      } finally {
        if (isActive) {
          setIsLoadingCards(false)
          // Settle the list first so it cannot overwrite the newer detail receipt.
          openInitialHandoff()
        }
      }
    }

    void loadInitialCards()

    // Ignore a late response after the user has left this page.
    return () => {
      isActive = false
      pendingDetail.current?.controller?.abort()
      pendingDetail.current = null
      pendingRefresh.current = null
    }
  }, [handoffWorkspaceFile, matchReviewCardKey, matchReviewWorkspaceFile, marketReturn])

  async function handleLoadCards() {
    if (pendingRefresh.current) return
    const confirmedCards = new Map<string, RefreshChange>()
    pendingRefresh.current = confirmedCards
    setIsLoadingCards(true)
    setError(null)

    try {
      const { cards: storedCards, workspaceFile } = await listPostingCardsInLibrary(handoffWorkspaceFile)
      if (pendingRefresh.current !== confirmedCards) return
      const previousFile = currentLibraryFile.current
      if (previousFile !== null && workspaceFile === null) throw new PostingCardEditWorkspaceError('workspace-unverified')
      if (previousFile !== workspaceFile && handoffWorkspaceFile !== workspaceFile) {
        pendingDetail.current?.controller?.abort()
        pendingDetail.current = null
        setOpeningCardKey(null)
        setOpenedCard(null)
        setOpenMatchInitially(false)
        setOpenedFromMarket(false)
        setMatchCardMissing(false)
        currentOpener.current = null
      }
      currentLibraryFile.current = workspaceFile
      const listedKeys = new Set(storedCards.map(card => card.card_key))
      const reconciledCards = storedCards.flatMap((card) => {
        // A pending list response can predate an accepted detail or mutation.
        const change = confirmedCards.get(card.card_key)
        const confirmed = change?.workspaceFile === workspaceFile ? change.card : undefined
        return confirmed === null ? [] : [preferCurrentPostingCard(card, confirmed)]
      })
      for (const [cardKey, change] of confirmedCards) {
        if (change.workspaceFile === workspaceFile && change.card && !listedKeys.has(cardKey)) reconciledCards.push(change.card)
      }
      setCards(reconciledCards)
      setHasLoadedCards(true)
    } catch (caughtError: unknown) {
      if (pendingRefresh.current !== confirmedCards) return
      if (caughtError instanceof PostingCardEditWorkspaceError) currentLibraryFile.current = null
      setError(caughtError instanceof PostingCardEditWorkspaceError ? libraryError(caughtError) : libraryReadFailed)
    } finally {
      if (pendingRefresh.current === confirmedCards) {
        pendingRefresh.current = null
        setIsLoadingCards(false)
      }
    }
  }

  function replaceSavedCard(cardKey: string, updatedCard: PostingCard | null, includeIfUnlisted = false,
    workspaceFile = updatedCard ? postingCardEditWorkspace(updatedCard) : currentLibraryFile.current) {
    const activeFile = currentLibraryFile.current
    pendingRefresh.current?.set(cardKey, { workspaceFile: activeFile === null && !handoffWorkspaceFile ? null : workspaceFile, card: updatedCard })
    if (activeFile !== null && activeFile !== workspaceFile) return
    setCards((currentCards) => {
      if (updatedCard === null) return currentCards.filter(card => card.card_key !== cardKey)
      if (includeIfUnlisted && !currentCards.some(card => card.card_key === cardKey)) return [...currentCards, updatedCard]
      return currentCards.map(card => card.card_key === cardKey ? updatedCard : card)
    })
  }

  async function handleDeleteCard(card: PostingCard, label: string) {
    const { card_key: cardKey } = card
    const workspaceFile = postingCardEditWorkspace(card)
    if (workspaceFile === null || workspaceFile !== currentLibraryFile.current || card.revision === undefined) {
      setError('Could not verify the workspace for this Card. Refresh Card library before deleting.')
      return
    }
    const confirmed = window.confirm(
      `Delete ${label}? This cannot be undone.`,
    )

    if (!confirmed) {
      return
    }

    if (pendingDetail.current?.cardKey === cardKey) {
      pendingDetail.current.controller?.abort()
      pendingDetail.current = null
      setOpeningCardKey(null)
    }
    setDeletingCardKeys((currentKeys) => new Set([...currentKeys, cardKey]))
    setError(null)

    try {
      await deletePostingCardInWorkspace(card)
      replaceSavedCard(cardKey, null, false, workspaceFile)
      syncPostingCardDeletion(cardKey, workspaceFile)
    } catch (caughtError: unknown) {
      if (caughtError instanceof Error) {
        setError(libraryError(caughtError))
      } else {
        setError('Something went wrong while deleting the card.')
      }
    } finally {
      setDeletingCardKeys((currentKeys) => {
        const remainingKeys = new Set(currentKeys)
        remainingKeys.delete(cardKey)
        return remainingKeys
      })
    }
  }

  async function handleOpenCard(
    cardKey: string, opener: HTMLButtonElement | null, handoffOpener: HTMLElement | null = listRegion.current,
    returnTo?: CardLibraryReturn,
  ) {
    if (pendingDetail.current?.cardKey === cardKey && pendingDetail.current.controller) return
    pendingDetail.current?.controller?.abort()
    const request = { cardKey, controller: new AbortController() }
    pendingDetail.current = request
    setOpeningCardKey(cardKey)
    if (opener) {
      setError(null)
      setHandoffStatus(null)
    }

    function isCurrent() {
      return pendingDetail.current === request && (opener ?? listRegion.current)?.isConnected
    }
    const displayed = opener ? cards.find(card => card.card_key === cardKey) : undefined
    const listedFile = displayed ? postingCardEditWorkspace(displayed) ?? undefined : undefined
    const expectedFile = returnTo
      ? returnTo.workspaceFile
      : opener
        ? listedFile
        : matchReviewWorkspaceFile

    try {
      const card = await getPostingCard(cardKey, request.controller.signal, expectedFile)
      if (!isCurrent()) return
      if (currentLibraryFile.current === null && returnTo?.workspaceFile && returnTo.confirmedCards) {
        // The exact Card verified the original workspace. Keep its last full list when the new list failed.
        setCards(returnTo.confirmedCards.filter(card => postingCardEditWorkspace(card) === returnTo.workspaceFile))
        setHasLoadedCards(true)
        setError('Could not refresh saved jobs. Showing the last confirmed list.')
      }
      if (!opener && document.activeElement !== handoffOpener) {
        replaceSavedCard(cardKey, card, true)
        setHandoffStatus('continue')
        return
      }
      currentOpener.current = opener
      setIsShowingOriginal(false)
      setOpenMatchInitially(opener === null && !returnTo)
      setOpenedFromMarket(returnTo !== undefined)
      setMatchCardMissing(false)
      setHandoffStatus(null)
      handleSavedVersion(card, opener === null)
    } catch (caughtError: unknown) {
      if (!isCurrent()) return
      if (caughtError instanceof MissingPostingCardError) {
        const missingFile = expectedFile ?? currentLibraryFile.current
        rememberMissingPostingCard(cardKey, missingFile)
        if (document.activeElement === (opener ?? handoffOpener)) listRegion.current?.focus({ preventScroll: true })
        replaceSavedCard(cardKey, null, false, missingFile)
        syncPostingCardDeletion(cardKey, missingFile)
        if (opener) setError(caughtError.message)
        else setHandoffStatus('missing')
      } else if (opener) {
        setError(caughtError instanceof PostingCardEditWorkspaceError
          ? libraryError(caughtError) : 'Could not open the saved card. Try again.')
      } else {
        setHandoffStatus((returnTo || matchReviewWorkspaceFile) && caughtError instanceof PostingCardEditWorkspaceError
          ? caughtError.issue : 'retry')
      }
    } finally {
      if (pendingDetail.current === request) {
        pendingDetail.current = null
        setOpeningCardKey(null)
      }
    }
  }

  function handleCloseCard() {
    pendingDetail.current?.controller?.abort()
    pendingDetail.current = null
    setOpeningCardKey(null)
    setOpenedCard(null)
    const returnOpener = openedFromMarket && openedCard
      ? listRegion.current?.querySelector<HTMLButtonElement>(`[data-card-key="${CSS.escape(openedCard.card_key)}"]`)
      : null
    const opener = currentOpener.current ?? returnOpener
    currentOpener.current = null
    if (opener || openMatchInitially || openedFromMarket) {
      const target = opener?.isConnected && !opener.matches(':disabled, [aria-disabled="true"]') ? opener : listRegion.current
      target?.focus({ preventScroll: !openedFromMarket })
    }
    setOpenMatchInitially(false)
    setOpenedFromMarket(false)
  }

  function handleOpenMarketObservation(origin: MarketCardOrigin) {
    if (!openedCard || openedCard.card_key !== origin.cardKey || isShowingOriginal) return
    const workspaceFile = postingCardEditWorkspace(openedCard)
    const confirmedCards = hasLoadedCards && workspaceFile &&
      (workspaceFile === currentLibraryFile.current || workspaceFile === marketReturn?.workspaceFile) ? cards : undefined
    onOpenMarketObservation(origin, { cardKey: openedCard.card_key, workspaceFile, confirmedCards })
  }

  function retryHandoff(cardKey: string, opener: HTMLButtonElement, returnTo?: CardLibraryReturn) {
    if (pendingDetail.current) return
    if (currentLibraryFile.current === null && handoffWorkspaceFile) void handleLoadCards()
    void handleOpenCard(cardKey, null, opener, returnTo)
  }

  async function handleUpdateCard(
    cardKey: string,
    request: UpdatePostingCardRequest,
    expected?: PostingCardUpdateExpectations,
  ) {
    try {
      const updatedCard = await updatePostingCard(cardKey, request, expected)
      handleSavedVersion(updatedCard)
      return updatedCard
    } catch (caughtError) {
      if (caughtError instanceof MissingPostingCardError) {
        const missingFile = expected?.workspaceFile ?? currentLibraryFile.current
        rememberMissingPostingCard(cardKey, missingFile)
        replaceSavedCard(cardKey, null, false, missingFile)
        syncPostingCardDeletion(cardKey, missingFile)
        setError(caughtError.message)
      }
      throw caughtError
    }
  }

  function handleSavedVersion(updatedCard: PostingCard, includeIfUnlisted = false) {
    replaceSavedCard(updatedCard.card_key, updatedCard, includeIfUnlisted)
    if (currentLibraryFile.current === null || postingCardEditWorkspace(updatedCard) === currentLibraryFile.current) {
      setOpenedCard(updatedCard)
    }
    syncPostingCardUpdate(updatedCard)
  }

  function handleMatchCardMissing(cardKey: string) {
    if (openedCard?.card_key !== cardKey) return
    const file = postingCardEditWorkspace(openedCard)
    rememberMissingPostingCard(cardKey, file)
    replaceSavedCard(cardKey, null, false, file)
    syncPostingCardDeletion(cardKey, file)
    setMatchCardMissing(true)
    setHandoffStatus('missing')
  }

  async function handleShowOriginalCard(card: PostingCard) {
    const { card_key: cardKey } = card
    pendingDetail.current?.controller?.abort()
    const request = { cardKey }
    pendingDetail.current = request
    setOpeningCardKey(null)
    setError(null)
    setHandoffStatus(null)

    try {
      const originalCard = await getOriginalPostingCard(cardKey, undefined, postingCardEditWorkspace(card) ?? undefined)
      if (request !== pendingDetail.current) return
      currentOpener.current = null
      setIsShowingOriginal(true)
      setOpenMatchInitially(false)
      setOpenedFromMarket(false)
      setMatchCardMissing(false)
      setOpenedCard(originalCard)
    } catch (caughtError: unknown) {
      if (request !== pendingDetail.current) return
      if (caughtError instanceof Error) {
        setError(libraryError(caughtError))
      } else {
        setError("Something went wrong while loading the original card.")
      }
    } finally {
      if (request === pendingDetail.current) pendingDetail.current = null
    }
  }

  const hasOpenedSavedCard = openedCard !== null && !matchCardMissing && cards.some((card) => card.card_key === openedCard.card_key)
  const returnMessage = marketReturn ? marketReturnMessage(handoffStatus) : null
  let libraryStatus: string = copy('savedJobs')
  if (isLoadingCards) {
    libraryStatus = copy(hasLoadedCards ? 'refreshing' : 'loadingJobs')
  } else if (openingCardKey !== null) {
    libraryStatus = copy('openingCard')
  } else if (hasLoadedCards) {
    const quantity = new Intl.NumberFormat(language).format(cards.length)
    libraryStatus = copy(new Intl.PluralRules(language).select(cards.length) === 'one' ? 'savedOne' : 'savedMany').replace('{n}', quantity)
  }

  return (
    <>
      <div className="card-library-page">
        <section className="card-library-page__browser" aria-labelledby="card-library-title">
          <header className="card-library-page__header">
            <div>
              <h1 id="card-library-title" className="page-title">{t('library')}</h1>
              <p className="card-library-page__count" role="status">
                {libraryStatus}
              </p>
            </div>
            <button
              className="card-library-page__refresh"
              type="button"
              onClick={handleLoadCards}
              disabled={isLoadingCards}
              aria-label={copy(error === libraryReadFailed ? 'retryJobs' : 'refreshLibrary')}
              title={copy(error === libraryReadFailed ? 'retryJobs' : 'refreshLibrary')}
            >
              <IconRefresh aria-hidden="true" focusable="false" />
            </button>
          </header>

          <div
            ref={listRegion}
            className="card-library-page__list-region"
            role="region"
            aria-label={copy('savedJobs')}
            tabIndex={-1}
            aria-busy={isLoadingCards}
          >
            {error && <p role="alert">{error === libraryReadFailed ? copy('jobsReadFailed') : error}</p>}
            {marketReturn && handoffStatus && <div className="card-library-page__handoff">
              {returnMessage && <p role="alert">{returnMessage}</p>}
              {handoffStatus !== 'missing' && <button ref={returnAction} type="button" aria-disabled={openingCardKey !== null}
                onClick={event => {
                  if (openingCardKey !== null) return
                  event.currentTarget.focus({ preventScroll: true })
                  retryHandoff(marketReturn.cardKey, event.currentTarget, marketReturn)
                }}>
                {handoffStatus === 'continue' ? 'Open saved Card' : 'Retry opening saved Card'}
              </button>}
            </div>}
            {!marketReturn && handoffStatus === 'missing' && <p role="alert">This job is no longer in Card library.</p>}
            {handoffStatus && handoffStatus !== 'missing' && matchReviewCardKey && <>
              {handoffStatus === 'retry' && <p role="alert">Could not open this job for match review.</p>}
              {(handoffStatus === 'workspace-changed' || handoffStatus === 'workspace-unverified') &&
                <p role="alert">{marketReturnMessage(handoffStatus)}</p>}
              <button ref={returnAction} type="button" aria-disabled={openingCardKey !== null} onClick={event => {
                if (openingCardKey === null) retryHandoff(matchReviewCardKey, event.currentTarget)
              }}>{handoffStatus === 'continue' ? 'Open match review' : 'Retry opening match'}</button>
            </>}

            {cards.length === 0 && !isLoadingCards && hasLoadedCards && !error && (
              <div className="card-library-page__empty">
                <IconCopy aria-hidden="true" focusable="false" />
                <h2>{copy('emptyLibrary')}</h2>
                <p>{copy('savedFromImport')}</p>
              </div>
            )}
            {cards.length > 0 && (
              <CardLibrary
                cards={cards}
                deletingCardKeys={deletingCardKeys}
                openingCardKey={openingCardKey}
                onDelete={handleDeleteCard}
                onOpen={handleOpenCard}
                onShowOriginal={handleShowOriginalCard}
              />
            )}
          </div>
        </section>
      </div>

      {openedCard !== null && (
        <PostingCardDetails
          card={openedCard}
          isOriginalSnapshot={isShowingOriginal}
          openMatchInitially={openMatchInitially}
          expectedMatchWorkspaceFile={openMatchInitially && openedCard.card_key === matchReviewCardKey &&
            postingCardEditWorkspace(openedCard) === matchReviewWorkspaceFile ? matchReviewWorkspaceFile : undefined}
          focusEditOnOpen={openedFromMarket}
          isReadOnly={matchCardMissing}
          showSavedMatch={openMatchInitially || matchCardMissing}
          showMatchHistory
          onMatchCardMissing={handleMatchCardMissing}
          onClose={handleCloseCard}
          onUpdate={handleUpdateCard}
          onSavedVersion={handleSavedVersion}
          onPlanFollowUp={hasOpenedSavedCard ? onPlanFollowUp : undefined}
          onRecordApplication={hasOpenedSavedCard ? onRecordApplication : undefined}
          onViewActivity={hasOpenedSavedCard ? onViewActivity : undefined}
          onOpenMarketObservation={hasOpenedSavedCard ? handleOpenMarketObservation : undefined}
        />
      )}
    </>
  )
}
