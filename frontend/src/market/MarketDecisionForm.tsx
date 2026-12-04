import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { isApplicationDate } from '../home/api/applicationAssessment'
import { formatDate } from '../presentation'
import type { MatchRecord } from '../profile/types/profileMatch'
import { createDecision, DecisionError, getDecision, matchesDecisionRequest } from './decisions'
import type { CreateDecision, DecisionAction, DecisionObservationRef, DecisionSide, MarketDecision } from './decisions'
import { SavedDecisionDetails } from './MarketSavedDecisions'
import { useMarketDecisionCopy, type MarketDecisionCopy } from './marketDecisionCopy'
import {
  clearPendingDecision, isLegacyDecisionOnlyInThisTab, readPendingDecision, reservePendingDecision, retryKeepingLegacyDecision,
} from './pendingDecision'
import type { DecisionPair, PendingDecision } from './pendingDecision'

type ComparedMatches = Record<DecisionSide, MatchRecord>
type Attempt = PendingDecision & { state: 'check' | 'retry'; keepDraft?: boolean }
type Display = Record<DecisionSide, string>
type Observation = DecisionObservationRef & { observedOn: string; publisher: string }
type Feedback = Parameters<MarketDecisionCopy>[0]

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
  const { language, copy } = useMarketDecisionCopy()
  const [restored] = useState(() => readPendingDecision(workspace, pair))
  const [chosen, setChosen] = useState<DecisionSide | ''>(restored ? selectedSide(restored.request, pair) : '')
  const [action, setAction] = useState<DecisionAction | ''>(restored?.request.action ?? '')
  const [reason, setReason] = useState(restored?.request.reason ?? '')
  const [revisit, setRevisit] = useState(restored?.request.revisit_on ?? '')
  const [saved, setSaved] = useState<{ receipt: MarketDecision; keepDraft?: boolean } | null>(null)
  const [attempt, setAttempt] = useState<Attempt | null>(restored ? { ...restored, state: 'check' } : null)
  const [onlyInThisTab, setOnlyInThisTab] = useState(() => isLegacyDecisionOnlyInThisTab(workspace, pair))
  const [feedback, setFeedback] = useState<Feedback | null>(null)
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
          setFeedback('keepFailed')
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
        setNeedsReviews(false)
        setAttempt({ ...pending, state: 'check' })
        setFeedback('savedDifferent')
        return
      }
      if (receipt) {
        await clearPendingDecision(workspace, pair, request.decision_id)
        if (controller.signal.aborted) return
        setOnlyInThisTab(isLegacyDecisionOnlyInThisTab(workspace, pair))
        setSaved({ receipt, keepDraft: recovering?.keepDraft })
        setAttempt(null)
      } else {
        setAttempt({ ...pending, state: 'retry' })
        setFeedback('noSavedDecision')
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
      setFeedback(known?.code ?? (known?.uncertain ? 'decisionSaveUnknown' : check ? 'decisionCheckFailed' : 'decisionSaveFailed'))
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
      setFeedback('reasonRequired')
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
  const displayedRevisit = displayedRequest?.revisit_on ?? revisit
  const revisitLabel = isApplicationDate(displayedRevisit) ? formatDate(displayedRevisit, language) : null

  return <details className="market-decisions__form" open={restored ? true : undefined}>
    <summary>{copy('saveComparison')}</summary>
    {saved ? <>
      <p role="status">{copy('decisionSaved')}</p>
      <SavedDecisionDetails saved={saved.receipt} workspace={workspace} />
      <button type="button" className="market-page__action" onClick={() => {
        setSaved(null)
        if (!saved.keepDraft) {
          setChosen('')
          setAction('')
          setReason('')
          setRevisit('')
        }
      }}>{copy(saved.keepDraft ? 'resumeDraft' : 'anotherDecision')}</button>
    </> : <form aria-label={copy('comparisonDecision')} onSubmit={submit}>
      {(!compared || needsReviews) && !attempt && <>
        <p>{copy('bothReviews')}</p>
        <button type="button" className="market-page__action" onClick={() => {
          setNeedsReviews(false)
          setFeedback(null)
          onReloadComparison()
        }}>{copy('reloadReviews')}</button>
      </>}
      <fieldset disabled={busy || Boolean(attempt) || needsReviews || !compared} className="market-decisions__fields">
        <legend>{copy('selectJob')}</legend>
        <label><input type="radio" name="decision-job" required checked={displayedChoice === 'reference'}
          onChange={() => setChosen('reference')} />{copy('reference')} · {jobs.reference}</label>
        <label><input type="radio" name="decision-job" required checked={displayedChoice === 'related'}
          onChange={() => setChosen('related')} />{copy('related')} · {jobs.related}</label>
        {displayedObservation && <p>{displayedObservation.publisher} · {copy('observed')} <time dateTime={displayedObservation.observedOn}>
          {formatDate(displayedObservation.observedOn, language)}
        </time></p>}
        <div className="market-decisions__field">
          <label htmlFor={`${fieldId}-action`}>{copy('decision')}</label>
          <select id={`${fieldId}-action`} required value={displayedRequest?.action ?? action} onChange={event => setAction(event.target.value === 'follow_up' ? 'follow_up'
            : event.target.value === 'later' ? 'later' : '')}>
            <option value="">{copy('chooseDecision')}</option>
            <option value="follow_up">{copy('follow_up')}</option>
            <option value="later">{copy('later')}</option>
          </select>
        </div>
        <div className="market-decisions__field">
          <label htmlFor={`${fieldId}-reason`}>{copy('reason')}</label>
          <textarea id={`${fieldId}-reason`} ref={reasonInput} required maxLength={1000} rows={3}
            value={displayedRequest?.reason ?? reason} onChange={event => setReason(event.target.value)} />
        </div>
        <div className="market-decisions__field">
          <label htmlFor={`${fieldId}-date`}>{copy('revisitDate')}</label>
          <input id={`${fieldId}-date`} required type="date" value={displayedRevisit}
            aria-describedby={revisitLabel ? `${fieldId}-date-label` : undefined} onChange={event => setRevisit(event.target.value)} />
          {revisitLabel && <small id={`${fieldId}-date-label`}><time dateTime={displayedRevisit}>{revisitLabel}</time></small>}
        </div>
        <button type="submit" className="market-page__action">{copy('confirmDecision')}</button>
      </fieldset>
      {earlier && <section aria-label={copy('earlierDecision')} className="market-decisions__detail">
        <h4>{copy('earlierDecision')}</h4>
        <p>{jobs[selectedSide(earlier, pair)]} · {copy(earlier.action)} · {copy('revisit')}{' '}
          <time dateTime={earlier.revisit_on}>{formatDate(earlier.revisit_on, language)}</time></p>
        <p className="market-decisions__reason">{earlier.reason}</p>
        {attempt?.observed && <p>{attempt.observed.publisher} · {copy('observed')} <time dateTime={attempt.observed.observedOn}>
          {formatDate(attempt.observed.observedOn, language)}
        </time></p>}
        <p>{copy('checkEarlier')}</p>
      </section>}
      {busy && <p role="status">{copy(attempt ? 'checkingDecision' : 'savingDecision')}</p>}
      {feedback && <p role="alert" className="market-page__error">{copy(feedback)}</p>}
      {onlyInThisTab && <>
        <p role="alert" className="market-page__error">
          {copy('confirmedOnlyInTab')}
        </p>
        <button type="button" className="market-page__action" disabled={busy} onClick={() => {
          const kept = retryKeepingLegacyDecision(workspace, pair)
          setOnlyInThisTab(!kept)
          if (kept) (recoveryButton.current ?? reasonInput.current)?.focus()
        }}>{copy('keepConfirmation')}</button>
      </>}
      {attempt?.state === 'check' && !earlier && !feedback && !busy && <p role="status">{copy('checkBeforeSaving')}</p>}
      {attempt && <button type="button" className="market-page__action" ref={recoveryButton} disabled={busy}
        onClick={() => void confirm(attempt)}>
        {copy(attempt.state === 'check' ? 'checkSavedDecision' : 'retryDecision')}
      </button>}
      {earlier && <button type="button" className="market-page__action" disabled={busy} onClick={() => {
        setAttempt(null)
        setFeedback(null)
        requestAnimationFrame(() => reasonInput.current?.focus())
      }}>{copy('backToDraft')}</button>}
    </form>}
  </details>
}
