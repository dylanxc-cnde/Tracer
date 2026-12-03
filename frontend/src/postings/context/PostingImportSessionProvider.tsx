import { useEffect, useRef, useState, type ReactNode } from 'react'
import { getObservedCardDraft } from '../../market/observedCardDraft'
import type { ObservedPostingReference } from '../../market/observationNavigation'
import {
  MissingPostingImportError,
  PostingParseError,
  PostingCardCreationGoneError,
  PostingCardCreationReceiptNotFoundError,
  PostingCardCreationUncertainError,
  PostingCardCreationWorkspaceChangedError,
  createPostingCard,
  createPostingImport,
  deletePostingCard,
  deletePostingCardInWorkspace,
  parsePostingImport,
  readCardCreationWorkspace,
  readPostingCardCreationReceipt,
} from '../api/postings'
import type { CreatePostingCardRequest, PostingCard } from '../types/postingCard'
import type { PostingImportRequest, PostingImportSource } from '../types/postingImport'
import type { PostingParseResult } from '../types/postingParse'
import { correctPostingCompensation } from '../postingCompensationCorrection'
import type { CompensationRangeDraft } from '../postingCompensationCorrection'
import {
  PostingImportSessionContext,
  type PostingImportSession,
} from './PostingImportSessionContext'
import { clearPendingCardCreation, readPendingCardCreation, storePendingCardCreation } from './pendingCardCreation'
import { inspectPendingCardWorkspace, pendingCardRecovery } from './cardCreationRecovery'
import { postingCardEditWorkspace } from '../cardEditWorkspace'

type PostingImportReview = {
  importKey: string | null
  observedSource: { url: string; reference: NonNullable<CreatePostingCardRequest['observed_posting']>; workspaceFile?: string } | null
  result: PostingParseResult
  sourceRevision: number
}

type PostingImportReceipt =
  | { phase: 'creating'; deletedImportKeys: Set<string> }
  | { phase: 'unparsed' | 'parsed'; importKey: string; workspaceId: string | null; workspaceFile: string | null }

type PostingImportSessionProviderProps = {
  children: ReactNode
}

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

export function PostingImportSessionProvider({
  children,
}: PostingImportSessionProviderProps) {
  const [sourceKind, setSourceKind] = useState<PostingImportSource['kind']>('text')
  const [sourceValues, setSourceValues] = useState({ text: '', url: '' })
  const [isAnalyzingPosting, setIsAnalyzingPosting] = useState(false)
  const [review, setReview] = useState<PostingImportReview | null>(null)
  const [importSessionError, setImportSessionError] = useState<string | null>(null)
  const [postingParseProblem, setPostingParseProblem] = useState<PostingParseError['kind'] | null>(null)
  const [selectedPostingIndex, setSelectedPostingIndex] = useState<number | null>(null)
  const [compensationCorrections, setCompensationCorrections] = useState<PostingImportSession['compensationCorrections']>({})
  const [isCreatingCard, setIsCreatingCard] = useState(false)
  const [restoredRequest] = useState(readPendingCardCreation)
  const [isCheckingCardRecovery, setIsCheckingCardRecovery] = useState(restoredRequest !== null)
  const [recovery, setRecovery] = useState<ReturnType<typeof pendingCardRecovery> | null>(null)
  const [createdCard, setCreatedCard] = useState<PostingCard | null>(null)
  const [isDeletingCreatedCard, setIsDeletingCreatedCard] = useState(false)
  const sourceRevision = useRef(0)
  const importActionPending = useRef(false)
  const importReceipt = useRef<PostingImportReceipt | null>(null)
  const uncertainCardRequest = useRef<CreatePostingCardRequest | null>(restoredRequest)

  const isCardCreationUncertain = isCheckingCardRecovery || recovery !== null
  const isRecoveryDraftHidden = isCheckingCardRecovery || (recovery !== null && recovery.action !== 'retry')
  const sourceValue = sourceValues[sourceKind]
  const importSource = getImportSource(sourceKind, sourceValue)
  const parseResult = review?.result ?? null
  const selectedPosting = selectedPostingIndex === null ? undefined : parseResult?.postings[selectedPostingIndex]
  const postingToSave = selectedPosting && selectedPostingIndex !== null
    ? correctPostingCompensation(selectedPosting.details, compensationCorrections[selectedPostingIndex] ?? {})
    : null

  useEffect(() => {
    if (!restoredRequest) return
    const controller = new AbortController()
    async function check() {
      await Promise.resolve()
      if (controller.signal.aborted || !restoredRequest) return
      const scope = await inspectPendingCardWorkspace(restoredRequest, { signal: controller.signal })
      if (controller.signal.aborted) return
      setRecovery(pendingCardRecovery(scope, restoredRequest, true))
      setIsCheckingCardRecovery(false)
    }
    void check()
    return () => controller.abort()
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
    setPostingParseProblem(null)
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
        && (!source.workspaceFile || currentReceipt?.workspaceFile === source.workspaceFile)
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
          workspaceFile: source.workspaceFile,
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

  async function analyzePosting(source = importSource) {
    if (importActionPending.current || uncertainCardRequest.current || !source) return

    const submittedRevision = sourceRevision.current
    importActionPending.current = true
    setIsAnalyzingPosting(true)
    clearReview()
    setImportSessionError(null)
    setPostingParseProblem(null)
    setCreatedCard(null)

    try {
      const receipt = importReceipt.current
      let savedImport = receipt?.phase === 'unparsed' ? receipt : null
      if (!savedImport) {
        const pendingReceipt: PostingImportReceipt = { phase: 'creating', deletedImportKeys: new Set() }
        importReceipt.current = pendingReceipt
        const postingImport = await createPostingImport(source)
        if (submittedRevision !== sourceRevision.current) return

        const importKey = postingImport.import_key
        if (pendingReceipt.deletedImportKeys.has(importKey)) throw new MissingPostingImportError()
        // A manual retry can reuse this saved source if parsing fails.
        savedImport = { phase: 'unparsed', importKey, workspaceId: postingImport.workspaceId, workspaceFile: postingImport.workspaceFile }
        importReceipt.current = savedImport
      }

      const result = await parsePostingImport(savedImport.importKey)
      if (submittedRevision !== sourceRevision.current) return

      importReceipt.current = { ...savedImport, phase: result.postings.length ? 'parsed' : 'unparsed' }
      setReview({ importKey: savedImport.importKey, observedSource: null, result, sourceRevision: submittedRevision })
    } catch (caughtError: unknown) {
      if (submittedRevision !== sourceRevision.current) return
      if (importReceipt.current?.phase === 'creating' || caughtError instanceof MissingPostingImportError) {
        importReceipt.current = null
      }
      if (caughtError instanceof PostingParseError) setPostingParseProblem(caughtError.kind)
      else if (caughtError instanceof Error) setImportSessionError(caughtError.message)
      else setPostingParseProblem('parseRetry')
    } finally {
      importActionPending.current = false
      setIsAnalyzingPosting(false)
    }
  }

  function retryPostingImport(request: PostingImportRequest) {
    if (importActionPending.current || uncertainCardRequest.current) return false
    const { source } = request
    invalidateSourceReview()
    setSourceKind(source.kind)
    setSourceValues(values => source.kind === 'url' ? { ...values, url: source.url } : { ...values, text: source.text })
    importReceipt.current = { phase: 'unparsed', importKey: request.import_key, workspaceId: null, workspaceFile: null }
    void analyzePosting(source)
    return true
  }

  async function storeObservedImport(url: string, revision: number, workspaceFile?: string) {
    const pendingReceipt: PostingImportReceipt = { phase: 'creating', deletedImportKeys: new Set() }
    importReceipt.current = pendingReceipt
    try {
      const { import_key: importKey, workspaceId, workspaceFile: receiptFile } = await createPostingImport({ kind: 'url', url }, workspaceFile)
      if (pendingReceipt.deletedImportKeys.has(importKey)) throw new MissingPostingImportError()
      if (sourceRevision.current === revision) {
        importReceipt.current = { phase: 'unparsed', importKey, workspaceId, workspaceFile: receiptFile }
        setReview(current => current?.sourceRevision === revision ? { ...current, importKey } : current)
      }
      return importKey
    } catch (error) {
      if (importReceipt.current === pendingReceipt) importReceipt.current = null
      if (error instanceof PostingCardCreationWorkspaceChangedError) {
        throw new Error('The local workspace changed. Return to the original workspace before saving this Card.')
      }
      throw new Error('Could not confirm the observed source was stored. The Card has not been submitted.')
    }
  }

  async function reconcileLegacyReceipt(request: CreatePostingCardRequest, restartFile?: string): Promise<boolean> {
    let checkedFile: string | undefined
    try {
      const scope = await readCardCreationWorkspace()
      if (scope.workspaceId === request.expected_workspace_id) {
        setRecovery(pendingCardRecovery('verified', request, request === restoredRequest))
        return false
      }
      if (restartFile && scope.workspaceFile !== restartFile) {
        setRecovery(pendingCardRecovery('legacy-different', request, false,
          'The local workspace changed again. Check for a matching save receipt here before starting a new import.'))
        return false
      }
      checkedFile = scope.workspaceFile
      const card = await readPostingCardCreationReceipt(request, checkedFile)
      retireRecoveryDraft(request, card)
      return true
    } catch (caughtError: unknown) {
      if (caughtError instanceof PostingCardCreationGoneError) {
        retireRecoveryDraft(request, null)
        setImportSessionError(request.observed_posting
          ? 'This Card was deleted. Open Market and review the posting again to create a new Card.'
          : 'This Card was deleted. Enter the posting source and analyze it again to create a new Card.')
        return true
      }
      if (checkedFile && caughtError instanceof PostingCardCreationReceiptNotFoundError) {
        if (restartFile) {
          retireRecoveryDraft(request, null)
          return true
        }
        setRecovery({
          ...pendingCardRecovery('legacy-different', request, false,
            'No matching save receipt was found in this workspace. Return to the original workspace to recover the previous save, or clear this confirmation from this tab to start a new import. A save in another workspace may still exist.'),
          restartFile: checkedFile,
        })
        return false
      }
      setRecovery(pendingCardRecovery('legacy-different', request, false,
        'Could not verify a matching save receipt here. Check again or return to the original workspace.'))
      return false
    }
  }

  async function startNewImportAfterRecovery() {
    const request = uncertainCardRequest.current
    const restartFile = recovery?.restartFile
    if (!request || !restartFile || importActionPending.current) return false

    importActionPending.current = true
    setIsCheckingCardRecovery(true)
    try {
      return await reconcileLegacyReceipt(request, restartFile)
    } finally {
      importActionPending.current = false
      setIsCheckingCardRecovery(false)
    }
  }

  async function createCardFromSelectedPosting() {
    if (importActionPending.current || createdCard !== null || isCheckingCardRecovery) return
    const pending = uncertainCardRequest.current
    if (!pending && (!review || review.sourceRevision !== sourceRevision.current || !postingToSave)) return

    importActionPending.current = true
    setImportSessionError(null)
    let request = pending

    try {
      if (pending && recovery?.action === 'check-receipt') {
        setIsCheckingCardRecovery(true)
        return await reconcileLegacyReceipt(pending)
      }
      if (pending?.expected_workspace_id) {
        setIsCheckingCardRecovery(true)
        const scope = await inspectPendingCardWorkspace(pending, { fresh: true })
        if (scope !== 'verified' || recovery?.action === 'check-workspace') {
          setRecovery(pendingCardRecovery(scope, pending, pending === restoredRequest))
          return
        }
        setIsCheckingCardRecovery(false)
      }
      setIsCreatingCard(true)
      if (!request && review && postingToSave) {
        const importKey = review.importKey ?? (review.observedSource
          ? await storeObservedImport(review.observedSource.url, review.sourceRevision, review.observedSource.workspaceFile) : null)
        if (!importKey || review.sourceRevision !== sourceRevision.current) return
        const receipt = importReceipt.current
        const scope = receipt?.phase !== 'creating' && receipt?.importKey === importKey ? receipt : null
        request = {
          creation_id: crypto.randomUUID(),
          import_key: importKey,
          posting: structuredClone(postingToSave),
          posting_alias: null,
          user_notes: null,
          tags: [],
          ...(review.observedSource ? { observed_posting: review.observedSource.reference } : {}),
          ...(scope?.workspaceId ? { expected_workspace_id: scope.workspaceId } : {}),
          ...(scope?.workspaceFile ? { expected_workspace_file: scope.workspaceFile } : {}),
        }
        storePendingCardCreation(request)
      }
      if (!request) return
      const card = await createPostingCard(request, pending !== null)
      finishCardCreation(request, card)
    } catch (caughtError: unknown) {
      if (request && caughtError instanceof PostingCardCreationGoneError) {
        finishCardCreation(request, null)
        const hasCurrentDraft = review?.sourceRevision === sourceRevision.current && postingToSave !== null
        setImportSessionError(hasCurrentDraft
          ? 'This Card was deleted. Confirm and save to create a new Card.'
          : request.observed_posting
            ? 'This Card was deleted. Open Market and review the posting again to create a new Card.'
            : 'This Card was deleted. Enter the posting source and analyze it again to create a new Card.')
        return
      }
      if (request?.expected_workspace_id && caughtError instanceof PostingCardCreationWorkspaceChangedError) {
        uncertainCardRequest.current = request
        setRecovery(pendingCardRecovery(request.expected_workspace_file ? 'different' : 'legacy-different', request, false))
        return
      }
      if (caughtError instanceof PostingCardCreationUncertainError && request) {
        uncertainCardRequest.current = request
        setRecovery(pendingCardRecovery('verified', request, request === restoredRequest))
      } else {
        finishCardCreation(request, null)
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
      setIsCheckingCardRecovery(false)
      setIsCreatingCard(false)
    }
  }

  function retireRecoveryDraft(request: CreatePostingCardRequest, card: PostingCard | null) {
    invalidateSourceReview()
    setSourceKind('text')
    setSourceValues({ text: '', url: '' })
    finishCardCreation(request, card)
  }

  function finishCardCreation(request: CreatePostingCardRequest | null, card: PostingCard | null) {
    uncertainCardRequest.current = null
    if (request?.expected_workspace_id) clearPendingCardCreation()
    setRecovery(null)
    if (card) setCreatedCard(card)
  }

  async function deleteCreatedCard(cardKey: string) {
    if (!createdCard || createdCard.card_key !== cardKey) return
    const workspaceFile = postingCardEditWorkspace(createdCard)
    const confirmed = window.confirm(
      'Delete this posting card? This cannot be undone.',
    )

    if (!confirmed) {
      return
    }

    setIsDeletingCreatedCard(true)
    setImportSessionError(null)

    try {
      if (workspaceFile === null) await deletePostingCard(cardKey)
      else await deletePostingCardInWorkspace(createdCard)
      syncPostingCardDeletion(cardKey, workspaceFile)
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

  function syncPostingCardDeletion(cardKey: string, workspaceFile: string | null = null) {
    setCreatedCard((currentCard) =>
      currentCard?.card_key === cardKey && postingCardEditWorkspace(currentCard) === workspaceFile ? null : currentCard,
    )
  }

  function syncPostingCardUpdate(card: PostingCard) {
    setCreatedCard((currentCard) =>
      currentCard?.card_key === card.card_key && postingCardEditWorkspace(currentCard) === postingCardEditWorkspace(card)
        ? card : currentCard,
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
    sourceKind: isRecoveryDraftHidden ? 'text' : sourceKind,
    sourceValue: isRecoveryDraftHidden ? '' : sourceValue,
    canAnalyzePosting: !isRecoveryDraftHidden && importSource !== null,
    isAnalyzingPosting,
    parseResult: isRecoveryDraftHidden ? null : parseResult,
    importSessionError,
    postingParseProblem,
    retryPostingImport,
    selectedPostingIndex: isRecoveryDraftHidden ? null : selectedPostingIndex,
    compensationCorrections: isRecoveryDraftHidden ? {} : compensationCorrections,
    canCreateCard: (postingToSave !== null || isCardCreationUncertain) && !isCheckingCardRecovery && !isCreatingCard && createdCard === null,
    isCreatingCard,
    isCardCreationUncertain,
    isCheckingCardRecovery,
    isRecoveryDraftHidden,
    recoveredPosting: isRecoveryDraftHidden ? null : recovery?.posting ?? null,
    cardCreationRecoveryTitle: isRecoveryDraftHidden ? null : recovery?.title ?? null,
    cardCreationRecoveryAction: recovery?.action ?? null,
    cardCreationRecoveryMessage: recovery?.message ?? null,
    canStartNewImportAfterRecovery: recovery?.restartFile != null,
    createdCard,
    isDeletingCreatedCard,
    selectPostingSource,
    updatePostingSource,
    loadPostingLink,
    reviewObservedPosting,
    isObservedReview: !isRecoveryDraftHidden && review?.observedSource != null,
    selectPostingCandidate,
    correctCandidateCompensation,
    analyzePosting: () => analyzePosting(),
    createCardFromSelectedPosting,
    startNewImportAfterRecovery,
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
