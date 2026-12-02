import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { isApplicationDate } from '../home/api/applicationAssessment'
import type { MatchRecord } from '../profile/types/profileMatch'
import { createDecision, DecisionError, getDecision, matchesDecisionRequest } from './decisions'
import type { CreateDecision, DecisionAction, DecisionObservationRef, DecisionSide, MarketDecision } from './decisions'
import { SavedDecisionDetails } from './MarketSavedDecisions'
import { formatDay } from './observations'

type ComparedMatches = Record<DecisionSide, MatchRecord>
type Attempt = { request: CreateDecision; state: 'check' | 'retry' }
type Display = Record<DecisionSide, string>
type Observation = DecisionObservationRef & { observedOn: string; publisher: string }

function evaluationRef({ card_key, match_id, revision }: MatchRecord) {
  return { card_key, match_id, revision }
}

export function MarketDecisionForm({ compared, jobs, observation, workspace, onReloadComparison }: {
  compared: ComparedMatches | null
  jobs: Display
  observation?: Observation
  workspace: string
  onReloadComparison: () => void
}) {
  const [chosen, setChosen] = useState<DecisionSide | ''>('')
  const [action, setAction] = useState<DecisionAction | ''>('')
  const [reason, setReason] = useState('')
  const [revisit, setRevisit] = useState('')
  const [saved, setSaved] = useState<MarketDecision | null>(null)
  const [attempt, setAttempt] = useState<Attempt | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [needsReviews, setNeedsReviews] = useState(false)
  const [busy, setBusy] = useState(false)
  const fieldId = useId()
  const active = useRef<AbortController>(null)
  const reasonInput = useRef<HTMLTextAreaElement>(null)

  useEffect(() => () => active.current?.abort(), [])

  async function confirm(request: CreateDecision, check: boolean) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setFeedback(null)
    try {
      const receipt = check ? await getDecision(request.decision_id, workspace, controller.signal)
        : await createDecision(request, workspace, controller.signal)
      if (controller.signal.aborted) return
      if (receipt && !matchesDecisionRequest(receipt, request)) {
        throw new DecisionError('The saved decision differs from this confirmation. Review Saved decisions before another write.', true)
      }
      if (receipt) {
        setSaved(receipt)
        setAttempt(null)
      } else {
        setAttempt({ request, state: 'retry' })
        setFeedback('This workspace has no saved decision for this confirmation. You can retry the same save.')
      }
    } catch (failure) {
      if (controller.signal.aborted) return
      const known = failure instanceof DecisionError ? failure : null
      setNeedsReviews(known?.code === 'market.decision_inputs_changed')
      // Rejection by a different workspace cannot settle a pending write to the original one.
      const checkOriginal = check || known?.uncertain || (attempt && known?.code === 'market.decision_workspace_changed')
      setAttempt(checkOriginal ? { request, state: 'check' } : null)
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
    void confirm({
      decision_id: crypto.randomUUID(),
      reference: evaluationRef(compared.reference),
      related: evaluationRef(compared.related),
      chosen_side: chosen,
      action,
      reason: trimmedReason,
      revisit_on: revisit,
      ...(chosen === 'reference' && observation && {
        observation: { file_sha256: observation.file_sha256, posting_id: observation.posting_id },
      }),
    }, false)
  }

  return <details className="market-decisions__form">
    <summary>Save a comparison decision</summary>
    {saved ? <>
      <p role="status">Decision and one Home task saved.</p>
      <SavedDecisionDetails saved={saved} workspace={workspace} />
      <button type="button" className="market-page__action" onClick={() => {
        setSaved(null)
        setChosen('')
        setAction('')
        setReason('')
        setRevisit('')
      }}>Make another decision</button>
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
        <label><input type="radio" name="decision-job" required checked={chosen === 'reference'}
          onChange={() => setChosen('reference')} />Reference job · {jobs.reference}</label>
        <label><input type="radio" name="decision-job" required checked={chosen === 'related'}
          onChange={() => setChosen('related')} />Compared job · {jobs.related}</label>
        {chosen === 'reference' && observation && <p>{observation.publisher} · Observed <time dateTime={observation.observedOn}>
          {formatDay(observation.observedOn)}
        </time></p>}
        <div className="market-decisions__field">
          <label htmlFor={`${fieldId}-action`}>Decision</label>
          <select id={`${fieldId}-action`} required value={action} onChange={event => setAction(event.target.value === 'follow_up' ? 'follow_up'
            : event.target.value === 'later' ? 'later' : '')}>
            <option value="">Choose a decision</option>
            <option value="follow_up">Follow up</option>
            <option value="later">Decide later</option>
          </select>
        </div>
        <div className="market-decisions__field">
          <label htmlFor={`${fieldId}-reason`}>Reason</label>
          <textarea id={`${fieldId}-reason`} ref={reasonInput} required maxLength={1000} rows={3}
            value={reason} onChange={event => setReason(event.target.value)} />
        </div>
        <div className="market-decisions__field">
          <label htmlFor={`${fieldId}-date`}>Revisit date</label>
          <input id={`${fieldId}-date`} required type="date" value={revisit} onChange={event => setRevisit(event.target.value)} />
        </div>
        <button type="submit" className="market-page__action">Confirm decision and create task</button>
      </fieldset>
      {busy && <p role="status">{attempt ? 'Checking your confirmation…' : 'Saving decision…'}</p>}
      {feedback && <p role="alert" className="market-page__error">{feedback}</p>}
      {attempt && <button type="button" className="market-page__action" disabled={busy}
        onClick={() => void confirm(attempt.request, attempt.state === 'check')}>
        {attempt.state === 'check' ? 'Check saved decision' : 'Retry same save'}
      </button>}
    </form>}
  </details>
}
