import { useId, useRef } from 'react'
import { reviewTimeFormat } from '../../home/api/weeklyReview'
import type { WeeklyReviewApplication, WeeklyReviewMarket } from '../../home/api/weeklyReview'
import type { DecisionMatch } from '../../market/decisions'
import { formatDay, regions, workModes } from '../../market/observations'
import { changedFieldLabels, trackingReviewKey } from '../../market/marketTracking'
import { MarketTrackedFieldEvidence } from '../../market/MarketTrackedFieldEvidence'
import type { SearchTarget } from '../../search/types/search'
import { RecordedApplicationMaterials } from './HomeApplicationMaterials'

export type WeeklyEvidenceRecord = {
  target: SearchTarget
  expectedCard?: string
  interviewApplication?: string
}
type OpenRecord = (record: WeeklyEvidenceRecord, trigger: HTMLButtonElement) => void
type Controls = { workspaceFile: string; openingDisabled: boolean; onOpenRecord: OpenRecord }

const changeLabels = { new: 'New posting', changed: 'Changed posting', reposted: 'Reposted job' }
const decisionLabels = { follow_up: 'Follow up', later: 'Decide later' }
const decisionSources = { observation: 'Observed posting', card: 'Saved card' }

function Day({ date }: { date: string }) {
  return <time dateTime={date}>{formatDay(date)}</time>
}

function SavedTime({ instant }: { instant: string }) {
  return <time dateTime={instant}>{reviewTimeFormat.format(new Date(instant))}</time>
}

function matchLabel(match: DecisionMatch) {
  return [match.title?.trim() || 'Untitled saved job', match.company?.trim()].filter(Boolean).join(' · ')
}

function OriginalApplication({ application, workspaceFile, openingDisabled, onOpenRecord }: Controls & {
  application: WeeklyReviewApplication
}) {
  const id = useId()
  const { assessment } = application
  return <li>
    <p id={id}>Applied <Day date={application.applied_on} />
      {application.cv_version && <> · CV {application.cv_version}</>}
      {application.cover_letter_version && <> · Cover letter {application.cover_letter_version}</>}
      {assessment && <> · Evaluation revision {assessment.revision}</>}</p>
    <button type="button" aria-describedby={id} aria-haspopup="dialog" disabled={openingDisabled} onClick={event => {
      onOpenRecord({ target: { kind: 'application', id: application.application_id }, expectedCard: application.card_key }, event.currentTarget)
    }}>Open original application</button>
    {(application.cv_version || application.cover_letter_version) &&
      <RecordedApplicationMaterials record={application} titleId={id} workspaceFile={workspaceFile} />}
  </li>
}

export function WeeklyMarketActivity({ market, workspaceFile, openingDisabled, onOpenRecord }: Controls & {
  market: WeeklyReviewMarket
}) {
  const decisionHeadings = useRef(new Map<string, HTMLHeadingElement>())
  const controls = { workspaceFile, openingDisabled, onOpenRecord }
  const decisionById = new Map(market.decisions.map(({ decision }) => [decision.decision_id, decision]))
  return <section className="weekly-review__section" aria-label="Market activity for this week">
    <h3>Market activity</h3>
    <h4>Handled job changes</h4>
    {market.handled.length === 0 && <p>No job changes were marked handled this week.</p>}
    {market.undated_handled_count > 0 && <p className="weekly-review__muted">
      {market.undated_handled_count} undated handled {market.undated_handled_count === 1 ? 'change' : 'changes'} from earlier tracking.
    </p>}
    {market.handled.length > 0 && <ul className="weekly-review__market-list" aria-label="Handled jobs">
      {market.handled.map(({ handled_at: handledAt, item, applications, decision_ids: decisionIds }) => {
        const { snapshot, change } = item
        const { job } = change
        const scope = [job.employer, job.role, job.region && regions[job.region], job.work_mode && workModes[job.work_mode]]
          .filter(Boolean).join(' · ')
        return <li key={trackingReviewKey(item)}>
          <article className="weekly-review__evidence" aria-label={`${job.title} · ${job.posted_workplace_address ?? job.source_posting_id}`}>
            <h5>{job.title}</h5>
            <p>{scope}</p>
            <p>{changeLabels[change.kind]} · Observed <Day date={snapshot.observed_on} /> · Handled <SavedTime instant={handledAt} /></p>
            {change.changed_fields.length > 0 && <p>Changed fields · {change.changed_fields.map(field => changedFieldLabels[field]).join(', ')}</p>}
            <p><a href={job.source_url} target="_blank" rel="noreferrer">Open original posting</a>
              {job.source_record_url && job.source_record_url !== job.source_url && <> · <a href={job.source_record_url} target="_blank"
                rel="noreferrer">Open observation source</a></>}</p>
            <MarketTrackedFieldEvidence change={change} observedOn={snapshot.observed_on} />
            {decisionIds.map(id => {
              const decision = decisionById.get(id)
              return decision && <button key={id} type="button" disabled={openingDisabled} onClick={() => decisionHeadings.current.get(id)?.focus()}>
                Go to decision · {decisionLabels[decision.action]} · {matchLabel(decision[decision.chosen_side])} · {decisionSources[decision.source.kind]}
              </button>
            })}
            {applications.length > 0 && <ul className="weekly-review__market-list" aria-label="Applications for this saved job">
              {applications.map(application => <OriginalApplication key={application.application_id} application={application} {...controls} />)}
            </ul>}
          </article>
        </li>
      })}
    </ul>}
    <h4>Saved decisions</h4>
    {market.decisions.length === 0 && <p>No decisions were saved this week.</p>}
    {market.decisions.length > 0 && <ul className="weekly-review__market-list" aria-label="Decisions for this week">
      {market.decisions.map(({ decision, applications }) => {
        const chosen = decision[decision.chosen_side]
        const other = decision.chosen_side === 'reference' ? decision.related : decision.reference
        const id = decision.decision_id
        const { source, task } = decision
        return <li key={id}>
          <article className="weekly-review__evidence" aria-label={`Decision for ${matchLabel(chosen)}`}>
            <h5 tabIndex={-1} className="weekly-review__decision-title" ref={heading => {
              if (heading) decisionHeadings.current.set(id, heading)
              else decisionHeadings.current.delete(id)
            }}>{decisionLabels[decision.action]} · {matchLabel(chosen)}</h5>
            <p>Decided <SavedTime instant={decision.captured_at} /></p>
            <p>Source · {decisionSources[source.kind]}</p>
            <p className="weekly-review__text"><strong>Reason</strong> · {decision.reason}</p>
            <p>Evaluation {chosen.version}, revision {chosen.revision} · Compared with {matchLabel(other)}, evaluation {other.version}, revision {other.revision}
              {' · '}Profile {decision.basis.profile_revision} · Goal {decision.basis.goal_revision}</p>
            {source.observed_on && <p>Source observation <Day date={source.observed_on} />
              {source.publisher_url && <> · <a href={source.publisher_url} target="_blank" rel="noreferrer">
                {source.publisher ?? 'Observation publisher'}
              </a></>}</p>}
            {source.source_urls.filter(url => url !== source.publisher_url).map((url, index) => <a key={url} href={url} target="_blank"
              rel="noreferrer">{index === 0 ? 'Open decision source' : `Open source record ${index + 1}`}</a>)}
            <p>{task.title} · {task.completed_at ? <>Completed <SavedTime instant={task.completed_at} /></>
              : <>Open · Revisit <Day date={decision.revisit_on} /></>}</p>
            <button type="button" aria-haspopup="dialog" disabled={openingDisabled} onClick={event => {
              onOpenRecord({ target: { kind: 'task', id: task.task_id } }, event.currentTarget)
            }}>Open saved Home task</button>
            {applications.length > 0 && <ul className="weekly-review__market-list" aria-label="Applications for this saved job">
              {applications.map(application => <OriginalApplication key={application.application_id} application={application} {...controls} />)}
            </ul>}
          </article>
        </li>
      })}
    </ul>}
  </section>
}
