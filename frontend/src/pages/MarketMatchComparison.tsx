import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import type { Ref } from 'react'
import { PostingCardMatchEvidence } from '../components/posting-card/details/components/PostingCardMatchEvidence'
import { MarketDecisionForm } from '../market/MarketDecisionForm'
import type { DecisionObservationRef } from '../market/decisions'
import { getPostingCard, MissingPostingCardError, PostingCardEditWorkspaceError } from '../postings/api/postings'
import type { PostingCard } from '../postings/types/postingCard'
import { getPostingMatch, MissingPostingMatchCardError } from '../profile/api/profileMatch'
import { importanceLabels, matchDimensionLabels } from '../profile/types/profileMatch'
import type { MatchView } from '../profile/types/profileMatch'
import { savedJobCompany, savedJobTitle } from './marketJobs'
import './MarketMatchComparison.css'

type Side = 'reference' | 'related'
type MatchRead = { status: 'loading' } | { status: 'failed'; workspace?: boolean } | { status: 'ready'; view: MatchView }
type CardAction = 'follow-up' | 'application'
type ActionRead = { kind: CardAction; status: 'loading' } | { kind: CardAction; status: 'failed'; workspace?: boolean }
export type MarketMatchComparisonHandle = { cancelAction: () => void; focus: () => void }
type Props = {
  ref?: Ref<MarketMatchComparisonHandle>
  reference: PostingCard
  related: PostingCard
  revealOnOpen?: boolean
  workspaceFile?: string
  decisionObservation?: DecisionObservationRef & { observedOn: string; publisher: string }
  relatedLabel?: string
  referenceDistinction?: string
  relatedDistinction?: string
  missingCardKeys: ReadonlySet<string>
  onClose: () => void
  onCardMissing: (cardKey: string) => void
  onActionStart: () => void
  onPlanFollowUp: (card: PostingCard) => void
  onRecordApplication: (card: PostingCard) => void
  onOpenMatchInLibrary: (cardKey: string, workspaceFile?: string) => void
}

function confirmedBasis(read: MatchRead) {
  if (read.status !== 'ready') return null
  const { current_inputs, match, stale } = read.view
  if (stale || !current_inputs || !match?.profile_snapshot || !match.goal_snapshot ||
      match.inputs.fingerprint !== current_inputs.fingerprint ||
      match.inputs.rule_revision !== current_inputs.rule_revision ||
      match.profile_snapshot.revision !== current_inputs.profile_revision ||
      match.goal_snapshot.revision !== current_inputs.goal_revision) return null
  return { profile: match.profile_snapshot, goal: match.goal_snapshot, rules: current_inputs.rule_revision, match }
}

function MarketMatchColumn({ card, side, label, distinction, read, action, busy, missing, onRetry, onAction, onOpenMatchInLibrary }: {
  card: PostingCard
  side: Side
  label: string
  distinction?: string
  read: MatchRead
  action?: ActionRead
  busy: boolean
  missing: boolean
  onRetry: () => void
  onAction: (kind: CardAction) => void
  onOpenMatchInLibrary: () => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const bindLibraryAction = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return
    return () => {
      if (document.activeElement === button) heading.current?.focus({ preventScroll: true })
    }
  }, [])
  const view = read.status === 'ready' ? read.view : null
  const match = view?.match
  const coverage = match?.summary.evidence_coverage
  const gaps = match?.summary.groups.filter(group => group.status === 'missing' || group.status === 'partial')
  const staleReasons = { posting: 'posting', profile: 'Profile', goal: 'Goal', rules: 'rules', card_missing: 'job deleted' }

  return <article className="market-comparison__job" aria-labelledby={`market-comparison-${side}`}>
    <p className="market-comparison__label">{label}</p>
    <h4 id={`market-comparison-${side}`} ref={heading} tabIndex={-1}>{savedJobTitle(card)}</h4>
    <p>{[savedJobCompany(card), distinction].filter(Boolean).join(' · ')}</p>
    {!missing && read.status === 'loading' && <p role="status">Loading saved match…</p>}
    {!missing && read.status === 'failed' && <div>
      <p role="alert" className="posting-match__error">{read.workspace
        ? 'Could not verify the original workspace. Reopen it and retry this saved match.'
        : 'Could not load this saved match.'}</p>
      <button className="market-page__action" type="button" onClick={event => {
        if (document.activeElement === event.currentTarget) heading.current?.focus({ preventScroll: true })
        onRetry()
      }}>Retry saved match</button>
    </div>}
    {missing && <p role="status">This saved job is no longer available.</p>}
    {!missing && view && !match && <p>No saved match review for this job.</p>}
    {match && <>
      <p className="posting-match__versions">Review {match.version}, saved revision {match.revision} · Profile {match.inputs.profile_revision} · Goal {match.inputs.goal_revision} · Rules {match.inputs.rule_revision}</p>
      {!missing && view.stale && <p className="posting-match__stale">Saved review needs re-evaluation{view.stale_reasons.length > 0 ? `: ${view.stale_reasons.map(reason => staleReasons[reason]).join(', ')}` : ''}.</p>}
      {coverage && <p>{coverage.unknown} still unknown · {coverage.linked} of {coverage.total} judgments linked to confirmed evidence</p>}
      {gaps && gaps.length > 0 && <ul className="market-comparison__gaps" aria-label="Gaps and conflicts">
        {gaps.map(group => <li key={group.group_id}>
          {matchDimensionLabels[group.dimension]} · {match.groups.find(item => item.group_id === group.group_id)?.label.replaceAll('_', ' ') ?? 'Unknown group'} · {importanceLabels[group.importance]}
        </li>)}
      </ul>}
      <details className="market-comparison__evidence">
        <summary>Review saved evidence</summary>
        <PostingCardMatchEvidence match={match} />
      </details>
    </>}
    {view && !missing && (!match || view.stale) && <button className="market-page__action" type="button" ref={bindLibraryAction}
      onClick={onOpenMatchInLibrary}>Open match in Card library</button>}
    {view && <>
      <button className="market-page__action" type="button" aria-disabled={busy || missing}
        onClick={() => onAction('follow-up')}>Plan follow-up</button>
      <button className="market-page__action" type="button" aria-disabled={busy || missing}
        onClick={() => onAction('application')}>Record application</button>
    </>}
    {action?.status === 'loading' && <p role="status">Reading current Card…</p>}
    {action?.status === 'failed' && <p role="alert" className="posting-match__error">
      {action.workspace ? 'Could not verify the original workspace. Reopen it and try this action again.'
        : action.kind === 'follow-up' ? 'Could not read the current Card. Try planning again.'
          : 'Could not read the current Card. Try recording again.'}
    </p>}
  </article>
}

export function MarketMatchComparison({ ref, reference, related, revealOnOpen = false, workspaceFile, decisionObservation,
  relatedLabel = 'Related job', referenceDistinction, relatedDistinction, missingCardKeys,
  onClose, onCardMissing, onActionStart, onPlanFollowUp, onRecordApplication, onOpenMatchInLibrary }: Props) {
  const [reads, setReads] = useState<Record<Side, MatchRead>>({ reference: { status: 'loading' }, related: { status: 'loading' } })
  const [actions, setActions] = useState<Partial<Record<Side, ActionRead>>>({})
  const heading = useRef<HTMLHeadingElement>(null)
  const matchRequests = useRef(new Map<Side, AbortController>())
  const actionRequest = useRef<{ side: Side; controller: AbortController }>(null)
  const referenceKey = reference.card_key
  const relatedKey = related.card_key
  const referenceMissing = missingCardKeys.has(referenceKey)
  const relatedMissing = missingCardKeys.has(relatedKey)

  const focusComparison = useCallback(() => {
    if (revealOnOpen) heading.current?.scrollIntoView({ block: 'start' })
    heading.current?.focus({ preventScroll: revealOnOpen })
  }, [revealOnOpen])

  useLayoutEffect(focusComparison, [focusComparison])

  useLayoutEffect(() => {
    const requests = matchRequests.current
    return () => {
      requests.forEach(request => request.abort())
      requests.clear()
      actionRequest.current?.controller.abort()
    }
  }, [])

  const cancelAction = useCallback(() => {
    const current = actionRequest.current
    if (!current) return
    current.controller.abort()
    actionRequest.current = null
    setActions(previous => ({ ...previous, [current.side]: undefined }))
  }, [])

  useImperativeHandle(ref, () => ({ cancelAction, focus: focusComparison }), [cancelAction, focusComparison])

  useLayoutEffect(() => {
    if (referenceMissing) matchRequests.current.get('reference')?.abort()
    if (relatedMissing) matchRequests.current.get('related')?.abort()
  }, [referenceMissing, relatedMissing])

  const loadMatch = useCallback(async (side: Side, key: string) => {
    if (matchRequests.current.has(side)) return
    const controller = new AbortController()
    matchRequests.current.set(side, controller)
    setReads(current => ({ ...current, [side]: { status: 'loading' } }))
    try {
      const view = await getPostingMatch(key, controller.signal, workspaceFile)
      if (!controller.signal.aborted) setReads(current => ({ ...current, [side]: { status: 'ready', view } }))
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof MissingPostingMatchCardError) onCardMissing(key)
      else setReads(current => ({ ...current, [side]: { status: 'failed', workspace: error instanceof PostingCardEditWorkspaceError } }))
    } finally {
      if (matchRequests.current.get(side) === controller) matchRequests.current.delete(side)
    }
  }, [onCardMissing, workspaceFile])

  useEffect(() => {
    let active = true
    queueMicrotask(() => {
      if (!active) return
      void loadMatch('reference', referenceKey)
      void loadMatch('related', relatedKey)
    })
    return () => { active = false }
  }, [loadMatch, referenceKey, relatedKey])

  async function handleAction(side: Side, cardKey: string, kind: CardAction) {
    if (actionRequest.current || missingCardKeys.has(cardKey)) return
    onActionStart()
    const request = { side, controller: new AbortController() }
    actionRequest.current = request
    setActions(current => ({ ...current, [side]: { kind, status: 'loading' } }))
    try {
      const card = await getPostingCard(cardKey, request.controller.signal, workspaceFile)
      if (actionRequest.current === request && !request.controller.signal.aborted) {
        if (kind === 'follow-up') onPlanFollowUp(card)
        else onRecordApplication(card)
      }
    } catch (error) {
      if (actionRequest.current !== request || request.controller.signal.aborted) return
      if (error instanceof MissingPostingCardError) {
        onCardMissing(cardKey)
        setActions(current => ({ ...current, [side]: undefined }))
      } else setActions(current => ({ ...current, [side]: { kind, status: 'failed', workspace: error instanceof PostingCardEditWorkspaceError } }))
    } finally {
      if (actionRequest.current === request) actionRequest.current = null
    }
  }

  const leftBasis = confirmedBasis(reads.reference)
  const rightBasis = confirmedBasis(reads.related)
  const comparable = !referenceMissing && !relatedMissing && leftBasis && rightBasis &&
    leftBasis.profile.profile_id === rightBasis.profile.profile_id &&
    leftBasis.profile.revision === rightBasis.profile.revision && leftBasis.goal.goal_id === rightBasis.goal.goal_id &&
    leftBasis.goal.revision === rightBasis.goal.revision && leftBasis.rules === rightBasis.rules
  const available = (referenceMissing || reads.reference.status === 'ready') && (relatedMissing || reads.related.status === 'ready')
  const actionPending = actions.reference?.status === 'loading' || actions.related?.status === 'loading'

  function handleOpenInLibrary(cardKey: string) {
    cancelAction()
    onActionStart()
    onOpenMatchInLibrary(cardKey, workspaceFile)
  }

  return <section id="market-match-comparison" className="market-comparison posting-match" aria-labelledby="market-match-comparison-title">
    <div className="posting-match__heading">
      <h3 id="market-match-comparison-title" ref={heading} tabIndex={-1}>Saved match comparison</h3>
      <button type="button" className="market-page__action" onClick={onClose}>Close comparison</button>
    </div>
    {available && <p role="status" className="market-comparison__basis">{comparable
      ? 'Both saved matches use the same confirmed Profile, Goal and rules.'
      : 'These saved matches cannot be compared on the same confirmed inputs.'}</p>}
    <div className="market-comparison__columns">
      <MarketMatchColumn card={reference} side="reference" label="Reference job" distinction={referenceDistinction} read={reads.reference} action={actions.reference} busy={actionPending} missing={referenceMissing}
        onRetry={() => void loadMatch('reference', referenceKey)} onAction={kind => void handleAction('reference', referenceKey, kind)}
        onOpenMatchInLibrary={() => handleOpenInLibrary(referenceKey)} />
      <MarketMatchColumn card={related} side="related" label={relatedLabel} distinction={relatedDistinction} read={reads.related} action={actions.related} busy={actionPending} missing={relatedMissing}
        onRetry={() => void loadMatch('related', relatedKey)} onAction={kind => void handleAction('related', relatedKey, kind)}
        onOpenMatchInLibrary={() => handleOpenInLibrary(relatedKey)} />
    </div>
    {workspaceFile && <MarketDecisionForm key={workspaceFile} workspace={workspaceFile} observation={decisionObservation}
      compared={comparable ? { reference: leftBasis.match, related: rightBasis.match } : null}
      pair={{ reference: referenceKey, related: relatedKey }}
      jobs={{
        reference: [savedJobTitle(reference), referenceDistinction, savedJobCompany(reference)].filter(Boolean).join(' · '),
        related: [savedJobTitle(related), relatedDistinction, savedJobCompany(related)].filter(Boolean).join(' · '),
      }}
      onReloadComparison={() => {
        if (!referenceMissing) void loadMatch('reference', referenceKey)
        if (!relatedMissing) void loadMatch('related', relatedKey)
      }} />}
  </section>
}
