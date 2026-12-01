import { useEffect, useId, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { PostingCardResponsibility } from '../../../../postings/types/postingCard'
import type { FactOrigin } from '../../../../postings/types/postingDetails'
import type { PostingCardConflict, PostingCardConflictChoices } from '../editor/PostingCardDraftRebase'
import type { PostingCardRecovery } from '../editor/usePostingCardSave'
import './PostingCardSaveError.css'

type RecoveryProps = {
  recovery: PostingCardRecovery
  isReading: boolean
  saveButton: RefObject<HTMLButtonElement | null>
  onRead: () => void
  onUseSavedVersion: () => void
  onReviewChanges: () => void
  onApplyChoices: (choices: PostingCardConflictChoices) => void
  onDiscard: () => void
}

function readActionLabel(recovery: Extract<PostingCardRecovery, { state: 'needs-read' }>) {
  if (recovery.readIssue === 'workspace-changed' || recovery.readIssue === 'workspace-unverified') {
    return 'Check original workspace'
  }
  return recovery.reason === 'uncertain' ? 'Read saved Card' : 'Read latest Card'
}

function recoveryTitle(recovery: PostingCardRecovery) {
  switch (recovery.state) {
    case 'needs-read':
      if (recovery.readIssue === 'workspace-changed') return 'The local workspace changed.'
      if (recovery.readIssue === 'workspace-unverified') return 'The original workspace could not be verified.'
      if (recovery.reason === 'uncertain') return 'Save outcome unknown.'
      if (recovery.reason === 'unversioned') return 'A current Card revision is needed.'
      return 'The Card changed while you were editing.'
    case 'retry-available':
      return 'The saved Card is unchanged.'
    case 'saved-version':
      return recovery.matchesSubmission ? 'The saved Card matches the submitted changes.' : 'The saved Card has different changes.'
    case 'choose':
      return 'Choose a value for each field changed in both versions.'
    case 'draft-ready':
      return recovery.hasChanges ? 'Your draft includes the latest saved changes.' : 'Your draft matches the saved Card.'
  }
}

function recoveryMessage(recovery: PostingCardRecovery) {
  switch (recovery.state) {
    case 'needs-read':
      if (recovery.readIssue === 'workspace-changed' || recovery.readIssue === 'workspace-unverified') {
        return 'Your draft is still here. Reopen its original workspace, then check it again before saving.'
      }
      if (recovery.readIssue === 'request') return 'Could not read the saved Card. Your draft is still here. Try reading it again.'
      if (recovery.readIssue === 'unversioned') return 'The server did not provide a revision. Your draft is still here. Try again after the server updates.'
      return recovery.reason === 'uncertain'
        ? 'Read the saved Card before saving again. Your draft is still here.'
        : 'Read the latest Card to review changes. Your draft is still here.'
    case 'retry-available':
      return 'Your draft is still here. You can save it again.'
    case 'saved-version':
      return 'Using the saved version replaces this draft with the current Card.'
    case 'choose':
      return 'Fields edited in only one version are kept. Applying choices updates your draft.'
    case 'draft-ready':
      return recovery.hasChanges ? 'Review the draft, then save when ready.' : null
  }
}

function describeValue(value: PostingCardConflict['mine'], origins?: readonly (FactOrigin | null)[]): string {
  if (value === null || (Array.isArray(value) && value.length === 0)) return 'Empty'
  if (!Array.isArray(value)) return String(value)
  if (value.every(item => item === null || typeof item === 'number')) {
    return `Minimum ${value[0] ?? 'empty'} · maximum ${value[1] ?? 'empty'}`
  }
  return value.map((item, index) => {
    if (typeof item !== 'object' || item === null) return String(item)
    if ('item_rule' in item) {
      const items = item.items.map(({ name, category, is_example }) => `${name} (${category}${is_example ? ', example' : ''})`).join(', ')
      return `${item.importance}, ${item.item_rule.replaceAll('_', ' ')}: ${items}`
    }
    return [
      item.compensation_type.replaceAll('_', ' '),
      item.minimum_amount === null ? null : `minimum ${item.minimum_amount}`,
      item.maximum_amount === null ? null : `maximum ${item.maximum_amount}`,
      item.currency, item.period, item.pay_basis.replaceAll('_', ' '),
      ...item.applicable_groups, item.payment_conditions,
      origins?.[index] === 'source' ? 'From source' : origins?.[index] === 'user_defined' ? 'User-entered' : null,
    ].filter(part => part !== null).join(' · ')
  }).join('\n')
}

function markWhitespace(value: string) {
  const marks: Record<string, string> = { ' ': '␠', '\t': '⇥', '\n': '↵', '\r': '␍' }
  return value.replace(/\s/g, space => marks[space] ?? `[U+${space.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`)
}

function describeResponsibilityFacts(facts: readonly PostingCardResponsibility[], showWhitespace: boolean) {
  if (facts.length === 0) return 'Empty'
  return facts.map(({ origin, value }) =>
    `${showWhitespace ? markWhitespace(value) : value} · ${origin === 'source' ? 'From source' : 'User-entered'}`).join('\n')
}

function ConflictChoices({
  conflicts, onApplyChoices,
}: { conflicts: PostingCardConflict[]; onApplyChoices: RecoveryProps['onApplyChoices'] }) {
  const groupId = useId()
  const [choices, setChoices] = useState<PostingCardConflictChoices>({})
  const complete = conflicts.every(({ key }) => choices[key] !== undefined)

  return <>
    <div className="posting-card-save-recovery__choices">
      {conflicts.map(({ key, name, mine, saved, responsibilityFacts, compensationOrigins }) => {
        const mineText = describeValue(mine, compensationOrigins?.mine)
        const savedText = describeValue(saved, compensationOrigins?.saved)
        const formattingOnly = mineText !== savedText &&
          mineText.trim().replace(/\s+/g, ' ') === savedText.trim().replace(/\s+/g, ' ')
        const sourceUnavailable = responsibilityFacts?.sourceUnavailable || compensationOrigins?.sourceUnavailable
        const mineLabel = sourceUnavailable ? 'Keep my draft with missing sources as user-entered' : 'Keep my draft'
        return <fieldset key={key}>
          <legend>{name}</legend>
          {formattingOnly && <p className="posting-card-save-error__hint">Spaces are shown as ␠. Tabs and line breaks are marked.</p>}
          {sourceUnavailable && <p className="posting-card-save-error__hint">
            Keeping your draft marks entries whose source is unavailable as user-entered.
          </p>}
          {([
            { choice: 'mine', label: mineLabel, text: mineText },
            { choice: 'saved', label: 'Keep the saved value', text: savedText },
          ] as const).map(({ choice, label, text }) => <label key={choice}>
            <input type="radio" name={`${groupId}-${key}`} value={choice}
              checked={choices[key] === choice}
              onChange={() => setChoices({ ...choices, [key]: choice })} />
            <span><strong>{label}</strong><span>{responsibilityFacts
              ? describeResponsibilityFacts(responsibilityFacts[choice], formattingOnly)
              : formattingOnly ? markWhitespace(text) : text}</span></span>
          </label>)}
        </fieldset>
      })}
    </div>
    <button type="button" className="button--primary" disabled={!complete} onClick={() => onApplyChoices(choices)}>
      Apply choices to draft
    </button>
  </>
}

export function PostingCardSaveRecovery({
  recovery, isReading, saveButton, onRead, onUseSavedVersion, onReviewChanges, onApplyChoices, onDiscard,
}: RecoveryProps) {
  const action = useRef<HTMLButtonElement>(null)
  const title = useRef<HTMLParagraphElement>(null)
  const shouldMoveFocus = useRef(true)
  const { state } = recovery
  const readyToSave = state === 'retry-available' || (state === 'draft-ready' && recovery.hasChanges)

  useEffect(() => {
    if (isReading || !shouldMoveFocus.current) return
    const nextAction = readyToSave ? saveButton.current : action.current ?? title.current
    nextAction?.focus()
  }, [state, isReading, readyToSave, saveButton])

  function handleRead() {
    if (isReading) return
    shouldMoveFocus.current = document.activeElement === action.current
    onRead()
  }

  const message = recoveryMessage(recovery)
  return <div className="posting-card-save-error posting-card-save-recovery" data-state={state}>
    <div className="posting-card-save-error__content" role={state === 'needs-read' ? 'alert' : 'status'}>
      <p className="posting-card-save-error__title" ref={title} tabIndex={-1}>{recoveryTitle(recovery)}</p>
      {message !== null && <p className="posting-card-save-error__message">{message}</p>}
    </div>
    {state === 'choose' && <ConflictChoices conflicts={recovery.rebase.conflicts} onApplyChoices={onApplyChoices} />}
    {state !== 'retry-available' && state !== 'draft-ready' && <div className="posting-card-save-recovery__actions">
      {state === 'needs-read' ? <button ref={action} type="button" className="button--primary" onClick={handleRead}
        aria-disabled={isReading} onBlur={event => { if (event.relatedTarget) shouldMoveFocus.current = false }}>
        {isReading ? 'Reading saved Card…' : readActionLabel(recovery)}
      </button> : <>
        {state === 'saved-version' && !recovery.matchesSubmission && <button type="button" onClick={onReviewChanges}>Review changes</button>}
        <button ref={state === 'saved-version' ? action : undefined} type="button" onClick={onUseSavedVersion}>Use saved version</button>
      </>}
      <button type="button" onClick={onDiscard}>Discard draft and close</button>
    </div>}
  </div>
}
