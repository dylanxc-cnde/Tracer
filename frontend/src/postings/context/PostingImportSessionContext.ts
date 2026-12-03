import { createContext } from 'react'
import type { ObservedPostingReference } from '../../market/observationNavigation'
import type { CompensationCorrections, CompensationRangeDraft } from '../postingCompensationCorrection'
import type { CreatePostingCardRequest, PostingCard } from '../types/postingCard'
import type { PostingImportRequest, PostingImportSource } from '../types/postingImport'
import type { PostingParseResult } from '../types/postingParse'
import type { RecoveryAction } from './cardCreationRecovery'

export type PostingImportSession = {
  sourceKind: PostingImportSource['kind']
  sourceValue: string
  canAnalyzePosting: boolean
  isAnalyzingPosting: boolean
  parseResult: PostingParseResult | null
  importSessionError: string | null
  postingParseProblem: 'key' | 'configuration' | 'parseRetry' | null
  retryPostingImport: (request: PostingImportRequest) => boolean
  selectedPostingIndex: number | null
  compensationCorrections: Partial<Record<number, CompensationCorrections>>
  canCreateCard: boolean
  isCreatingCard: boolean
  isCardCreationUncertain: boolean
  isCheckingCardRecovery: boolean
  isRecoveryDraftHidden: boolean
  recoveredPosting: CreatePostingCardRequest | null
  cardCreationRecoveryTitle: string | null
  cardCreationRecoveryAction: RecoveryAction | null
  cardCreationRecoveryMessage: string | null
  canStartNewImportAfterRecovery: boolean
  createdCard: PostingCard | null
  isDeletingCreatedCard: boolean
  selectPostingSource: (kind: PostingImportSource['kind']) => void
  updatePostingSource: (value: string) => void
  loadPostingLink: (value: string) => void
  reviewObservedPosting: (source: ObservedPostingReference, signal: AbortSignal) => Promise<boolean>
  isObservedReview: boolean
  selectPostingCandidate: (postingIndex: number) => void
  correctCandidateCompensation: (postingIndex: number, entryIndex: number, range: CompensationRangeDraft) => void
  analyzePosting: () => Promise<void>
  createCardFromSelectedPosting: () => Promise<boolean | undefined>
  startNewImportAfterRecovery: () => Promise<boolean>
  deleteCreatedCard: (cardKey: string) => Promise<void>
  syncPostingCardDeletion: (cardKey: string, workspaceFile?: string | null) => void
  syncPostingCardUpdate: (card: PostingCard) => void
  syncPostingImportDeletion: (importKey: string) => void
}

export const PostingImportSessionContext =
  createContext<PostingImportSession | null>(null)
