import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import type { Ref } from 'react'
import { PostingCardMatchEvidence } from '../components/posting-card/details/components/PostingCardMatchEvidence'
import { matchGroupName, useMatchEvidenceCopy } from '../components/posting-card/details/components/matchEvidenceCopy'
import { useCardDetailCopy } from '../components/posting-card/details/cardDetailCopy'
import { MarketDecisionForm } from '../market/MarketDecisionForm'
import type { DecisionObservationRef } from '../market/decisions'
import { getPostingCard, MissingPostingCardError, PostingCardEditWorkspaceError } from '../postings/api/postings'
import type { PostingCard } from '../postings/types/postingCard'
import { getPostingMatch, MissingPostingMatchCardError } from '../profile/api/profileMatch'
import type { MatchView } from '../profile/types/profileMatch'
import { formatDateTime } from '../presentation'
import { useJobPageCopy } from './jobPageCopy'
import { savedJobCompany, savedJobTitle } from './marketJobs'
import { useMarketMatchCopy } from './marketMatchCopy'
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
  manuallySelected?: boolean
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
  const { copy, language } = useMarketMatchCopy()
  const { copy: evidenceCopy } = useMatchEvidenceCopy()
  const { copy: cardCopy } = useCardDetailCopy()
  const { copy: jobCopy } = useJobPageCopy()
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
  const matchDate = match && formatDateTime(match.updated_at, language)
  const changes = view?.stale ? view.stale_reasons.map(reason => copy(reason)) : []

  return <article className="market-comparison__job" aria-labelledby={`market-comparison-${side}`}>
    <p className="market-comparison__label">{label}</p>
    <h4 id={`market-comparison-${side}`} ref={heading} tabIndex={-1}>{savedJobTitle(card, jobCopy('unknownPosition'))}</h4>
    <p>{[savedJobCompany(card, jobCopy('unknownCompany')), distinction].filter(Boolean).join(' · ')}</p>
    {!missing && read.status === 'loading' && <p role="status">{copy('loading')}</p>}
    {!missing && read.status === 'failed' && <div>
      <p role="alert" className="posting-match__error">{copy(read.workspace ? 'originalFile' : 'readFailed')}</p>
      <button className="market-page__action" type="button" onClick={event => {
        if (document.activeElement === event.currentTarget) heading.current?.focus({ preventScroll: true })
        onRetry()
      }}>{copy('retry')}</button>
    </div>}
    {missing && <p role="status">{jobCopy('jobUnavailable')}</p>}
    {!missing && view && !match && <p>{copy('empty')}</p>}
    {match && <>
      <p className="posting-match__versions">{copy('reviewVersion', match.version, match.revision)}
        {matchDate && <> · <time dateTime={match.updated_at}>{matchDate}</time></>}
      </p>
      {!missing && view.stale && <p className="posting-match__stale">{changes.length
        ? copy('needsReviewBecause', new Intl.ListFormat(language).format(changes)) : copy('needsReview')}</p>}
      {coverage && <p>{copy('coverage', coverage.unknown, coverage.linked, coverage.total)}</p>}
      {gaps && gaps.length > 0 && <ul className="market-comparison__gaps" aria-label={copy('gaps')}>
        {gaps.map(group => {
          const sourceGroup = match.groups.find(item => item.group_id === group.group_id)
          return <li key={group.group_id}>
            {evidenceCopy(group.dimension)} · {sourceGroup ? matchGroupName(sourceGroup, evidenceCopy) : copy('unknownGroup')} · {evidenceCopy(group.importance === 'unknown' ? 'priorityUnknown' : group.importance)}
          </li>
        })}
      </ul>}
      <details className="market-comparison__evidence">
        <summary>{copy('evidence')}</summary>
        <PostingCardMatchEvidence match={match} />
      </details>
    </>}
    {view && !missing && (!match || view.stale) && <button className="market-page__action" type="button" ref={bindLibraryAction}
      onClick={onOpenMatchInLibrary}>{copy('openInLibrary')}</button>}
    {view && <>
      <button className="market-page__action" type="button" aria-disabled={busy || missing}
        onClick={() => onAction('follow-up')}>{cardCopy('planFollowUp')}</button>
      <button className="market-page__action" type="button" aria-disabled={busy || missing}
        onClick={() => onAction('application')}>{cardCopy('recordApplication')}</button>
    </>}
    {action?.status === 'loading' && <p role="status">{jobCopy('openingCard')}</p>}
    {action?.status === 'failed' && <p role="alert" className="posting-match__error">
      {action.workspace ? jobCopy('originalJobFile') : copy(action.kind === 'follow-up' ? 'followUpFailed' : 'applicationFailed')}
    </p>}
  </article>
}

export function MarketMatchComparison({ ref, reference, related, revealOnOpen = false, workspaceFile, decisionObservation,
  manuallySelected = false, referenceDistinction, relatedDistinction, missingCardKeys,
  onClose, onCardMissing, onActionStart, onPlanFollowUp, onRecordApplication, onOpenMatchInLibrary }: Props) {
  const { copy } = useMarketMatchCopy()
  const { copy: jobCopy } = useJobPageCopy()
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
  const bothReviewsExist = !referenceMissing && !relatedMissing
    && reads.reference.status === 'ready' && reads.reference.view.match
    && reads.related.status === 'ready' && reads.related.view.match
  const actionPending = actions.reference?.status === 'loading' || actions.related?.status === 'loading'

  function handleOpenInLibrary(cardKey: string) {
    cancelAction()
    onActionStart()
    onOpenMatchInLibrary(cardKey, workspaceFile)
  }

  return <section id="market-match-comparison" className="market-comparison posting-match" aria-labelledby="market-match-comparison-title">
    <div className="posting-match__heading">
      <h3 id="market-match-comparison-title" ref={heading} tabIndex={-1}>{copy('title')}</h3>
      <button type="button" className="market-page__action" onClick={onClose}>{copy('close')}</button>
    </div>
    {bothReviewsExist && <p role="status" className="market-comparison__basis">{copy(comparable ? 'sameBasis' : 'differentBasis')}</p>}
    <div className="market-comparison__columns">
      <MarketMatchColumn card={reference} side="reference" label={copy('reference')} distinction={referenceDistinction} read={reads.reference} action={actions.reference} busy={actionPending} missing={referenceMissing}
        onRetry={() => void loadMatch('reference', referenceKey)} onAction={kind => void handleAction('reference', referenceKey, kind)}
        onOpenMatchInLibrary={() => handleOpenInLibrary(referenceKey)} />
      <MarketMatchColumn card={related} side="related" label={copy(manuallySelected ? 'selected' : 'related')} distinction={relatedDistinction} read={reads.related} action={actions.related} busy={actionPending} missing={relatedMissing}
        onRetry={() => void loadMatch('related', relatedKey)} onAction={kind => void handleAction('related', relatedKey, kind)}
        onOpenMatchInLibrary={() => handleOpenInLibrary(relatedKey)} />
    </div>
    {workspaceFile && <MarketDecisionForm key={workspaceFile} workspace={workspaceFile} observation={decisionObservation}
      compared={comparable ? { reference: leftBasis.match, related: rightBasis.match } : null}
      pair={{ reference: referenceKey, related: relatedKey }}
      jobs={{
        reference: [savedJobTitle(reference, jobCopy('unknownPosition')), referenceDistinction, savedJobCompany(reference, jobCopy('unknownCompany'))].filter(Boolean).join(' · '),
        related: [savedJobTitle(related, jobCopy('unknownPosition')), relatedDistinction, savedJobCompany(related, jobCopy('unknownCompany'))].filter(Boolean).join(' · '),
      }}
      onReloadComparison={() => {
        if (!referenceMissing) void loadMatch('reference', referenceKey)
        if (!relatedMissing) void loadMatch('related', relatedKey)
      }} />}
  </section>
}
