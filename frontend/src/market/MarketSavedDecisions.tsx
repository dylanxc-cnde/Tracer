import { useEffect, useRef, useState } from 'react'
import { formatCardFact, formatCompensationEntry, visiblePostingText } from '../components/posting-card/details/PostingCardFormatters'
import { PostingCardMatchEvidence } from '../components/posting-card/details/components/PostingCardMatchEvidence'
import { PostingCardSourceEvidence } from '../components/posting-card/details/components/PostingCardSourceEvidence'
import { SearchResultViewer } from '../components/search/SearchResultViewer'
import { useJobPageCopy } from '../pages/jobPageCopy'
import { PostingCardEditWorkspaceError } from '../postings/cardEditWorkspace'
import { sameCompensationEntry } from '../postings/postingCardFieldComparisons'
import type { CompensationEntry, PostingSource } from '../postings/types/postingDetails'
import { dateDisplayOptions, formatDate } from '../presentation'
import { getPostingMatchHistory } from '../profile/api/profileMatch'
import type { MatchCardEvidence, MatchRecord, MatchView } from '../profile/types/profileMatch'
import { DecisionError, listDecisions, sameDecisionMatch } from './decisions'
import type { DecisionMatch, DecisionSide, MarketDecision } from './decisions'
import { useMarketDecisionCopy, type MarketDecisionCopy } from './marketDecisionCopy'
import { webUrl } from './observations'
import './MarketSavedDecisions.css'

function SavedDay({ day }: { day: string }) {
  const { language } = useMarketDecisionCopy()
  return <time dateTime={day}>{formatDate(day, language)}</time>
}

function matchLabel(match: DecisionMatch, copy: MarketDecisionCopy) {
  return [match.title?.trim() || copy('untitled'), match.company?.trim()].filter(Boolean).join(' · ')
}

function matchBasis(inputs: MarketDecision['basis'], copy: MarketDecisionCopy) {
  return copy('basis', inputs.profile_revision, inputs.goal_revision)
}

function snapshotSource(sources: (PostingSource | undefined)[], excluded?: PostingSource): PostingSource {
  const excerpts = new Set(excluded?.excerpts)
  const urls = new Set(excluded?.source_urls)
  return {
    excerpts: [...new Set(sources.flatMap(source => source?.excerpts ?? [])
      .filter(excerpt => visiblePostingText(excerpt) && !excerpts.has(excerpt)))],
    source_urls: [...new Set(sources.flatMap(source => source?.source_urls ?? [])
      .filter(url => webUrl(url) && !urls.has(url)))],
  }
}

function CompensationEntries({ entries }: { entries: CompensationEntry[] }) {
  const { language, copy } = useMarketDecisionCopy()
  return entries.length > 0 ? <ul className="market-decisions__links">
    {entries.map((entry, index) => <li key={index}>
      {formatCardFact(entry.compensation_type, language)} · {formatCompensationEntry(entry, language) ?? copy('amountUnstated')}
      {entry.payment_conditions && ` · ${entry.payment_conditions}`}
      {' · '}{copy(entry.origin === 'source' ? 'paySource' : 'payEntered')}
    </li>)}
  </ul> : <p>{copy('payUnstated')}</p>
}

function SavedPostingEvidence({ evaluation, importUrl }: { evaluation: MatchRecord; importUrl: string | null }) {
  const { copy } = useMarketDecisionCopy()
  const {
    identity, company, classification, role_content, work_conditions,
    requirements, compensation, application_instructions, contact,
  } = evaluation.posting_snapshot
  const postingLink = identity?.canonical_posting_url
  const canonicalUrl = postingLink && webUrl(postingLink.value) ? postingLink.value : null
  const originalUrl = canonicalUrl ?? (webUrl(importUrl) ? importUrl : null)
  const paySource = snapshotSource([compensation.source])
  const excludedUrls = originalUrl ? [...paySource.source_urls, originalUrl] : paySource.source_urls
  const postingSource = snapshotSource([
    identity?.source, role_content?.source, work_conditions.source, requirements.source,
    company?.source, classification?.source, application_instructions?.source, contact?.source,
  ], { excerpts: paySource.excerpts, source_urls: excludedUrls })
  return <>
    {originalUrl && <p><a href={originalUrl} target="_blank" rel="noreferrer">
      {copy(canonicalUrl && postingLink?.origin !== 'source' ? 'savedLink' : 'originalLink')}
    </a></p>}
    <PostingCardSourceEvidence source={postingSource} areSourcesVisible isModified={false}
      summaryLabel={copy('postingSources')} />
    <h5>{copy('capturedPay')}</h5>
    <CompensationEntries entries={compensation.entries} />
    {compensation.entries.some(entry => entry.origin === 'user_defined') && paySource.source_urls.length > 0 &&
      <p>{copy('enteredPaySources')}</p>}
    <PostingCardSourceEvidence source={paySource} areSourcesVisible isModified={false}
      summaryLabel={copy('paySources')} />
  </>
}

type EvaluationView = MatchView & { match: MatchRecord }

function sameCompensation(left: CompensationEntry[], right: CompensationEntry[]) {
  return left.length === right.length && left.every((entry, index) =>
    entry.origin === right[index].origin && sameCompensationEntry(entry, right[index]))
}

function CurrentEvaluation({ captured, latest, cardEvidence }: {
  captured: MatchRecord; latest: EvaluationView; cardEvidence: MatchCardEvidence | null
}) {
  const { copy } = useMarketDecisionCopy()
  const { current_inputs: inputs, match: evaluation } = latest
  if (!inputs) return <p>{copy('currentUnavailable')}</p>
  return <>
    {latest.stale && <p className="posting-match__stale">{copy('needsReview', matchBasis(inputs, copy))}</p>}
    {sameDecisionMatch(evaluation, captured) ? <p>{copy('sameReview')}</p> : <>
      <p>{copy('evaluationVersion', evaluation.version, evaluation.revision)} · {matchBasis(evaluation.inputs, copy)}</p>
      {evaluation.goal_snapshot?.objective && <p>{copy('goal', evaluation.goal_snapshot.objective)}</p>}
      <details>
        <summary>{copy('reviewLatest')}</summary>
        <PostingCardMatchEvidence match={evaluation} />
      </details>
    </>}
    {cardEvidence && !sameCompensation(cardEvidence.compensation_entries, evaluation.posting_snapshot.compensation.entries) && <>
      <h5>{copy('currentPay')}</h5>
      <p>{copy('payChanged')}</p>
      <CompensationEntries entries={cardEvidence.compensation_entries} />
    </>}
  </>
}

function SavedMatch({ match, side, workspace }: { match: DecisionMatch; side: DecisionSide; workspace: string }) {
  const { copy } = useMarketDecisionCopy()
  const [readback, setReadback] = useState<{
    captured: MatchRecord; latest: EvaluationView; cardEvidence: MatchCardEvidence | null
  } | null>(null)
  const [status, setStatus] = useState<'idle' | 'loading' | 'failed'>('idle')
  const active = useRef<AbortController>(null)
  const summary = useRef<HTMLElement>(null)

  useEffect(() => () => active.current?.abort(), [])

  async function read() {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setStatus('loading')
    try {
      const { records, latest, cardEvidence } = await getPostingMatchHistory(match.card_key, controller.signal, {
        workspaceFile: workspace, includeRevisions: true, includeCardEvidence: true,
      })
      const saved = records.find(record => sameDecisionMatch(record, match) && record.version === match.version)
      if (!saved || !latest) throw new Error('Saved evaluation is unavailable')
      if (!controller.signal.aborted) {
        setReadback({ captured: saved, latest, cardEvidence })
        setStatus('idle')
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        if (failure instanceof PostingCardEditWorkspaceError) setReadback(null)
        setStatus('failed')
      }
    } finally {
      if (active.current === controller) active.current = null
    }
  }

  return <details className="market-decisions__match" onToggle={event => {
    if (event.target === event.currentTarget && event.currentTarget.open) void read()
  }}>
    <summary ref={summary}>{copy(side)} · {matchLabel(match, copy)} · {copy('evaluationVersion', match.version, match.revision)}</summary>
    {status === 'loading' && <p role="status">{copy('readingEvaluation')}</p>}
    {status === 'failed' && <>
      <p role="alert" className="market-page__error">{copy('evaluationFailed')}</p>
      <button type="button" className="market-page__action" onClick={event => {
        if (document.activeElement === event.currentTarget) summary.current?.focus()
        void read()
      }}>{copy('retryEvaluation')}</button>
    </>}
    {readback && <div className="market-decisions__evaluations">
      <section aria-label={copy('capturedEvaluation')}>
        <h4>{copy('capturedEvaluation')}</h4>
        <p>{copy('evaluationVersion', readback.captured.version, readback.captured.revision)} · {matchBasis(readback.captured.inputs, copy)}</p>
        {readback.captured.goal_snapshot?.objective && <p>{copy('savedGoal', readback.captured.goal_snapshot.objective)}</p>}
        <PostingCardMatchEvidence match={readback.captured} />
        <SavedPostingEvidence evaluation={readback.captured} importUrl={readback.cardEvidence?.import_url ?? null} />
      </section>
      <section aria-label={copy('latestEvaluation')}>
        <h4>{copy('latestEvaluation')}</h4>
        {status === 'failed' && <p>{copy('lastRead')}</p>}
        <CurrentEvaluation captured={readback.captured} latest={readback.latest} cardEvidence={readback.cardEvidence} />
      </section>
    </div>}
  </details>
}

export function SavedDecisionDetails({ saved, workspace }: { saved: MarketDecision; workspace: string }) {
  const { language, copy } = useMarketDecisionCopy()
  const [openTask, setOpenTask] = useState(false)
  const taskTrigger = useRef<HTMLButtonElement>(null)
  const { source } = saved
  const sourceLinks = source.source_urls.filter((url, index) => index === 0 || url !== source.publisher_url)
  const savedTime = new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : language, {
    ...dateDisplayOptions, timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit',
  }).format(new Date(saved.captured_at))
  return <div className="market-decisions__detail posting-match">
    <dl>
      <div><dt>{copy('decision')}</dt><dd>{copy(saved.action)} · {matchLabel(saved[saved.chosen_side], copy)}</dd></div>
      <div><dt>{copy('reason')}</dt><dd className="market-decisions__reason">{saved.reason}</dd></div>
      <div><dt>{copy('savedTime')}</dt><dd><time dateTime={saved.captured_at}>{savedTime}</time></dd></div>
      <div><dt>{copy('task')}</dt><dd>{saved.task.title} · {copy('revisitOn')} <SavedDay day={saved.revisit_on} />
        <button type="button" ref={taskTrigger} className="market-page__action market-decisions__task"
          onClick={() => setOpenTask(true)}>{copy('openTask')}</button>
      </dd></div>
      <div><dt>{copy('evaluationBasis')}</dt><dd>{matchBasis(saved.basis, copy)}</dd></div>
    </dl>
    <h3>{copy('originalSource')}</h3>
    <p>{matchLabel(saved[saved.chosen_side], copy)}{' · '}{source.publisher_url
      ? <a href={source.publisher_url} target="_blank" rel="noreferrer">{source.publisher ?? copy('publisher')}</a>
      : source.publisher ?? copy('cardSource')}
      {' · '}{source.observed_on ? <>{copy('observed')} <SavedDay day={source.observed_on} /></> : copy('observedUnavailable')}
      {' · '}{source.published_on ? <>{copy('published')} <SavedDay day={source.published_on} /></> : copy('publishedUnavailable')}</p>
    {source.kind === 'observation' && sourceLinks.length > 0 && <ul className="market-decisions__links">
      {sourceLinks.map((url, index) => <li key={url}><a href={url} target="_blank" rel="noreferrer">
        {index === 0 ? copy('openPosting') : copy('openSource', index)}
      </a></li>)}
    </ul>}
    {source.kind === 'card' && source.source_urls.length > 0 && <p>{copy('sourceGuide')}</p>}
    {!source.source_urls.length && !source.publisher_url && <p>{copy('sourceUnavailable')}</p>}
    <SavedMatch match={saved.reference} side="reference" workspace={workspace} />
    <SavedMatch match={saved.related} side="related" workspace={workspace} />
    {openTask && <SearchResultViewer target={{ kind: 'task', id: saved.task.task_id }} expectedWorkspaceFile={workspace}
      closeLabel={copy('backToDecision')} onClose={() => {
        setOpenTask(false)
        const trigger = taskTrigger.current
        if (!trigger) return
        trigger.focus({ preventScroll: true })
        if (document.activeElement === trigger) {
          trigger.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
        }
      }} />}
  </div>
}

export function MarketSavedDecisions({ workspace }: { workspace: string }) {
  const { copy: jobCopy } = useJobPageCopy()
  const { copy } = useMarketDecisionCopy()
  const [decisions, setDecisions] = useState<MarketDecision[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const active = useRef<AbortController>(null)

  useEffect(() => () => active.current?.abort(), [])

  async function load() {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setLoading(true)
    try {
      const saved = await listDecisions(workspace, controller.signal)
      if (!controller.signal.aborted) {
        setDecisions(saved)
        setError(false)
      }
    } catch (failure) {
      if (controller.signal.aborted) return
      if (failure instanceof DecisionError && failure.code === 'market.decision_workspace_changed') setDecisions(null)
      setError(true)
    } finally {
      if (active.current === controller) active.current = null
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  return <details className="market-decisions__history" onToggle={event => {
    if (event.target === event.currentTarget && event.currentTarget.open) void load()
  }}>
    <summary>{jobCopy('savedDecisions')}</summary>
    {loading && <p role="status">{copy('reading')}</p>}
    {error && !loading && <p role="alert" className="market-page__error">{copy('readFailed')}</p>}
    {decisions?.length === 0 && <p>{copy('empty')}</p>}
    {decisions && decisions.length > 0 && <ul className="market-decisions__list">
      {decisions.map(saved => <li key={saved.decision_id}>
        <details>
          <summary>{copy(saved.action)} · {matchLabel(saved[saved.chosen_side], copy)} · {copy('revisit')} <SavedDay day={saved.revisit_on} /></summary>
          <SavedDecisionDetails saved={saved} workspace={workspace} />
        </details>
      </li>)}
    </ul>}
    {(decisions !== null || error) && <button type="button" className="market-page__action" aria-disabled={loading} onClick={() => void load()}>
      {copy(error ? 'retry' : 'refresh')}
    </button>}
  </details>
}
