import { useRef, useState, type ReactNode } from 'react'
import {
  MissingPostingImportError,
  PostingCardCreationUncertainError,
  createPostingCard,
  createPostingImport,
  deletePostingCard,
  parsePostingImport,
} from '../api/postings'
import type { CreatePostingCardRequest, PostingCard } from '../types/postingCard'
import type { PostingImportSource } from '../types/postingImport'
import type { PostingParseResult } from '../types/postingParse'
import { correctPostingCompensation } from '../postingCompensationCorrection'
import type { CompensationRangeDraft } from '../postingCompensationCorrection'
import {
  PostingImportSessionContext,
  type PostingImportSession,
} from './PostingImportSessionContext'

type PostingImportReview = {
  importKey: string
  result: PostingParseResult
  sourceRevision: number
}

type PostingImportReceipt =
  | { phase: 'creating'; deletedImportKeys: Set<string> }
  | { phase: 'unparsed' | 'parsed'; importKey: string }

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
  const [selectedPostingIndex, setSelectedPostingIndex] = useState<number | null>(null)
  const [compensationCorrections, setCompensationCorrections] = useState<PostingImportSession['compensationCorrections']>({})
  const [isCreatingCard, setIsCreatingCard] = useState(false)
  const [cardCreationRecoveryTitle, setCardCreationRecoveryTitle] = useState<string | null>(null)
  const [createdCard, setCreatedCard] = useState<PostingCard | null>(null)
  const [isDeletingCreatedCard, setIsDeletingCreatedCard] = useState(false)
  const sourceRevision = useRef(0)
  const importActionPending = useRef(false)
  const importReceipt = useRef<PostingImportReceipt | null>(null)
  const uncertainCardRequest = useRef<CreatePostingCardRequest | null>(null)

  const isCardCreationUncertain = cardCreationRecoveryTitle !== null
  const sourceValue = sourceValues[sourceKind]
  const importSource = getImportSource(sourceKind, sourceValue)
  const parseResult = review?.result ?? null
  const selectedPosting = selectedPostingIndex === null ? undefined : parseResult?.postings[selectedPostingIndex]
  const postingToSave = selectedPosting && selectedPostingIndex !== null
    ? correctPostingCompensation(selectedPosting.details, compensationCorrections[selectedPostingIndex] ?? {})
    : null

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
    if (uncertainCardRequest.current || (sourceKind === 'url' && value === sourceValue)) return
    setSourceKind('url')
    setSourceValues(values => ({ ...values, url: value }))
    invalidateSourceReview()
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
      let importKey = receipt?.phase === 'unparsed' ? receipt.importKey : null
      if (importKey === null) {
        const pendingReceipt: PostingImportReceipt = { phase: 'creating', deletedImportKeys: new Set() }
        importReceipt.current = pendingReceipt
        const postingImport = await createPostingImport(importSource)
        if (submittedRevision !== sourceRevision.current) return

        importKey = postingImport.import_key
        if (pendingReceipt.deletedImportKeys.has(importKey)) throw new MissingPostingImportError()
        // A manual retry can reuse this saved source if parsing fails.
        importReceipt.current = { phase: 'unparsed', importKey }
      }

      const result = await parsePostingImport(importKey)
      if (submittedRevision !== sourceRevision.current) return

      importReceipt.current = { phase: 'parsed', importKey }
      setReview({ importKey, result, sourceRevision: submittedRevision })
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

  async function createCardFromSelectedPosting() {
    if (importActionPending.current || createdCard !== null) return
    const pending = uncertainCardRequest.current
    let request = pending
    if (request === null) {
      if (review === null || review.sourceRevision !== sourceRevision.current || postingToSave === null) return
      request = {
        creation_id: crypto.randomUUID(),
        import_key: review.importKey,
        posting: structuredClone(postingToSave),
        posting_alias: null,
        user_notes: null,
        tags: [],
      }
    }

    importActionPending.current = true
    setIsCreatingCard(true)
    setImportSessionError(null)

    try {
      const card = await createPostingCard(request, pending !== null)
      setCreatedCard(card)
      uncertainCardRequest.current = null
      setCardCreationRecoveryTitle(null)
    } catch (caughtError: unknown) {
      if (caughtError instanceof PostingCardCreationUncertainError) {
        uncertainCardRequest.current = request
        setCardCreationRecoveryTitle(request.posting.identity.position_title?.value.trim() || 'the previously confirmed posting')
      } else {
        uncertainCardRequest.current = null
        setCardCreationRecoveryTitle(null)
        if (caughtError instanceof MissingPostingImportError && importReceipt.current?.phase === 'parsed'
          && importReceipt.current.importKey === request.import_key) invalidateSourceReview()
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

  function syncPostingImportDeletion(deletedImportKey: string) {
    const receipt = importReceipt.current
    if (receipt?.phase === 'creating') {
      // History can delete the stored import before its create receipt arrives.
      receipt.deletedImportKeys.add(deletedImportKey)
    } else if (receipt?.importKey === deletedImportKey) {
      invalidateSourceReview()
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
    canCreateCard: (postingToSave !== null || isCardCreationUncertain) && !isCreatingCard && createdCard === null,
    isCreatingCard,
    isCardCreationUncertain,
    cardCreationRecoveryTitle,
    createdCard,
    isDeletingCreatedCard,
    selectPostingSource,
    updatePostingSource,
    loadPostingLink,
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
