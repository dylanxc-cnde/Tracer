import { useEffect, useRef, useState, type ReactNode } from 'react'
import { getObservedCardDraft } from '../../market/observedCardDraft'
import type { ObservedPostingReference } from '../../market/observationNavigation'
import {
  MissingPostingImportError,
  PostingCardCreationUncertainError,
  PostingCardCreationWorkspaceChangedError,
  createPostingCard,
  createPostingImport,
  deletePostingCard,
  parsePostingImport,
} from '../api/postings'
import { getInitialSettings, getProfileWorkspace } from '../../settings/api/settings'
import type { CreatePostingCardRequest, PostingCard } from '../types/postingCard'
import type { PostingImportSource } from '../types/postingImport'
import type { PostingParseResult } from '../types/postingParse'
import { correctPostingCompensation } from '../postingCompensationCorrection'
import type { CompensationRangeDraft } from '../postingCompensationCorrection'
import {
  PostingImportSessionContext,
  type PostingImportSession,
} from './PostingImportSessionContext'
import { clearPendingCardCreation, readPendingCardCreation, storePendingCardCreation } from './pendingCardCreation'

type PostingImportReview = {
  importKey: string | null
  observedSource: { url: string; reference: NonNullable<CreatePostingCardRequest['observed_posting']> } | null
  result: PostingParseResult
  sourceRevision: number
}

type PostingImportReceipt =
  | { phase: 'creating'; deletedImportKeys: Set<string> }
  | { phase: 'unparsed' | 'parsed'; importKey: string; workspaceId: string | null }

type PostingImportSessionProviderProps = {
  children: ReactNode
}

const unnamedRecoveryPosting = 'the previously confirmed posting'

function getImportSource(kind: PostingImportSource['kind'], value: string): PostingImportSource | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  if (kind === 'text') return { kind, text: value, source_url: null }

  try {
    const { protocol } = new URL(trimmed)
    if (protocol === 'http:' || protocol === 'https:') return { kind, url: trimmed }
  } catch {
    return null
  }
  return null
}

function recoveryTitle(request: CreatePostingCardRequest) {
  const title = request.posting.identity.position_title?.value.trim() || unnamedRecoveryPosting
  return request.observed_posting && request.expected_workspace_id ? `${title} (from Market)` : title
}

export function PostingImportSessionProvider({
  children,
}: PostingImportSessionProviderProps) {
  const [sourceKind, setSourceKind] = useState<PostingImportSource['kind']>('text')
  const [sourceValues, setSourceValues] = useState({ text: '', url: '' })
  const [isAnalyzingPosting, setIsAnalyzingPosting] = useState(false)
  const [review, setReview] = useState<PostingImportReview | null>(null)
  const [importSessionError, setImportSessionError] = useState<string | null>(null)
  const [selectedPostingIndex, setSelectedPostingIndex] = useState<number | null>(null)
  const [compensationCorrections, setCompensationCorrections] = useState<PostingImportSession['compensationCorrections']>({})
  const [isCreatingCard, setIsCreatingCard] = useState(false)
  const [restoredRequest] = useState(readPendingCardCreation)
  const [recoveredPosting, setRecoveredPosting] = useState<CreatePostingCardRequest | null>(null)
  const [isCheckingCardRecovery, setIsCheckingCardRecovery] = useState(restoredRequest !== null)
  const [cardCreationRecoveryTitle, setCardCreationRecoveryTitle] = useState<string | null>(null)
  const [createdCard, setCreatedCard] = useState<PostingCard | null>(null)
  const [isDeletingCreatedCard, setIsDeletingCreatedCard] = useState(false)
  const sourceRevision = useRef(0)
  const importActionPending = useRef(false)
  const importReceipt = useRef<PostingImportReceipt | null>(null)
  const uncertainCardRequest = useRef<CreatePostingCardRequest | null>(restoredRequest)

  const isCardCreationUncertain = isCheckingCardRecovery || cardCreationRecoveryTitle !== null
  const sourceValue = sourceValues[sourceKind]
  const importSource = getImportSource(sourceKind, sourceValue)
  const parseResult = review?.result ?? null
  const selectedPosting = selectedPostingIndex === null ? undefined : parseResult?.postings[selectedPostingIndex]
  const postingToSave = selectedPosting && selectedPostingIndex !== null
    ? correctPostingCompensation(selectedPosting.details, compensationCorrections[selectedPostingIndex] ?? {})
    : null

  useEffect(() => {
    if (!restoredRequest) return
    let active = true
    void getInitialSettings().then(settings => {
      if (!active) return
      if (getProfileWorkspace(settings) === restoredRequest.expected_workspace_id) {
        setRecoveredPosting(restoredRequest)
        setCardCreationRecoveryTitle(recoveryTitle(restoredRequest))
      } else {
        clearPendingCardCreation()
        uncertainCardRequest.current = null
        setImportSessionError(new PostingCardCreationWorkspaceChangedError().message)
      }
      setIsCheckingCardRecovery(false)
    }, () => {
      if (!active) return
      // The guarded request can be retried without exposing the saved title.
      setCardCreationRecoveryTitle(unnamedRecoveryPosting)
      setIsCheckingCardRecovery(false)
    })
    return () => { active = false }
  }, [restoredRequest])

  function clearReview() {
    setReview(null)
    setSelectedPostingIndex(null)
    setCompensationCorrections({})
  }

  function invalidateSourceReview() {
    sourceRevision.current += 1
    importReceipt.current = null
    clearReview()
    setImportSessionError(null)
  }

  function selectPostingSource(kind: PostingImportSource['kind']) {
    if (uncertainCardRequest.current || kind === sourceKind) return
    setSourceKind(kind)
    invalidateSourceReview()
  }

  function updatePostingSource(value: string) {
    if (uncertainCardRequest.current || value === sourceValue) return
    setSourceValues(values => ({ ...values, [sourceKind]: value }))
    invalidateSourceReview()
  }

  function loadPostingLink(value: string) {
    if (uncertainCardRequest.current || (sourceKind === 'url' && value === sourceValue && !review?.observedSource)) return
    setSourceKind('url')
    setSourceValues(values => ({ ...values, url: value }))
    invalidateSourceReview()
  }

  async function reviewObservedPosting(source: ObservedPostingReference, signal: AbortSignal) {
    if (importActionPending.current || uncertainCardRequest.current) return false
    const submittedRevision = sourceRevision.current
    importActionPending.current = true
    try {
      const result = await getObservedCardDraft(source, signal)
      if (signal.aborted) return false
      if (submittedRevision !== sourceRevision.current) {
        throw new Error('Your draft changed while reading the observed facts. Review them again to replace it.')
      }

      const currentReceipt = importReceipt.current
      const receipt = currentReceipt?.phase !== 'creating' && sourceKind === 'url' && sourceValue === source.sourceUrl
        ? currentReceipt : null
      invalidateSourceReview()
      importReceipt.current = receipt
      setSourceKind('url')
      setSourceValues(values => ({ ...values, url: source.sourceUrl }))
      setCreatedCard(null)
      setReview({
        importKey: receipt?.importKey ?? null,
        observedSource: {
          url: source.sourceUrl,
          reference: { file_sha256: source.fileSha256, posting_id: source.postingId },
        },
        result,
        sourceRevision: sourceRevision.current,
      })
      return true
    } finally {
      importActionPending.current = false
    }
  }

  function selectPostingCandidate(postingIndex: number) {
    if (importActionPending.current || uncertainCardRequest.current || createdCard !== null) return
    setSelectedPostingIndex(postingIndex)
  }

  function correctCandidateCompensation(postingIndex: number, entryIndex: number, range: CompensationRangeDraft) {
    if (importActionPending.current || uncertainCardRequest.current || createdCard !== null) return
    setCompensationCorrections(corrections => ({
      ...corrections,
      [postingIndex]: { ...corrections[postingIndex], [entryIndex]: range },
    }))
  }

  async function analyzePosting() {
    if (importActionPending.current || uncertainCardRequest.current || !importSource) return

    const submittedRevision = sourceRevision.current
    importActionPending.current = true
    setIsAnalyzingPosting(true)
    clearReview()
    setImportSessionError(null)
    setCreatedCard(null)

    try {
      const receipt = importReceipt.current
      let savedImport = receipt?.phase === 'unparsed' ? receipt : null
      if (!savedImport) {
        const pendingReceipt: PostingImportReceipt = { phase: 'creating', deletedImportKeys: new Set() }
        importReceipt.current = pendingReceipt
        const postingImport = await createPostingImport(importSource)
        if (submittedRevision !== sourceRevision.current) return

        const importKey = postingImport.import_key
        if (pendingReceipt.deletedImportKeys.has(importKey)) throw new MissingPostingImportError()
        // A manual retry can reuse this saved source if parsing fails.
        savedImport = { phase: 'unparsed', importKey, workspaceId: postingImport.workspaceId }
        importReceipt.current = savedImport
      }

      const result = await parsePostingImport(savedImport.importKey)
      if (submittedRevision !== sourceRevision.current) return

      importReceipt.current = { ...savedImport, phase: 'parsed' }
      setReview({ importKey: savedImport.importKey, observedSource: null, result, sourceRevision: submittedRevision })
    } catch (caughtError: unknown) {
      if (submittedRevision !== sourceRevision.current) return
      if (importReceipt.current?.phase === 'creating' || caughtError instanceof MissingPostingImportError) {
        importReceipt.current = null
      }
      if (caughtError instanceof Error) {
        setImportSessionError(caughtError.message)
      } else {
        setImportSessionError('Something went wrong.')
      }
    } finally {
      importActionPending.current = false
      setIsAnalyzingPosting(false)
    }
  }

  async function storeObservedImport(url: string, revision: number) {
    const pendingReceipt: PostingImportReceipt = { phase: 'creating', deletedImportKeys: new Set() }
    importReceipt.current = pendingReceipt
    try {
      const { import_key: importKey, workspaceId } = await createPostingImport({ kind: 'url', url })
      if (pendingReceipt.deletedImportKeys.has(importKey)) throw new MissingPostingImportError()
      if (sourceRevision.current === revision) {
        importReceipt.current = { phase: 'unparsed', importKey, workspaceId }
        setReview(current => current?.sourceRevision === revision ? { ...current, importKey } : current)
      }
      return importKey
    } catch {
      if (importReceipt.current === pendingReceipt) importReceipt.current = null
      throw new Error('Could not confirm the observed source was stored. The Card has not been submitted.')
    }
  }

  async function createCardFromSelectedPosting() {
    if (importActionPending.current || createdCard !== null || isCheckingCardRecovery) return
    const pending = uncertainCardRequest.current
    if (!pending && (!review || review.sourceRevision !== sourceRevision.current || !postingToSave)) return

    importActionPending.current = true
    setIsCreatingCard(true)
    setImportSessionError(null)
    let request = pending

    try {
      if (!request && review && postingToSave) {
        const importKey = review.importKey ?? (review.observedSource
          ? await storeObservedImport(review.observedSource.url, review.sourceRevision) : null)
        if (!importKey || review.sourceRevision !== sourceRevision.current) return
        const receipt = importReceipt.current
        const workspaceId = receipt?.phase !== 'creating' && receipt?.importKey === importKey ? receipt.workspaceId : null
        request = {
          creation_id: crypto.randomUUID(),
          import_key: importKey,
          posting: structuredClone(postingToSave),
          posting_alias: null,
          user_notes: null,
          tags: [],
          ...(review.observedSource ? { observed_posting: review.observedSource.reference } : {}),
          ...(workspaceId ? { expected_workspace_id: workspaceId } : {}),
        }
        storePendingCardCreation(request)
      }
      if (!request) return
      const card = await createPostingCard(request, pending !== null)
      setCreatedCard(card)
      uncertainCardRequest.current = null
      if (request.expected_workspace_id) clearPendingCardCreation()
      setRecoveredPosting(null)
      setCardCreationRecoveryTitle(null)
    } catch (caughtError: unknown) {
      if (caughtError instanceof PostingCardCreationUncertainError && request) {
        uncertainCardRequest.current = request
        setCardCreationRecoveryTitle(request === restoredRequest && !recoveredPosting
          ? unnamedRecoveryPosting : recoveryTitle(request))
      } else {
        uncertainCardRequest.current = null
        if (request?.expected_workspace_id) clearPendingCardCreation()
        setRecoveredPosting(null)
        setCardCreationRecoveryTitle(null)
        const receipt = importReceipt.current
        if (request && caughtError instanceof MissingPostingImportError && receipt?.phase !== 'creating'
          && receipt?.importKey === request.import_key) {
          if (review?.observedSource) clearObservedImport()
          else invalidateSourceReview()
        }
      }
      if (caughtError instanceof Error) {
        setImportSessionError(caughtError.message)
      } else {
        setImportSessionError('Something went wrong while saving the card.')
      }
    } finally {
      importActionPending.current = false
      setIsCreatingCard(false)
    }
  }

  async function deleteCreatedCard(cardKey: string) {
    const confirmed = window.confirm(
      'Delete this posting card? This cannot be undone.',
    )

    if (!confirmed) {
      return
    }

    setIsDeletingCreatedCard(true)
    setImportSessionError(null)

    try {
      await deletePostingCard(cardKey)
      syncPostingCardDeletion(cardKey)
    } catch (caughtError: unknown) {
      if (caughtError instanceof Error) {
        setImportSessionError(caughtError.message)
      } else {
        setImportSessionError('Something went wrong while deleting the card.')
      }
    } finally {
      setIsDeletingCreatedCard(false)
    }
  }

  function syncPostingCardDeletion(cardKey: string) {
    setCreatedCard((currentCard) =>
      currentCard?.card_key === cardKey ? null : currentCard,
    )
  }

  function syncPostingCardUpdate(card: PostingCard) {
    setCreatedCard((currentCard) =>
      currentCard?.card_key === card.card_key ? card : currentCard,
    )
  }

  function clearObservedImport() {
    importReceipt.current = null
    setReview(current => current && { ...current, importKey: null })
  }

  function syncPostingImportDeletion(deletedImportKey: string) {
    const receipt = importReceipt.current
    if (receipt?.phase === 'creating') {
      // History can delete the stored import before its create receipt arrives.
      receipt.deletedImportKeys.add(deletedImportKey)
    } else if (receipt?.importKey === deletedImportKey) {
      if (review?.observedSource) clearObservedImport()
      else invalidateSourceReview()
    }
  }

  const session: PostingImportSession = {
    sourceKind,
    sourceValue,
    canAnalyzePosting: importSource !== null,
    isAnalyzingPosting,
    parseResult,
    importSessionError,
    selectedPostingIndex,
    compensationCorrections,
    canCreateCard: (postingToSave !== null || isCardCreationUncertain) && !isCheckingCardRecovery && !isCreatingCard && createdCard === null,
    isCreatingCard,
    isCardCreationUncertain,
    isCheckingCardRecovery,
    recoveredPosting,
    cardCreationRecoveryTitle,
    createdCard,
    isDeletingCreatedCard,
    selectPostingSource,
    updatePostingSource,
    loadPostingLink,
    reviewObservedPosting,
    isObservedReview: review?.observedSource != null,
    selectPostingCandidate,
    correctCandidateCompensation,
    analyzePosting,
    createCardFromSelectedPosting,
    deleteCreatedCard,
    syncPostingCardDeletion,
    syncPostingCardUpdate,
    syncPostingImportDeletion,
  }

  return (
    <PostingImportSessionContext.Provider value={session}>
      {children}
    </PostingImportSessionContext.Provider>
  )
}
