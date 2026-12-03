import { useEffect, useRef, useState } from 'react'
import { formatCompensationEntry, formatCompensationOrigin, formatEnumValue, visiblePostingText } from '../components/posting-card/details/PostingCardFormatters'
import { PostingCardMatchEvidence } from '../components/posting-card/details/components/PostingCardMatchEvidence'
import { PostingCardSourceEvidence } from '../components/posting-card/details/components/PostingCardSourceEvidence'
import { SearchResultViewer } from '../components/search/SearchResultViewer'
import { useJobPageCopy } from '../pages/jobPageCopy'
import { PostingCardEditWorkspaceError } from '../postings/cardEditWorkspace'
import { sameCompensationEntry } from '../postings/postingCardFieldComparisons'
import type { CompensationEntry, PostingSource } from '../postings/types/postingDetails'
import { getPostingMatchHistory } from '../profile/api/profileMatch'
import type { MatchCardEvidence, MatchInputs, MatchRecord, MatchView } from '../profile/types/profileMatch'
import { DecisionError, listDecisions, sameDecisionMatch } from './decisions'
import type { DecisionAction, DecisionMatch, MarketDecision } from './decisions'
import { formatDay, webUrl } from './observations'
import './MarketSavedDecisions.css'

const decisionLabels: Record<DecisionAction, string> = { follow_up: 'Follow up', later: 'Decide later' }

const decisionTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
})

function SavedDay({ day }: { day: string }) {
  return <time dateTime={day}>{formatDay(day)}</time>
}

function matchLabel(match: DecisionMatch) {
  return [match.title?.trim() || 'Untitled saved job', match.company?.trim()].filter(Boolean).join(' · ')
}

function matchBasis(inputs: MatchInputs) {
  return `Profile ${inputs.profile_revision} · Goal ${inputs.goal_revision} · Rules ${inputs.rule_revision}`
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
  return entries.length > 0 ? <ul className="market-decisions__links">
    {entries.map((entry, index) => <li key={index}>
      {formatEnumValue(entry.compensation_type)} · {formatCompensationEntry(entry) ?? 'Amount not stated'}
      {entry.payment_conditions && ` · ${entry.payment_conditions}`}
      {' · '}{formatCompensationOrigin(entry.origin)}
    </li>)}
  </ul> : <p>No compensation was recorded.</p>
}

function SavedPostingEvidence({ evaluation, importUrl }: { evaluation: MatchRecord; importUrl: string | null }) {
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
      {canonicalUrl && postingLink?.origin !== 'source' ? 'Open saved job link' : 'Open original job posting'}
    </a></p>}
    <PostingCardSourceEvidence source={postingSource} areSourcesVisible isModified={false}
      summaryLabel="Posting excerpts and sources" />
    <h5>Compensation at the decision</h5>
    <CompensationEntries entries={compensation.entries} />
    {compensation.entries.some(entry => entry.origin === 'user_defined') && paySource.source_urls.length > 0 &&
      <p>Compensation sources preserve the original evidence for this job.</p>}
    <PostingCardSourceEvidence source={paySource} areSourcesVisible isModified={false}
      summaryLabel="Compensation excerpts and attachments" />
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
  const { current_inputs: inputs, match: evaluation } = latest
  if (!inputs) return <p>The job is no longer available for a current evaluation.</p>
  return <>
    {latest.stale && <p className="posting-match__stale">Needs re-evaluation · Current {matchBasis(inputs)}</p>}
    {sameDecisionMatch(evaluation, captured) ? <p>Same saved evaluation as at the decision.</p> : <>
      <p>Review {evaluation.version}, saved revision {evaluation.revision} · {matchBasis(evaluation.inputs)}</p>
      {evaluation.goal_snapshot?.objective && <p>Goal: {evaluation.goal_snapshot.objective}</p>}
      <details>
        <summary>Review latest evidence</summary>
        <PostingCardMatchEvidence match={evaluation} />
      </details>
    </>}
    {cardEvidence && !sameCompensation(cardEvidence.compensation_entries, evaluation.posting_snapshot.compensation.entries) && <>
      <h5>Current Card compensation</h5>
      <p>Changed since the latest saved evaluation.</p>
      <CompensationEntries entries={cardEvidence.compensation_entries} />
    </>}
  </>
}

function SavedMatch({ match, side, workspace }: { match: DecisionMatch; side: string; workspace: string }) {
  const [readback, setReadback] = useState<{
    captured: MatchRecord; latest: EvaluationView; cardEvidence: MatchCardEvidence | null
  } | null>(null)
  const [status, setStatus] = useState<'idle' | 'loading' | 'failed'>('idle')
  const active = useRef<AbortController>(null)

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
    <summary>{side} · {matchLabel(match)} · Review {match.version}, saved revision {match.revision}</summary>
    {status === 'loading' && <p role="status">Reading the saved evaluation…</p>}
    {status === 'failed' && <>
      <p role="alert" className="market-page__error">Could not read the saved evaluation. Check the original workspace and retry.</p>
      <button type="button" className="market-page__action" onClick={() => void read()}>Retry saved evaluation</button>
    </>}
    {readback && <div className="market-decisions__evaluations">
      <section aria-label="Evaluation at the decision">
        <h4>Evaluation at the decision</h4>
        <p>Review {readback.captured.version}, saved revision {readback.captured.revision} · {matchBasis(readback.captured.inputs)}</p>
        {readback.captured.goal_snapshot?.objective && <p>Saved Goal: {readback.captured.goal_snapshot.objective}</p>}
        <PostingCardMatchEvidence match={readback.captured} />
        <SavedPostingEvidence evaluation={readback.captured} importUrl={readback.cardEvidence?.import_url ?? null} />
      </section>
      <section aria-label="Latest saved evaluation">
        <h4>Latest saved evaluation</h4>
        {status === 'failed' && <p>From the last successful read.</p>}
        <CurrentEvaluation captured={readback.captured} latest={readback.latest} cardEvidence={readback.cardEvidence} />
      </section>
    </div>}
  </details>
}

export function SavedDecisionDetails({ saved, workspace }: { saved: MarketDecision; workspace: string }) {
  const [openTask, setOpenTask] = useState(false)
  const taskTrigger = useRef<HTMLButtonElement>(null)
  const { source } = saved
  const sourceLinks = source.source_urls.filter((url, index) => index === 0 || url !== source.publisher_url)
  return <div className="market-decisions__detail posting-match">
    <dl>
      <div><dt>Decision</dt><dd>{decisionLabels[saved.action]} · {matchLabel(saved[saved.chosen_side])}</dd></div>
      <div><dt>Reason</dt><dd className="market-decisions__reason">{saved.reason}</dd></div>
      <div><dt>Saved in Berlin time</dt><dd><time dateTime={saved.captured_at}>{decisionTime.format(new Date(saved.captured_at))}</time></dd></div>
      <div><dt>Home task</dt><dd>{saved.task.title} · Revisit on <SavedDay day={saved.revisit_on} />
        <button type="button" ref={taskTrigger} className="market-page__action market-decisions__task"
          onClick={() => setOpenTask(true)}>Open saved Home task</button>
      </dd></div>
      <div><dt>Evaluation basis</dt><dd>Profile {saved.basis.profile_revision} · Goal {saved.basis.goal_revision} · Rules {saved.basis.rule_revision}</dd></div>
    </dl>
    <h3>Original source</h3>
    <p>{matchLabel(saved[saved.chosen_side])}{' · '}{source.publisher_url
      ? <a href={source.publisher_url} target="_blank" rel="noreferrer">{source.publisher ?? 'Source publisher'}</a>
      : source.publisher ?? 'Saved Card source'}
      {' · '}{source.observed_on ? <>Observed <SavedDay day={source.observed_on} /></> : 'Observation date unavailable'}
      {' · '}{source.published_on ? <>Published <SavedDay day={source.published_on} /></> : 'Publication date unavailable'}</p>
    {source.kind === 'observation' && sourceLinks.length > 0 && <ul className="market-decisions__links">
      {sourceLinks.map((url, index) => <li key={url}><a href={url} target="_blank" rel="noreferrer">
        {index === 0 ? 'Open original posting' : `Open source record ${index}`}
      </a></li>)}
    </ul>}
    {source.kind === 'card' && source.source_urls.length > 0 && <p>Open the job’s saved evaluation below to review its original posting and compensation evidence.</p>}
    {!source.source_urls.length && !source.publisher_url && <p>Source link unavailable.</p>}
    <SavedMatch match={saved.reference} side="Reference job" workspace={workspace} />
    <SavedMatch match={saved.related} side="Compared job" workspace={workspace} />
    {openTask && <SearchResultViewer target={{ kind: 'task', id: saved.task.task_id }} expectedWorkspaceFile={workspace}
      closeLabel="Back to saved decision" onClose={() => {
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
  const { copy } = useJobPageCopy()
  const [decisions, setDecisions] = useState<MarketDecision[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const active = useRef<AbortController>(null)

  useEffect(() => () => active.current?.abort(), [])

  async function load() {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setLoading(true)
    setError(null)
    try {
      const saved = await listDecisions(workspace, controller.signal)
      if (!controller.signal.aborted) setDecisions(saved)
    } catch (failure) {
      if (controller.signal.aborted) return
      if (failure instanceof DecisionError && failure.code === 'market.decision_workspace_changed') setDecisions(null)
      setError(failure instanceof Error ? failure.message : 'Could not read saved decisions. Try again.')
    } finally {
      if (active.current === controller) active.current = null
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  return <details className="market-decisions__history" onToggle={event => {
    if (event.target === event.currentTarget && event.currentTarget.open) void load()
  }}>
    <summary>{copy('savedDecisions')}</summary>
    {loading && <p role="status">Reading saved decisions…</p>}
    {error && <p role="alert" className="market-page__error">{error}</p>}
    {decisions?.length === 0 && <p>No saved decisions.</p>}
    {decisions && decisions.length > 0 && <ul className="market-decisions__list">
      {decisions.map(saved => <li key={saved.decision_id}>
        <details>
          <summary>{decisionLabels[saved.action]} · {matchLabel(saved[saved.chosen_side])} · Revisit <SavedDay day={saved.revisit_on} /></summary>
          <SavedDecisionDetails saved={saved} workspace={workspace} />
        </details>
      </li>)}
    </ul>}
    {(decisions !== null || error) && <button type="button" className="market-page__action" disabled={loading} onClick={() => void load()}>
      {error ? 'Retry saved decisions' : 'Refresh saved decisions'}
    </button>}
  </details>
}
