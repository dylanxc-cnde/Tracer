import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { IconCopy, IconRefresh } from '@tabler/icons-react'
import { CardLibrary } from '../components/card-library/CardLibrary'
import {
  deletePostingCard,
  getPostingCard,
  listPostingCards,
  MissingPostingCardError,
  updatePostingCard,
  getOriginalPostingCard,
} from '../postings/api/postings'
import { preferCurrentPostingCard, rememberMissingPostingCard } from '../postings/currentPostingCards'
import { usePostingImportSession } from '../postings/context/usePostingImportSession'
import type {
  PostingCard,
  UpdatePostingCardRequest,
  PostingCardUpdateExpectations,
} from '../postings/types/postingCard'
import { PostingCardDetails } from '../components/posting-card/details/PostingCardDetails'
import type { MarketCardOrigin } from '../market/observationCardOrigin'
import './CardLibraryPage.css'

type DetailRequest = { cardKey: string; controller?: AbortController }

type CardLibraryPageProps = {
  matchReviewCardKey?: string
  onPlanFollowUp: (card: PostingCard) => void
  onRecordApplication: (card: PostingCard) => void
  onViewActivity: (card: PostingCard) => void
  onOpenMarketObservation: (origin: MarketCardOrigin) => void
}

export function CardLibraryPage({
  matchReviewCardKey, onPlanFollowUp, onRecordApplication, onViewActivity, onOpenMarketObservation,
}: CardLibraryPageProps) {
  const { syncPostingCardDeletion, syncPostingCardUpdate } =
    usePostingImportSession()
  const [cards, setCards] = useState<PostingCard[]>([])
  const [isLoadingCards, setIsLoadingCards] = useState(true)
  const [hasLoadedCards, setHasLoadedCards] = useState(false)
  const [deletingCardKeys, setDeletingCardKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [error, setError] = useState<string | null>(null)
  const [openedCard, setOpenedCard] = useState<PostingCard | null>(null)
  const [isShowingOriginal, setIsShowingOriginal] = useState(false)
  const [openMatchInitially, setOpenMatchInitially] = useState(false)
  const [matchHandoffStatus, setMatchHandoffStatus] = useState<'retry' | 'missing' | 'continue' | null>(null)
  const [matchCardMissing, setMatchCardMissing] = useState(false)
  const [openingCardKey, setOpeningCardKey] = useState<string | null>(null)
  const initialCardsRequest = useRef<Promise<PostingCard[]> | null>(null)
  const pendingDetail = useRef<DetailRequest | null>(null)
  const pendingRefresh = useRef<Map<string, PostingCard | null> | null>(null)
  const listRegion = useRef<HTMLDivElement>(null)
  const currentOpener = useRef<HTMLButtonElement>(null)

  const openInitialMatch = useEffectEvent((cardKey: string) => void handleOpenCard(cardKey, null))

  useLayoutEffect(() => {
    if (matchReviewCardKey) listRegion.current?.focus({ preventScroll: true })
  }, [matchReviewCardKey])

  useEffect(() => {
    let isActive = true

    // Reuse the initial request when Strict Mode replays this effect in development.
    const request = initialCardsRequest.current ??= listPostingCards()

    async function loadInitialCards() {
      try {
        const storedCards = await request
        if (isActive) {
          setCards(storedCards)
          setHasLoadedCards(true)
        }
      } catch (caughtError: unknown) {
        if (isActive) {
          setError(caughtError instanceof Error
            ? caughtError.message
            : 'Something went wrong while loading cards.')
        }
      } finally {
        if (isActive) {
          setIsLoadingCards(false)
          // Settle the list first so it cannot overwrite the newer detail receipt.
          if (matchReviewCardKey) openInitialMatch(matchReviewCardKey)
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
  }, [matchReviewCardKey])

  async function handleLoadCards() {
    if (pendingRefresh.current) return
    const confirmedCards = new Map<string, PostingCard | null>()
    pendingRefresh.current = confirmedCards
    setIsLoadingCards(true)
    setError(null)

    try {
      const storedCards = await listPostingCards()
      if (pendingRefresh.current !== confirmedCards) return
      const listedKeys = new Set(storedCards.map(card => card.card_key))
      const reconciledCards = storedCards.flatMap((card) => {
        // A pending list response can predate an accepted detail or mutation.
        const confirmed = confirmedCards.get(card.card_key)
        return confirmed === null ? [] : [preferCurrentPostingCard(card, confirmed)]
      })
      for (const [cardKey, confirmed] of confirmedCards) {
        if (confirmed && !listedKeys.has(cardKey)) reconciledCards.push(confirmed)
      }
      setCards(reconciledCards)
      setHasLoadedCards(true)
    } catch (caughtError: unknown) {
      if (pendingRefresh.current !== confirmedCards) return
      if (caughtError instanceof Error) {
        setError(caughtError.message)
      } else {
        setError('Something went wrong while loading cards.')
      }
    } finally {
      if (pendingRefresh.current === confirmedCards) {
        pendingRefresh.current = null
        setIsLoadingCards(false)
      }
    }
  }

  function replaceSavedCard(cardKey: string, updatedCard: PostingCard | null, includeIfUnlisted = false) {
    pendingRefresh.current?.set(cardKey, updatedCard)
    setCards((currentCards) => {
      if (updatedCard === null) return currentCards.filter(card => card.card_key !== cardKey)
      if (includeIfUnlisted && !currentCards.some(card => card.card_key === cardKey)) return [...currentCards, updatedCard]
      return currentCards.map(card => card.card_key === cardKey ? updatedCard : card)
    })
  }

  async function handleDeleteCard(cardKey: string) {
    const confirmed = window.confirm(
      'Delete this posting card? This cannot be undone.',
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
      await deletePostingCard(cardKey)
      replaceSavedCard(cardKey, null)
      syncPostingCardDeletion(cardKey)
    } catch (caughtError: unknown) {
      if (caughtError instanceof Error) {
        setError(caughtError.message)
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

  async function handleOpenCard(cardKey: string, opener: HTMLButtonElement | null, matchOpener: HTMLElement | null = listRegion.current) {
    if (pendingDetail.current?.cardKey === cardKey && pendingDetail.current.controller) return
    pendingDetail.current?.controller?.abort()
    const request = { cardKey, controller: new AbortController() }
    pendingDetail.current = request
    setOpeningCardKey(cardKey)
    if (opener) {
      setError(null)
      setMatchHandoffStatus(null)
    }

    function isCurrent() {
      return pendingDetail.current === request && (opener ?? listRegion.current)?.isConnected
    }

    try {
      const card = await getPostingCard(cardKey, request.controller.signal)
      if (!isCurrent()) return
      if (!opener && document.activeElement !== matchOpener) {
        replaceSavedCard(cardKey, card, true)
        setMatchHandoffStatus('continue')
        return
      }
      currentOpener.current = opener
      setIsShowingOriginal(false)
      setOpenMatchInitially(opener === null)
      setMatchCardMissing(false)
      setMatchHandoffStatus(null)
      handleSavedVersion(card, opener === null)
    } catch (caughtError: unknown) {
      if (!isCurrent()) return
      if (caughtError instanceof MissingPostingCardError) {
        rememberMissingPostingCard(cardKey)
        if (document.activeElement === (opener ?? matchOpener)) listRegion.current?.focus({ preventScroll: true })
        replaceSavedCard(cardKey, null)
        syncPostingCardDeletion(cardKey)
        if (opener) setError(caughtError.message)
        else setMatchHandoffStatus('missing')
      } else if (opener) {
        setError('Could not open the saved card. Try again.')
      } else {
        setMatchHandoffStatus('retry')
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
    const opener = currentOpener.current
    currentOpener.current = null
    if (opener || openMatchInitially) {
      const target = opener?.isConnected && !opener.disabled ? opener : listRegion.current
      target?.focus({ preventScroll: true })
    }
    setOpenMatchInitially(false)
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
        rememberMissingPostingCard(cardKey)
        replaceSavedCard(cardKey, null)
        syncPostingCardDeletion(cardKey)
        setError(caughtError.message)
      }
      throw caughtError
    }
  }

  function handleSavedVersion(updatedCard: PostingCard, includeIfUnlisted = false) {
    replaceSavedCard(updatedCard.card_key, updatedCard, includeIfUnlisted)
    setOpenedCard(updatedCard)
    syncPostingCardUpdate(updatedCard)
  }

  function handleMatchCardMissing(cardKey: string) {
    if (openedCard?.card_key !== cardKey) return
    rememberMissingPostingCard(cardKey)
    replaceSavedCard(cardKey, null)
    syncPostingCardDeletion(cardKey)
    setMatchCardMissing(true)
    setMatchHandoffStatus('missing')
  }

  async function handleShowOriginalCard(cardKey: string) {
    pendingDetail.current?.controller?.abort()
    const request = { cardKey }
    pendingDetail.current = request
    setOpeningCardKey(null)
    setError(null)

    try {
      const originalCard = await getOriginalPostingCard(cardKey)
      if (request !== pendingDetail.current) return
      currentOpener.current = null
      setIsShowingOriginal(true)
      setOpenMatchInitially(false)
      setMatchCardMissing(false)
      setOpenedCard(originalCard)
    } catch (caughtError: unknown) {
      if (request !== pendingDetail.current) return
      if (caughtError instanceof Error) {
        setError(caughtError.message)
      } else {
        setError("Something went wrong while loading the original card.")
      }
    } finally {
      if (request === pendingDetail.current) pendingDetail.current = null
    }
  }

  const hasOpenedSavedCard = openedCard !== null && !matchCardMissing && cards.some((card) => card.card_key === openedCard.card_key)
  let libraryStatus = 'Saved jobs in your workspace'
  if (isLoadingCards) {
    libraryStatus = 'Refreshing…'
  } else if (openingCardKey !== null) {
    libraryStatus = 'Opening saved card…'
  } else if (hasLoadedCards) {
    libraryStatus = `${cards.length} saved ${cards.length === 1 ? 'job' : 'jobs'}`
  }

  return (
    <>
      <div className="card-library-page">
        <section className="card-library-page__browser" aria-labelledby="card-library-title">
          <header className="card-library-page__header">
            <div>
              <h1 id="card-library-title" className="page-title">Card library</h1>
              <p className="card-library-page__count" role="status">
                {libraryStatus}
              </p>
            </div>
            <button
              className="card-library-page__refresh"
              type="button"
              onClick={handleLoadCards}
              disabled={isLoadingCards}
              aria-label="Refresh card library"
              title="Refresh card library"
            >
              <IconRefresh aria-hidden="true" focusable="false" />
            </button>
          </header>

          <div
            ref={listRegion}
            className="card-library-page__list-region"
            role="region"
            aria-label="Saved jobs"
            tabIndex={-1}
            aria-busy={isLoadingCards}
          >
            {error && <p role="alert">{error}</p>}
            {matchHandoffStatus === 'missing' && <p role="alert">This job is no longer in Card library.</p>}
            {(matchHandoffStatus === 'retry' || matchHandoffStatus === 'continue') && matchReviewCardKey && <>
              {matchHandoffStatus === 'retry' && <p role="alert">Could not open this job for match review.</p>}
              <button type="button" aria-disabled={openingCardKey !== null} onClick={event => {
                if (openingCardKey === null) void handleOpenCard(matchReviewCardKey, null, event.currentTarget)
              }}>{matchHandoffStatus === 'retry' ? 'Retry opening match' : 'Open match review'}</button>
            </>}

            {cards.length === 0 && !isLoadingCards && (
              <div className="card-library-page__empty">
                <IconCopy aria-hidden="true" focusable="false" />
                <h2>{hasLoadedCards ? 'No saved jobs yet' : 'Your saved jobs'}</h2>
                <p>
                  {hasLoadedCards
                    ? 'Jobs you save from an import will appear here.'
                    : 'Use the refresh arrow to load your card library.'}
                </p>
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
          onOpenMarketObservation={hasOpenedSavedCard ? onOpenMarketObservation : undefined}
        />
      )}
    </>
  )
}
