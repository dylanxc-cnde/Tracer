import { useEffect, useRef, useState } from 'react'
import { PostingCardMatchEvidence } from '../components/posting-card/details/components/PostingCardMatchEvidence'
import { SearchResultViewer } from '../components/search/SearchResultViewer'
import { getPostingMatchHistory } from '../profile/api/profileMatch'
import type { MatchRecord } from '../profile/types/profileMatch'
import { DecisionError, listDecisions, sameDecisionMatch } from './decisions'
import type { DecisionAction, DecisionMatch, MarketDecision } from './decisions'
import { formatDay } from './observations'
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

function SavedMatch({ match, side, workspace }: { match: DecisionMatch; side: string; workspace: string }) {
  const [evaluation, setEvaluation] = useState<MatchRecord | null>(null)
  const [status, setStatus] = useState<'idle' | 'loading' | 'failed'>('idle')
  const active = useRef<AbortController>(null)

  useEffect(() => () => active.current?.abort(), [])

  async function read() {
    if (active.current || evaluation) return
    const controller = new AbortController()
    active.current = controller
    setStatus('loading')
    try {
      const { records } = await getPostingMatchHistory(match.card_key, controller.signal, {
        workspaceFile: workspace, includeRevisions: true,
      })
      const saved = records.find(record => sameDecisionMatch(record, match) && record.version === match.version)
      if (!saved) throw new Error('Saved evaluation is unavailable')
      if (!controller.signal.aborted) {
        setEvaluation(saved)
        setStatus('idle')
      }
    } catch {
      if (!controller.signal.aborted) setStatus('failed')
    } finally {
      if (active.current === controller) active.current = null
    }
  }

  return <details className="market-decisions__match" onToggle={event => {
    if (event.target === event.currentTarget && event.currentTarget.open && status === 'idle') void read()
  }}>
    <summary>{side} · {matchLabel(match)} · Review {match.version}, saved revision {match.revision}</summary>
    {status === 'loading' && <p role="status">Reading the saved evaluation…</p>}
    {status === 'failed' && <>
      <p role="alert" className="market-page__error">Could not read the saved evaluation. Check the original workspace and retry.</p>
      <button type="button" className="market-page__action" onClick={() => void read()}>Retry saved evaluation</button>
    </>}
    {evaluation && <>
      {evaluation.goal_snapshot?.objective && <p>Saved Goal: {evaluation.goal_snapshot.objective}</p>}
      <PostingCardMatchEvidence match={evaluation} />
    </>}
  </details>
}

export function SavedDecisionDetails({ saved, workspace }: { saved: MarketDecision; workspace: string }) {
  const [openTask, setOpenTask] = useState(false)
  const taskTrigger = useRef<HTMLButtonElement>(null)
  const { source } = saved
  const sourceLinks = source.source_urls.filter(url => url !== source.publisher_url)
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
    <p>{source.publisher_url
      ? <a href={source.publisher_url} target="_blank" rel="noreferrer">{source.publisher ?? 'Source publisher'}</a>
      : source.publisher ?? 'Saved Card source'}
      {' · '}{source.observed_on ? <>Observed <SavedDay day={source.observed_on} /></> : 'Observation date unavailable'}
      {' · '}{source.published_on ? <>Published <SavedDay day={source.published_on} /></> : 'Publication date unavailable'}</p>
    {sourceLinks.length > 0 && <ul className="market-decisions__links">
      {sourceLinks.map((url, index) => <li key={url}><a href={url} target="_blank" rel="noreferrer">
        {index === 0 ? 'Open original posting' : `Open source record ${index}`}
      </a></li>)}
    </ul>}
    {!source.source_urls.length && !source.publisher_url && <p>Source link unavailable.</p>}
    <SavedMatch match={saved.reference} side="Reference job" workspace={workspace} />
    <SavedMatch match={saved.related} side="Compared job" workspace={workspace} />
    {openTask && <SearchResultViewer target={{ kind: 'task', id: saved.task.task_id }} expectedWorkspaceFile={workspace}
      closeLabel="Back to saved decision" onClose={() => {
        setOpenTask(false)
        taskTrigger.current?.focus({ preventScroll: true })
      }} />}
  </div>
}

export function MarketSavedDecisions({ workspace }: { workspace: string }) {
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
    <summary>Saved decisions</summary>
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
