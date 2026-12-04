import { useEffect, useRef, useState } from 'react'
import {
  getPostingCard, MissingPostingCardError, PostingCardEditWorkspaceError, PostingCardInvalidFieldsError, PostingCardRevisionConflictError, PostingCardUpdateUncertainError,
} from '../../../../postings/api/postings'
import { useCardDetailCopy } from '../cardDetailCopy'
import { postingCardEditWorkspace } from '../../../../postings/cardEditWorkspace'
import type {
  PostingCard, PostingCardUpdate, PostingCardUpdateExpectations, UpdatePostingCardFields, UpdatePostingCardRequest,
} from '../../../../postings/types/postingCard'
import {
  getSavedPostingCardFields, savedCompensationOriginsMatch, savedResponsibilitiesMatch,
} from '../../../../postings/postingCardFieldComparisons'
import type { PostingCardUserDraft } from './PostingCardDraft'
import { createCardUserDraft } from './PostingCardDraftCreator'
import { createPostingCardUpdateRequest, projectCompensationEdit, projectResponsibilityEdits } from './PostingCardDraftRequest'
import {
  applyPostingCardConflictChoices, getPostingCardChangedFields, getPostingCardIntentFields,
  hasCompensationEdits, hasResponsibilityEdits, preparePostingCardRebase,
} from './PostingCardDraftRebase'
import type { PostingCardConflictChoices } from './PostingCardDraftRebase'

type ChangedFields = UpdatePostingCardRequest['changed_fields']
type SaveAttempt = {
  baseline: PostingCard; draft: PostingCardUserDraft; changedFields: ChangedFields
  expected: PostingCardUpdateExpectations
}
type Reason = 'uncertain' | 'changed' | 'unversioned'
type ReadIssue = 'request' | 'unversioned' | PostingCardEditWorkspaceError['issue'] | null
type Rebase = ReturnType<typeof preparePostingCardRebase>

export type PostingCardRecovery =
  | { state: 'needs-read'; reason: Reason; attempt: SaveAttempt; readIssue: ReadIssue }
  | { state: 'saved-version'; card: PostingCard; attempt: SaveAttempt; rebase: Rebase; matchesSubmission: boolean }
  | { state: 'choose'; card: PostingCard; attempt: SaveAttempt; rebase: Rebase }
  | { state: 'draft-ready'; hasChanges: boolean }
  | { state: 'retry-available' }

type SaveOptions = {
  card: PostingCard
  updateCard: PostingCardUpdate
  onSavedVersion?: (card: PostingCard) => void
  onComplete: (card: PostingCard) => void
  onRebase: (card: PostingCard, draft: PostingCardUserDraft, retained: ChangedFields) => void
}

export function usePostingCardSave({ card, updateCard, onSavedVersion, onComplete, onRebase }: SaveOptions) {
  const { copy } = useCardDetailCopy()
  const [saveError, setSaveError] = useState<string | null>(null)
  const [recovery, setRecovery] = useState<PostingCardRecovery | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [isReading, setIsReading] = useState(false)
  const active = useRef(false)
  const inFlight = useRef(false)
  const readController = useRef<AbortController | null>(null)
  const isRecoveryLocked = recovery?.state === 'needs-read' || recovery?.state === 'choose' || recovery?.state === 'saved-version'

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      readController.current?.abort()
    }
  }, [])

  function resetFeedback() {
    setSaveError(null)
    setRecovery(null)
  }

  function askForRead(reason: Reason, attempt: SaveAttempt, readIssue: ReadIssue = null) {
    setRecovery({ state: 'needs-read', reason, attempt, readIssue })
  }

  async function save(submitted: UpdatePostingCardFields, changedFields: ChangedFields, draft: PostingCardUserDraft) {
    if (inFlight.current || isRecoveryLocked) return

    const edits = changedFields.includes('responsibilities') ? projectResponsibilityEdits(draft.responsibilities) : undefined
    const compensation = changedFields.includes('compensation_entries')
      ? projectCompensationEdit(card, draft.compensationEntries, submitted.compensation_entries) : undefined
    const expected = {
      workspaceFile: postingCardEditWorkspace(card),
      responsibilities: edits?.map(({ value, origin }) => ({ value, origin })),
      compensationOrigins: compensation?.origins,
      compensationKeys: compensation?.keys,
      compensationBaselineKeys: compensation ? card.compensation_lineage?.map(row => row.key) : undefined,
    }
    const attempt = { baseline: card, draft, changedFields, expected }
    resetFeedback()
    if (card.revision === undefined) {
      askForRead('unversioned', attempt)
      return
    }

    inFlight.current = true
    setIsSaving(true)
    try {
      const updatedCard = await updateCard(card.card_key, {
        ...submitted, expected_revision: card.revision, changed_fields: changedFields,
        ...(edits && { responsibility_indices: edits.map(item => item.index) }),
        ...(compensation && { compensation_indices: compensation.indices }),
      }, expected)
      if (active.current) onComplete(updatedCard)
    } catch (error) {
      if (!active.current) return

      if (error instanceof PostingCardUpdateUncertainError) {
        askForRead('uncertain', attempt)
      } else if (error instanceof PostingCardRevisionConflictError) {
        askForRead('changed', attempt)
      } else if (error instanceof PostingCardEditWorkspaceError) {
        askForRead('changed', attempt, error.issue)
      } else if (error instanceof PostingCardInvalidFieldsError) {
        setSaveError(copy('invalidFields'))
      } else if (error instanceof MissingPostingCardError) {
        setSaveError(copy('cardUnavailable'))
      } else {
        setSaveError(copy('saveRetry'))
      }
    } finally {
      inFlight.current = false
      if (active.current) setIsSaving(false)
    }
  }

  function rebaseDraft(saved: PostingCard, draft: PostingCardUserDraft, retained: ChangedFields) {
    const originalDraft = createPostingCardUpdateRequest(createCardUserDraft(saved), 'raw')
    const rawDraft = createPostingCardUpdateRequest(draft, 'raw')
    const submitted = createPostingCardUpdateRequest(draft)
    const pending = getPostingCardIntentFields({
      baseline: getSavedPostingCardFields(saved), originalDraft, draft: rawDraft,
      submitted, retained,
      responsibilitiesChanged: hasResponsibilityEdits(saved, draft),
      compensationOriginsChanged: hasCompensationEdits(saved, draft, submitted.compensation_entries),
    })
    const edited = getPostingCardChangedFields(originalDraft, rawDraft)
    onRebase(saved, draft, pending.filter(key => !edited.includes(key)))
    onSavedVersion?.(saved)
    return pending.length > 0
  }

  function reviewChanges(saved: PostingCard, attempt: SaveAttempt, rebase: Rebase) {
    if (rebase.conflicts.length > 0) {
      setRecovery({ state: 'choose', card: saved, attempt, rebase })
    } else {
      const hasChanges = rebaseDraft(saved, rebase.merged, attempt.changedFields)
      setRecovery({ state: 'draft-ready', hasChanges })
    }
  }

  async function readSavedCard() {
    if (inFlight.current || recovery?.state !== 'needs-read') return

    const controller = new AbortController()
    readController.current = controller
    inFlight.current = true
    setIsReading(true)
    try {
      const { baseline, draft, changedFields, expected } = recovery.attempt
      const saved = await getPostingCard(baseline.card_key, controller.signal, expected.workspaceFile ?? null)
      if (controller.signal.aborted) return
      if (saved.revision === undefined) {
        setRecovery({ ...recovery, readIssue: 'unversioned' })
        return
      }

      if (baseline.revision !== undefined && saved.revision < baseline.revision) {
        setRecovery({ ...recovery, readIssue: 'request' })
        return
      }

      const rebase = preparePostingCardRebase(baseline, saved, draft, changedFields, expected)
      if (recovery.reason !== 'uncertain') {
        reviewChanges(saved, recovery.attempt, rebase)
        return
      }

      const matchesSubmission = !rebase.hasPendingEdits
      const matchesBaseline = saved.revision === baseline.revision &&
        savedResponsibilitiesMatch(saved, baseline.posting.role_content.responsibilities) &&
        savedCompensationOriginsMatch(saved, baseline.posting.compensation.entries.map(entry => entry.origin)) &&
        getPostingCardChangedFields(getSavedPostingCardFields(baseline), getSavedPostingCardFields(saved)).length === 0
      if (!matchesSubmission && matchesBaseline) {
        rebaseDraft(saved, rebase.draft, changedFields)
        setRecovery({ state: 'retry-available' })
      } else {
        setRecovery({ state: 'saved-version', card: saved, attempt: recovery.attempt, rebase, matchesSubmission })
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setRecovery({ ...recovery, readIssue: error instanceof PostingCardEditWorkspaceError ? error.issue : 'request' })
      }
    } finally {
      readController.current = null
      inFlight.current = false
      if (active.current) setIsReading(false)
    }
  }

  function reviewSavedVersion() {
    if (inFlight.current || recovery?.state !== 'saved-version') return
    reviewChanges(recovery.card, recovery.attempt, recovery.rebase)
  }

  function applyConflictChoices(choices: PostingCardConflictChoices) {
    if (inFlight.current || recovery?.state !== 'choose' ||
      !recovery.rebase.conflicts.every(({ key }) => choices[key] !== undefined)) return

    const { card, attempt, rebase } = recovery
    const retained = attempt.changedFields.filter(key => {
      const conflictKey = key === 'weekly_hours_maximum' ? 'weekly_hours_minimum' : key
      return choices[conflictKey] !== 'saved'
    })
    const draft = applyPostingCardConflictChoices(rebase.merged, rebase.draft, rebase.conflicts, choices)
    const hasChanges = rebaseDraft(card, draft, retained)
    setRecovery({ state: 'draft-ready', hasChanges })
  }

  function useSavedVersion() {
    if (inFlight.current || (recovery?.state !== 'saved-version' && recovery?.state !== 'choose')) return

    onSavedVersion?.(recovery.card)
    onComplete(recovery.card)
    resetFeedback()
  }

  return {
    saveError, setSaveError, recovery, isSaving, isReading, isRecoveryLocked,
    resetFeedback, save, readSavedCard, useSavedVersion, reviewSavedVersion, applyConflictChoices,
    abortRead: () => readController.current?.abort(),
  }
}
