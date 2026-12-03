import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { isApplicationDate } from '../home/api/applicationAssessment'
import type { MatchRecord } from '../profile/types/profileMatch'
import { createDecision, DecisionError, getDecision, matchesDecisionRequest } from './decisions'
import type { CreateDecision, DecisionAction, DecisionObservationRef, DecisionSide, MarketDecision } from './decisions'
import { SavedDecisionDetails } from './MarketSavedDecisions'
import { formatDay } from './observations'
import {
  clearPendingDecision, isLegacyDecisionOnlyInThisTab, readPendingDecision, reservePendingDecision, retryKeepingLegacyDecision,
} from './pendingDecision'
import type { DecisionPair, PendingDecision } from './pendingDecision'

type ComparedMatches = Record<DecisionSide, MatchRecord>
type Attempt = PendingDecision & { state: 'check' | 'retry'; keepDraft?: boolean }
type Display = Record<DecisionSide, string>
type Observation = DecisionObservationRef & { observedOn: string; publisher: string }

function evaluationRef({ card_key, match_id, revision }: MatchRecord) {
  return { card_key, match_id, revision }
}

function selectedSide(request: CreateDecision, pair: DecisionPair): DecisionSide {
  return request[request.chosen_side].card_key === pair.reference ? 'reference' : 'related'
}

export function MarketDecisionForm({ compared, pair, jobs, observation, workspace, onReloadComparison }: {
  compared: ComparedMatches | null
  pair: DecisionPair
  jobs: Display
  observation?: Observation
  workspace: string
  onReloadComparison: () => void
}) {
  const [restored] = useState(() => readPendingDecision(workspace, pair))
  const [chosen, setChosen] = useState<DecisionSide | ''>(restored ? selectedSide(restored.request, pair) : '')
  const [action, setAction] = useState<DecisionAction | ''>(restored?.request.action ?? '')
  const [reason, setReason] = useState(restored?.request.reason ?? '')
  const [revisit, setRevisit] = useState(restored?.request.revisit_on ?? '')
  const [saved, setSaved] = useState<{ receipt: MarketDecision; keepDraft?: boolean } | null>(null)
  const [attempt, setAttempt] = useState<Attempt | null>(restored ? { ...restored, state: 'check' } : null)
  const [onlyInThisTab, setOnlyInThisTab] = useState(() => isLegacyDecisionOnlyInThisTab(workspace, pair))
  const [feedback, setFeedback] = useState<string | null>(null)
  const [needsReviews, setNeedsReviews] = useState(false)
  const [busy, setBusy] = useState(false)
  const fieldId = useId()
  const active = useRef<AbortController>(null)
  const reasonInput = useRef<HTMLTextAreaElement>(null)
  const recoveryButton = useRef<HTMLButtonElement>(null)

  useEffect(() => () => active.current?.abort(), [])

  async function confirm(pending: PendingDecision | Attempt) {
    const { request } = pending
    const recovering = 'state' in pending ? pending : null
    const check = recovering?.state === 'check'
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setFeedback(null)
    try {
      if (!check) {
        const reserved = await reservePendingDecision(workspace, pair, pending, controller.signal, recovering?.state === 'retry')
        if (controller.signal.aborted) return
        if (!reserved) {
          setFeedback('The browser could not keep this confirmation for recovery. Try again.')
          return
        }
        if (reserved.request.decision_id !== request.decision_id) {
          setAttempt({ ...reserved, state: 'check', keepDraft: true })
          return
        }
      }
      const receipt = check ? await getDecision(request.decision_id, workspace, controller.signal)
        : await createDecision(request, workspace, controller.signal)
      if (controller.signal.aborted) return
      if (receipt && !matchesDecisionRequest(receipt, request)) {
        throw new DecisionError('The saved decision differs from this confirmation. Review Saved decisions before another write.', true)
      }
      if (receipt) {
        await clearPendingDecision(workspace, pair, request.decision_id)
        if (controller.signal.aborted) return
        setOnlyInThisTab(isLegacyDecisionOnlyInThisTab(workspace, pair))
        setSaved({ receipt, keepDraft: recovering?.keepDraft })
        setAttempt(null)
      } else {
        setAttempt({ ...pending, state: 'retry' })
        setFeedback('This workspace has no saved decision for this confirmation. You can retry the same save.')
      }
    } catch (failure) {
      if (controller.signal.aborted) return
      const known = failure instanceof DecisionError ? failure : null
      setNeedsReviews(known?.code === 'market.decision_inputs_changed')
      // Rejection by a different workspace cannot settle a pending write to the original one.
      const checkOriginal = check || known?.uncertain || (recovering && known?.code === 'market.decision_workspace_changed')
      if (!checkOriginal) await clearPendingDecision(workspace, pair, request.decision_id)
      if (controller.signal.aborted) return
      setAttempt(checkOriginal ? { ...pending, state: 'check' } : null)
      setFeedback(failure instanceof Error ? failure.message : 'Could not confirm the decision. Try again.')
    } finally {
      if (active.current === controller) active.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (active.current || attempt || needsReviews || !compared || !chosen || !action || !isApplicationDate(revisit)) return
    const trimmedReason = reason.trim()
    if (!trimmedReason) {
      setFeedback('Enter your reason before confirming.')
      reasonInput.current?.focus()
      return
    }
    const selectedObservation = chosen === 'reference' ? observation : undefined
    const request: CreateDecision = {
      decision_id: crypto.randomUUID(),
      reference: evaluationRef(compared.reference),
      related: evaluationRef(compared.related),
      chosen_side: chosen,
      action,
      reason: trimmedReason,
      revisit_on: revisit,
      ...(selectedObservation && {
        observation: { file_sha256: selectedObservation.file_sha256, posting_id: selectedObservation.posting_id },
      }),
    }
    const pending = { request, ...(selectedObservation && {
      observed: { observedOn: selectedObservation.observedOn, publisher: selectedObservation.publisher },
    }) }
    void confirm(pending)
  }

  const earlier = attempt?.keepDraft ? attempt.request : null
  const displayedRequest = earlier ? undefined : attempt?.request
  const displayedChoice = displayedRequest ? selectedSide(displayedRequest, pair) : chosen
  const displayedObservation = displayedRequest ? attempt?.observed : chosen === 'reference' ? observation : undefined

  return <details className="market-decisions__form" open={restored ? true : undefined}>
    <summary>Save a comparison decision</summary>
    {saved ? <>
      <p role="status">Decision and one Home task saved.</p>
      <SavedDecisionDetails saved={saved.receipt} workspace={workspace} />
      <button type="button" className="market-page__action" onClick={() => {
        setSaved(null)
        if (!saved.keepDraft) {
          setChosen('')
          setAction('')
          setReason('')
          setRevisit('')
        }
      }}>{saved.keepDraft ? 'Resume your draft' : 'Make another decision'}</button>
    </> : <form aria-label="Comparison decision" onSubmit={submit}>
      {(!compared || needsReviews) && !attempt && <>
        <p>Both reviews need the same current Profile, Goal and rules before you can save a decision.</p>
        <button type="button" className="market-page__action" onClick={() => {
          setNeedsReviews(false)
          setFeedback(null)
          onReloadComparison()
        }}>Reload comparison reviews</button>
      </>}
      <fieldset disabled={busy || Boolean(attempt) || needsReviews || !compared} className="market-decisions__fields">
        <legend>Job to act on</legend>
        <label><input type="radio" name="decision-job" required checked={displayedChoice === 'reference'}
          onChange={() => setChosen('reference')} />Reference job · {jobs.reference}</label>
        <label><input type="radio" name="decision-job" required checked={displayedChoice === 'related'}
          onChange={() => setChosen('related')} />Compared job · {jobs.related}</label>
        {displayedObservation && <p>{displayedObservation.publisher} · Observed <time dateTime={displayedObservation.observedOn}>
          {formatDay(displayedObservation.observedOn)}
        </time></p>}
        <div className="market-decisions__field">
          <label htmlFor={`${fieldId}-action`}>Decision</label>
          <select id={`${fieldId}-action`} required value={displayedRequest?.action ?? action} onChange={event => setAction(event.target.value === 'follow_up' ? 'follow_up'
            : event.target.value === 'later' ? 'later' : '')}>
            <option value="">Choose a decision</option>
            <option value="follow_up">Follow up</option>
            <option value="later">Decide later</option>
          </select>
        </div>
        <div className="market-decisions__field">
          <label htmlFor={`${fieldId}-reason`}>Reason</label>
          <textarea id={`${fieldId}-reason`} ref={reasonInput} required maxLength={1000} rows={3}
            value={displayedRequest?.reason ?? reason} onChange={event => setReason(event.target.value)} />
        </div>
        <div className="market-decisions__field">
          <label htmlFor={`${fieldId}-date`}>Revisit date</label>
          <input id={`${fieldId}-date`} required type="date" value={displayedRequest?.revisit_on ?? revisit} onChange={event => setRevisit(event.target.value)} />
        </div>
        <button type="submit" className="market-page__action">Confirm decision and create task</button>
      </fieldset>
      {earlier && <section aria-label="Earlier confirmation" className="market-decisions__detail">
        <h4>Earlier confirmation</h4>
        <p>{jobs[selectedSide(earlier, pair)]} · {earlier.action === 'follow_up' ? 'Follow up' : 'Decide later'} · Revisit{' '}
          <time dateTime={earlier.revisit_on}>{formatDay(earlier.revisit_on)}</time></p>
        <p className="market-decisions__reason">{earlier.reason}</p>
        {attempt?.observed && <p>{attempt.observed.publisher} · Observed <time dateTime={attempt.observed.observedOn}>
          {formatDay(attempt.observed.observedOn)}
        </time></p>}
        <p>Check this confirmation before you submit your draft.</p>
      </section>}
      {busy && <p role="status">{attempt ? 'Checking your confirmation…' : 'Saving decision…'}</p>}
      {feedback && <p role="alert" className="market-page__error">{feedback}</p>}
      {onlyInThisTab && <>
        <p role="alert" className="market-page__error">
          An earlier confirmation is only in this tab. Check the saved decision or retry saving its recovery details before closing this tab.
        </p>
        <button type="button" className="market-page__action" disabled={busy} onClick={() => {
          const kept = retryKeepingLegacyDecision(workspace, pair)
          setOnlyInThisTab(!kept)
          if (kept) (recoveryButton.current ?? reasonInput.current)?.focus()
        }}>Retry saving recovery details</button>
      </>}
      {attempt?.state === 'check' && !earlier && !feedback && !busy && <p role="status">Check this earlier confirmation before saving.</p>}
      {attempt && <button type="button" className="market-page__action" ref={recoveryButton} disabled={busy}
        onClick={() => void confirm(attempt)}>
        {attempt.state === 'check' ? 'Check saved decision' : 'Retry same save'}
      </button>}
      {earlier && <button type="button" className="market-page__action" disabled={busy} onClick={() => {
        setAttempt(null)
        setFeedback(null)
        requestAnimationFrame(() => reasonInput.current?.focus())
      }}>Back to your draft</button>}
    </form>}
  </details>
}
