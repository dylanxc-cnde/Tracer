import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useFirstVisitLanguage } from '../firstVisitLanguage'
import type { ObservedPostingReference } from '../market/observationNavigation'
import { PostingCandidateCard } from '../components/posting-import/PostingCandidateCard'
import { PostingCardDetails } from '../components/posting-card/details/PostingCardDetails'
import { PostingCardSummary } from '../components/posting-card/PostingCardSummary'
import { updatePostingCard } from '../postings/api/postings'
import { usePostingImportSession } from '../postings/context/usePostingImportSession'
import type {
  PostingCard,
  UpdatePostingCardRequest,
  PostingCardUpdateExpectations,
} from '../postings/types/postingCard'
import type { PostingParseResult, PostingRefinementReason } from '../postings/types/postingParse'

type ObservedRead = { status: 'idle' | 'reading' } | { status: 'failed'; message: string }

const refinementMessages: Record<PostingRefinementReason, string> = {
  too_many_postings: 'Several postings were found. Choose one to review, or narrow the source and analyze again.',
  ambiguous_target: 'Add the job title or other identifying details to the source and analyze again.',
  insufficient_detail: 'The source only includes part of the posting. Add more of the posting and analyze again.',
}

function getParseFeedback(result: PostingParseResult) {
  if (result.status === 'complete') return 'Review the proposed posting before saving.'
  if (result.status === 'not_found') return 'No job posting found. Try a direct posting link or paste the full text, then analyze again.'
  return (result.refinement_reason && refinementMessages[result.refinement_reason])
    || 'Add more detail to the source and analyze again.'
}

export function PostingImportPage({ marketSource, onDismissMarketSource, onBackToMarket, onOpenApiSettings }: {
  marketSource?: ObservedPostingReference
  onDismissMarketSource: () => void
  onBackToMarket?: () => void
  onOpenApiSettings: () => void
}) {
  const { t, language } = useFirstVisitLanguage()
  const [openedCard, setOpenedCard] = useState<PostingCard | null>(null)
  const useLink = useRef<HTMLButtonElement>(null)
  const sourceInput = useRef<HTMLInputElement>(null)
  const sourceText = useRef<HTMLTextAreaElement>(null)
  const saveButton = useRef<HTMLButtonElement>(null)
  const [observedRead, setObservedRead] = useState<ObservedRead>({ status: 'idle' })
  const observedRequest = useRef<AbortController | null>(null)
  const candidateTitle = useRef<HTMLHeadingElement>(null)
  const focusAfterHandoff = useRef<'source' | 'candidate' | null>(null)
  const [freshStart, setFreshStart] = useState(0)
  const recoveryMessage = useId()
  const {
    sourceKind,
    sourceValue,
    canAnalyzePosting,
    isAnalyzingPosting,
    parseResult,
    importSessionError,
    postingParseProblem,
    selectedPostingIndex,
    compensationCorrections,
    canCreateCard,
    isCreatingCard,
    isCardCreationUncertain,
    isCheckingCardRecovery,
    isRecoveryDraftHidden,
    recoveredPosting,
    cardCreationRecoveryTitle,
    cardCreationRecoveryAction,
    cardCreationRecoveryMessage,
    canStartNewImportAfterRecovery,
    createdCard,
    isDeletingCreatedCard,
    selectPostingSource,
    updatePostingSource,
    loadPostingLink,
    reviewObservedPosting,
    isObservedReview,
    selectPostingCandidate,
    correctCandidateCompensation,
    analyzePosting,
    createCardFromSelectedPosting,
    startNewImportAfterRecovery,
    deleteCreatedCard,
    syncPostingCardUpdate,
  } = usePostingImportSession()
  const invalidLink = sourceKind === 'url' && sourceValue.trim() !== '' && !canAnalyzePosting
  const visibleMarketSource = isRecoveryDraftHidden ? undefined : marketSource
  const isReadingObserved = visibleMarketSource !== undefined && observedRead.status === 'reading'
  const hasCandidates = Boolean(parseResult?.postings.length)
  const suggestions = parseResult?.status === 'refinement_required'
    ? (parseResult.refinement_suggestions ?? [])
    : []

  useLayoutEffect(() => {
    if (visibleMarketSource) useLink.current?.focus()
    else if (focusAfterHandoff.current === 'candidate') candidateTitle.current?.focus()
    else if (focusAfterHandoff.current === 'source') {
      const input = sourceKind === 'url' ? sourceInput.current : sourceText.current
      input?.focus()
    }
    focusAfterHandoff.current = null
  }, [visibleMarketSource, sourceKind, freshStart])

  useLayoutEffect(() => () => observedRequest.current?.abort(), [marketSource])

  useLayoutEffect(() => {
    if (isCardCreationUncertain && !isCheckingCardRecovery && !isCreatingCard && document.activeElement === document.body) saveButton.current?.focus()
  }, [isCardCreationUncertain, isCheckingCardRecovery, isCreatingCard])

  function handleDismissMarketSource(focus: 'source' | 'candidate') {
    observedRequest.current?.abort()
    observedRequest.current = null
    setObservedRead({ status: 'idle' })
    focusAfterHandoff.current = focus
    onDismissMarketSource()
  }

  async function handleReviewObservedFacts() {
    if (!marketSource || observedRequest.current || isAnalyzingPosting || isCreatingCard || isCardCreationUncertain) return
    const request = new AbortController()
    observedRequest.current = request
    setObservedRead({ status: 'reading' })
    try {
      if (await reviewObservedPosting(marketSource, request.signal) && !request.signal.aborted) {
        handleDismissMarketSource('candidate')
      }
    } catch (error) {
      if (!request.signal.aborted) {
        setObservedRead({ status: 'failed', message: error instanceof Error ? error.message : 'Could not read the observed facts. Try again.' })
      }
    } finally {
      if (observedRequest.current === request) {
        observedRequest.current = null
        if (!request.signal.aborted) setObservedRead(current => current.status === 'reading' ? { status: 'idle' } : current)
      }
    }
  }

  async function handleCardRecovery(action: () => Promise<boolean | undefined>) {
    if (!await action()) return
    if (marketSource) handleDismissMarketSource('source')
    else focusAfterHandoff.current = 'source'
    setFreshStart(current => current + 1)
  }

  function getSaveButtonLabel() {
    if (createdCard) return 'Saved'
    if (isCreatingCard) return 'Saving…'
    if (isCheckingCardRecovery) return 'Checking previous save…'
    if (cardCreationRecoveryAction === 'check-workspace') return 'Check workspace again'
    if (cardCreationRecoveryAction === 'check-receipt') return 'Check for saved receipt'
    if (isCardCreationUncertain) return 'Retry same request'
    return 'Confirm and save'
  }

  function handleOpenCard(card: PostingCard) {
    setOpenedCard(card)
  }

  function handleCloseCard() {
    setOpenedCard(null)
  }

  async function handleUpdateCard(
    cardKey: string,
    request: UpdatePostingCardRequest,
    expected?: PostingCardUpdateExpectations,
  ) {
    const updatedCard = await updatePostingCard(cardKey, request, expected)
    handleSavedVersion(updatedCard)
    return updatedCard
  }

  function handleSavedVersion(updatedCard: PostingCard) {
    syncPostingCardUpdate(updatedCard)
    setOpenedCard(updatedCard)
  }

  return (
    <>
      <h1 className="page-title">{t('import')}</h1>

      {(visibleMarketSource || onBackToMarket) && (
        <section className="market-source-handoff" aria-label={visibleMarketSource ? 'Market posting link' : 'Return to Market'}>
          {visibleMarketSource && <>
            <p>Choose whether to review facts from this Market observation or use the link for analysis.</p>
            <p>{visibleMarketSource.sourceUrl}</p>
          </>}
          <div className="market-source-handoff__actions">
            {visibleMarketSource && <>
              <button ref={useLink} type="button" disabled={isCardCreationUncertain} onClick={() => {
                loadPostingLink(visibleMarketSource.sourceUrl)
                handleDismissMarketSource('source')
              }}>Use Market link</button>
              <button type="button" aria-disabled={isReadingObserved || isAnalyzingPosting || isCreatingCard || isCardCreationUncertain}
                onClick={handleReviewObservedFacts}>Review observed facts</button>
              <button type="button" onClick={() => handleDismissMarketSource('source')}>Keep current draft</button>
            </>}
            {onBackToMarket && <button type="button" onClick={onBackToMarket}>Back to Market</button>}
          </div>
          {isReadingObserved && <p role="status">Reading observed facts…</p>}
          {visibleMarketSource && observedRead.status === 'failed' && <p role="alert">{observedRead.message}</p>}
        </section>
      )}

      {postingParseProblem && !isCardCreationUncertain && <section className="posting-import-page__parse-problem">
        <p role="alert">{t(postingParseProblem)}</p>
        <button type="button" onClick={postingParseProblem === 'parseRetry' ? analyzePosting : onOpenApiSettings}>
          {t(postingParseProblem === 'key' ? 'addKey' : postingParseProblem === 'configuration' ? 'openApi' : 'retry')}
        </button>
      </section>}
      {importSessionError && !isCardCreationUncertain && <p role="alert">{importSessionError}</p>}

      <fieldset className="posting-import-page__source-options" disabled={isCardCreationUncertain}>
        <legend>{t('source')}</legend>
        <label><input type="radio" name="posting-source" checked={sourceKind === 'text'} onChange={() => selectPostingSource('text')} /> {t('text')}</label>
        <label><input type="radio" name="posting-source" checked={sourceKind === 'url'} onChange={() => selectPostingSource('url')} /> {t('link')}</label>
      </fieldset>

      {sourceKind === 'text' ? <>
        <textarea
          ref={sourceText}
          className="posting-import-page__input"
          aria-label={t('postingText')}
          placeholder={t('pasteText')}
          value={sourceValue}
          disabled={isCardCreationUncertain}
          onChange={(event) => updatePostingSource(event.target.value)}
        />
        <p className="posting-import-page__character-count">{new Intl.NumberFormat(language).format(sourceValue.length)} {t(new Intl.PluralRules(language).select(sourceValue.length) === 'one' ? 'countOne' : 'countMany')}</p>
      </> : <div className="posting-import-page__link">
        <label htmlFor="posting-import-link">{t('postingLink')}</label>
        <input
          ref={sourceInput}
          id="posting-import-link"
          type="url"
          placeholder={t('pasteLink')}
          value={sourceValue}
          disabled={isCardCreationUncertain}
          aria-invalid={invalidLink || undefined}
          aria-describedby={invalidLink ? 'posting-import-link-error' : undefined}
          onChange={(event) => updatePostingSource(event.target.value)}
        />
        {invalidLink && <p id="posting-import-link-error">{t('invalidLink')}</p>}
      </div>}

      <button
        className="button--primary posting-import-page__analyze-button"
        type="button"
        onClick={analyzePosting}
        disabled={isReadingObserved || isAnalyzingPosting || isCreatingCard || isCardCreationUncertain || !canAnalyzePosting}
      >
        {t(isAnalyzingPosting ? 'analyzing' : 'analyze')}
      </button>

      <div role="status">
        {parseResult && <div className="posting-import-page__parse-status">
          <p>{isObservedReview
            ? 'Review the facts from the Market observation. Unrecorded details remain unknown. Saving links the Card to this Market posting.'
            : getParseFeedback(parseResult)}</p>
          {suggestions.length > 0 && (
            <ul>{suggestions.map((suggestion, index) => <li key={index}>{suggestion}</li>)}</ul>
          )}
        </div>}
      </div>

      {parseResult && hasCandidates && (
        <section className="posting-import-page__candidate-list">
          <h2 className="page-section-title" ref={candidateTitle} tabIndex={-1}>
            Choose a posting
          </h2>

          {parseResult.postings.map((posting, index) => (
            <PostingCandidateCard
              key={index}
              posting={posting}
              isSelected={selectedPostingIndex === index}
              isObservedReview={isObservedReview}
              isSelectionDisabled={isReadingObserved || isCreatingCard || isCardCreationUncertain || createdCard !== null}
              onSelect={() => selectPostingCandidate(index)}
              compensationCorrections={compensationCorrections[index]}
              onCompensationCorrection={(entryIndex, range) => correctCandidateCompensation(index, entryIndex, range)}
            />
          ))}
        </section>
      )}

      {recoveredPosting && (
        <section className="posting-import-page__candidate-list">
          <h2 className="page-section-title">Previously confirmed posting</h2>
          <PostingCandidateCard
            posting={{ details: recoveredPosting.posting, parse_ambiguities: [] }}
            isSelected
            isConfirmedRecovery
            isObservedReview={recoveredPosting.observed_posting !== undefined}
            isSelectionDisabled
            onSelect={() => {}}
            onCompensationCorrection={() => {}}
          />
        </section>
      )}

      {isCheckingCardRecovery && <p id={recoveryMessage} role="status">Checking the previous Card save…</p>}
      {isCardCreationUncertain && !isCheckingCardRecovery && <p id={recoveryMessage} role="alert">
        {cardCreationRecoveryMessage ?? 'Save outcome unknown. Retry the same request to recover the Card.'}
        {cardCreationRecoveryAction === 'retry' && cardCreationRecoveryTitle && <> Retry applies to {cardCreationRecoveryTitle}.</>}
      </p>}
      {(hasCandidates || isCreatingCard || isCardCreationUncertain) && <button
        ref={saveButton}
        className="button--primary posting-import-page__save-button"
        type="button"
        aria-describedby={isCardCreationUncertain ? recoveryMessage : undefined}
        onClick={() => handleCardRecovery(createCardFromSelectedPosting)}
        disabled={isReadingObserved || !canCreateCard}
      >
        {getSaveButtonLabel()}
      </button>}
      {canStartNewImportAfterRecovery && <button
        type="button"
        aria-describedby={recoveryMessage}
        aria-disabled={isCheckingCardRecovery}
        onClick={() => handleCardRecovery(startNewImportAfterRecovery)}
      >
        Start a new import
      </button>}

      {createdCard && (
        <PostingCardSummary
          card={createdCard}
          isDeleting={isDeletingCreatedCard}
          onOpen={handleOpenCard}
          onDelete={deleteCreatedCard}
        />
      )}

      {openedCard && (
        <PostingCardDetails
          card={openedCard}
          onClose={handleCloseCard}
          onUpdate={handleUpdateCard}
          onSavedVersion={handleSavedVersion}
        />
      )}
    </>
  )
}
