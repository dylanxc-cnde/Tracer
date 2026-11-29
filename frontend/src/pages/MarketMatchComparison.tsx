import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PostingCardMatchEvidence } from '../components/posting-card/details/components/PostingCardMatchEvidence'
import { getPostingCard, MissingPostingCardError } from '../postings/api/postings'
import type { PostingCard } from '../postings/types/postingCard'
import { getPostingMatch, MissingPostingMatchCardError } from '../profile/api/profileMatch'
import { importanceLabels, matchDimensionLabels } from '../profile/types/profileMatch'
import type { MatchView } from '../profile/types/profileMatch'
import { savedJobCompany, savedJobTitle } from './marketJobs'
import './MarketMatchComparison.css'

type Side = 'reference' | 'related'
type MatchRead = { status: 'loading' | 'failed' | 'missing' } | { status: 'ready'; view: MatchView }
type PlanRead = 'loading' | 'failed' | 'missing'
type Props = {
  reference: PostingCard
  related: PostingCard
  referenceDistinction?: string
  relatedDistinction?: string
  onClose: () => void
  onPlanFollowUp: (card: PostingCard) => void
  onOpenMatchInLibrary: (cardKey: string) => void
}

function confirmedBasis(read: MatchRead) {
  if (read.status !== 'ready') return null
  const { current_inputs, match, stale } = read.view
  if (stale || !current_inputs || !match?.profile_snapshot || !match.goal_snapshot ||
      match.inputs.fingerprint !== current_inputs.fingerprint ||
      match.inputs.rule_revision !== current_inputs.rule_revision ||
      match.profile_snapshot.revision !== current_inputs.profile_revision ||
      match.goal_snapshot.revision !== current_inputs.goal_revision) return null
  return { profile: match.profile_snapshot, goal: match.goal_snapshot, rules: current_inputs.rule_revision }
}

function MarketMatchColumn({ card, side, distinction, read, plan, planning, onRetry, onPlan, onOpenMatchInLibrary }: {
  card: PostingCard
  side: Side
  distinction?: string
  read: MatchRead
  plan?: PlanRead
  planning: boolean
  onRetry: () => void
  onPlan: () => void
  onOpenMatchInLibrary: () => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const view = read.status === 'ready' ? read.view : null
  const match = view?.match
  const coverage = match?.summary.evidence_coverage
  const gaps = match?.summary.groups.filter(group => group.status === 'missing' || group.status === 'partial')
  const staleReasons = { posting: 'posting', profile: 'Profile', goal: 'Goal', rules: 'rules', card_missing: 'job deleted' }

  return <article className="market-comparison__job" aria-labelledby={`market-comparison-${side}`}>
    <p className="market-comparison__label">{side === 'reference' ? 'Reference job' : 'Related job'}</p>
    <h4 id={`market-comparison-${side}`} ref={heading} tabIndex={-1}>{savedJobTitle(card)}</h4>
    <p>{[savedJobCompany(card), distinction].filter(Boolean).join(' · ')}</p>
    {read.status === 'loading' && <p role="status">Loading saved match…</p>}
    {read.status === 'failed' && <div>
      <p role="alert" className="posting-match__error">Could not load this saved match.</p>
      <button className="market-page__action" type="button" onClick={event => {
        if (document.activeElement === event.currentTarget) heading.current?.focus({ preventScroll: true })
        onRetry()
      }}>Retry saved match</button>
    </div>}
    {read.status === 'missing' && <p role="status">This saved job is no longer available.</p>}
    {view && !match && <p>No saved match review for this job.</p>}
    {match && <>
      <p className="posting-match__versions">Review {match.version}, saved revision {match.revision} · Profile {match.inputs.profile_revision} · Goal {match.inputs.goal_revision} · Rules {match.inputs.rule_revision}</p>
      {view.stale && <p className="posting-match__stale">Saved review needs re-evaluation{view.stale_reasons.length > 0 ? `: ${view.stale_reasons.map(reason => staleReasons[reason]).join(', ')}` : ''}.</p>}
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
    {view && plan !== 'missing' && (!match || view.stale) && <button className="market-page__action" type="button"
      onClick={onOpenMatchInLibrary}>Open match in Card library</button>}
    {view && <button className="market-page__action" type="button"
      aria-disabled={planning || plan === 'missing'} onClick={onPlan}>Plan follow-up</button>}
    {plan === 'loading' && <p role="status">Reading current Card…</p>}
    {plan === 'failed' && <p role="alert" className="posting-match__error">Could not read the current Card. Try planning again.</p>}
    {plan === 'missing' && <p role="alert" className="posting-match__error">This saved job is no longer available for follow-up.</p>}
  </article>
}

export function MarketMatchComparison({ reference, related, referenceDistinction, relatedDistinction,
  onClose, onPlanFollowUp, onOpenMatchInLibrary }: Props) {
  const [reads, setReads] = useState<Record<Side, MatchRead>>({ reference: { status: 'loading' }, related: { status: 'loading' } })
  const [plan, setPlan] = useState<Partial<Record<Side, PlanRead>>>({})
  const heading = useRef<HTMLHeadingElement>(null)
  const matchRequests = useRef(new Map<Side, AbortController>())
  const planRequest = useRef<AbortController>(null)
  const referenceKey = reference.card_key
  const relatedKey = related.card_key

  useLayoutEffect(() => {
    heading.current?.focus()
    const requests = matchRequests.current
    return () => {
      requests.forEach(request => request.abort())
      requests.clear()
      planRequest.current?.abort()
    }
  }, [])

  const loadMatch = useCallback(async (side: Side, key: string) => {
    if (matchRequests.current.has(side)) return
    const controller = new AbortController()
    matchRequests.current.set(side, controller)
    setReads(current => ({ ...current, [side]: { status: 'loading' } }))
    try {
      const view = await getPostingMatch(key, controller.signal)
      if (!controller.signal.aborted) setReads(current => ({ ...current, [side]: { status: 'ready', view } }))
    } catch (error) {
      if (!controller.signal.aborted) setReads(current => ({
        ...current, [side]: { status: error instanceof MissingPostingMatchCardError ? 'missing' : 'failed' },
      }))
    } finally {
      if (!controller.signal.aborted) matchRequests.current.delete(side)
    }
  }, [])

  useEffect(() => {
    let active = true
    queueMicrotask(() => {
      if (!active) return
      void loadMatch('reference', referenceKey)
      void loadMatch('related', relatedKey)
    })
    return () => { active = false }
  }, [loadMatch, referenceKey, relatedKey])

  async function handlePlan(side: Side, cardKey: string) {
    if (planRequest.current || plan[side] === 'missing') return
    const controller = new AbortController()
    planRequest.current = controller
    setPlan(current => ({ ...current, [side]: 'loading' }))
    try {
      const card = await getPostingCard(cardKey, controller.signal)
      if (!controller.signal.aborted) onPlanFollowUp(card)
    } catch (error) {
      if (!controller.signal.aborted) setPlan(current => ({
        ...current, [side]: error instanceof MissingPostingCardError ? 'missing' : 'failed',
      }))
    } finally {
      if (planRequest.current === controller) planRequest.current = null
    }
  }

  const leftBasis = confirmedBasis(reads.reference)
  const rightBasis = confirmedBasis(reads.related)
  const comparable = plan.reference !== 'missing' && plan.related !== 'missing' && leftBasis && rightBasis &&
    leftBasis.profile.profile_id === rightBasis.profile.profile_id &&
    leftBasis.profile.revision === rightBasis.profile.revision && leftBasis.goal.goal_id === rightBasis.goal.goal_id &&
    leftBasis.goal.revision === rightBasis.goal.revision && leftBasis.rules === rightBasis.rules
  const available = [reads.reference.status, reads.related.status].every(status => status === 'ready' || status === 'missing')
  const planning = plan.reference === 'loading' || plan.related === 'loading'

  return <section id="market-match-comparison" className="market-comparison posting-match" aria-labelledby="market-match-comparison-title">
    <div className="posting-match__heading">
      <h3 id="market-match-comparison-title" ref={heading} tabIndex={-1}>Saved match comparison</h3>
      <button type="button" className="market-page__action" onClick={() => {
        planRequest.current?.abort()
        onClose()
      }}>Close comparison</button>
    </div>
    {available && <p role="status" className="market-comparison__basis">{comparable
      ? 'Both saved matches use the same confirmed Profile, Goal and rules.'
      : 'These saved matches cannot be compared on the same confirmed inputs.'}</p>}
    <div className="market-comparison__columns">
      <MarketMatchColumn card={reference} side="reference" distinction={referenceDistinction} read={reads.reference} plan={plan.reference} planning={planning}
        onRetry={() => void loadMatch('reference', referenceKey)} onPlan={() => void handlePlan('reference', referenceKey)}
        onOpenMatchInLibrary={() => onOpenMatchInLibrary(referenceKey)} />
      <MarketMatchColumn card={related} side="related" distinction={relatedDistinction} read={reads.related} plan={plan.related} planning={planning}
        onRetry={() => void loadMatch('related', relatedKey)} onPlan={() => void handlePlan('related', relatedKey)}
        onOpenMatchInLibrary={() => onOpenMatchInLibrary(relatedKey)} />
    </div>
  </section>
}
