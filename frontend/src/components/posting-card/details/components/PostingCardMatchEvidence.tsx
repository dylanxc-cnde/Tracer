import { formatCardFact, formatCompensationEntry, formatWeeklyHours, matchTargetLabel } from '../PostingCardFormatters'
import { formatDate } from '../../../../presentation'
import type { Language } from '../../../../firstVisitLanguage'
import type { EvidenceReference, Judgment, MatchGroup, MatchRecord, MatchTarget } from '../../../../profile/types/profileMatch'
import { matchGroupName, useMatchEvidenceCopy, type MatchEvidenceCopy } from './matchEvidenceCopy'

function basis(record: MatchRecord, ref: EvidenceReference, copy: MatchEvidenceCopy): string {
  const entry = ref.kind === 'profile' ? record.profile_snapshot?.evidence.find(e => e.evidence_id === ref.entry_id)
    : record.goal_snapshot?.constraints.find(e => e.constraint_id === ref.entry_id)
  return entry ? `${entry.label}${entry.description ? ` — ${entry.description}` : ''}` : copy('unavailableEvidence')
}

function evidenceTargetLabel(group: MatchGroup, target: MatchTarget, copy: MatchEvidenceCopy) {
  const label = matchTargetLabel(group, target)
  if (target.posting_available || target.constraint_id) return label
  if (group.dimension === 'qualification' && group.label === 'Applicant eligibility' && label === 'Eligibility not stated') return copy('unstatedEligibility')
  if (group.dimension === 'capability' && group.label === 'Capability requirements' && label === 'Requirements not stated') return copy('unstatedRequirements')
  if (group.dimension === 'preference' && group.label === 'Search constraints' && label === 'No search constraints confirmed') return copy('unconfirmedConstraints')
  return label
}

function preferenceFacts(record: MatchRecord, target: MatchTarget, language: Language, copy: MatchEvidenceCopy): string {
  const kind = record.goal_snapshot?.constraints.find(e => e.constraint_id === target.constraint_id)?.kind
  const p = record.posting_snapshot
  const w = p.work_conditions
  const absent = copy('absentFact')
  switch (kind) {
    case 'work_type': {
      const families = p.classification.role_families?.value.map(value => formatCardFact(value, language))
      const workload = p.classification.workload_type?.value
      return [...(families ?? []), workload && formatCardFact(workload, language)].filter(Boolean).join(' · ') || absent
    }
    case 'location': return [w.primary_address?.value, ...(w.address_candidates ?? [])].filter(Boolean).join(' · ') || absent
    case 'office': return w.work_modes?.value.map(value => formatCardFact(value, language)).join(' · ') || absent
    case 'hours': return [w.weekly_hours && formatWeeklyHours(w.weekly_hours, language), w.schedule?.value].filter(Boolean).join(' · ') || absent
    case 'availability': {
      const start = w.start_on?.value
      const date = start && /^\d{4}-\d{2}-\d{2}$/.test(start) ? formatDate(start, language) || start : start
      return [date, w.duration?.value].filter(Boolean).join(' · ') || absent
    }
    case 'salary': return (p.compensation.entries ?? []).map(entry => {
      const origin = copy(entry.origin === 'source' ? 'fromSource' : entry.origin === 'user_defined' ? 'fromUser' : 'originUnknown')
      const amount = formatCompensationEntry(entry, language) ?? [...entry.applicable_groups, absent].join(' · ')
      return [`${formatCardFact(entry.compensation_type, language)}: ${amount}`, entry.payment_conditions, origin]
        .filter(Boolean).join(' · ')
    }).join(' · ') || absent
    default: return copy('absentPreference')
  }
}

type Props = {
  match: MatchRecord
  onEdit?: (group: MatchGroup, target: MatchTarget, judgment: Judgment | undefined, trigger: HTMLButtonElement) => void
  editDisabled?: boolean
}

export function PostingCardMatchEvidence({ match, onEdit, editDisabled = false }: Props) {
  const { copy, language } = useMatchEvidenceCopy()
  return <>
    {match.groups.map(group => {
      const result = match.summary.groups.find(g => g.group_id === group.group_id)
      const source = group.dimension === 'qualification' || group.label === 'work_type' ? match.posting_snapshot.classification.source : group.dimension === 'capability' ? match.posting_snapshot.requirements.source : group.label === 'salary' ? match.posting_snapshot.compensation.source : match.posting_snapshot.work_conditions.source
      const importance = result?.importance ?? group.importance
      return <details className="posting-match__group" key={group.group_id}>
        <summary>{copy(group.dimension)} · {matchGroupName(group, copy)} <span className={`posting-match__status posting-match__status--${result?.status ?? 'unknown'}`}>{copy(result?.status ?? 'unknown')}</span></summary>
        <p>{copy(importance === 'unknown' ? 'priorityUnknown' : importance)} · {copy(group.item_rule === 'unknown' ? 'unclearRule' : group.item_rule)} · {copy('examples')}</p>
        {source?.excerpts.length > 0 && <details><summary>{copy('source')}</summary>{source.excerpts.map((excerpt, index) => <p key={index}>{excerpt}</p>)}</details>}
        {group.targets.map(target => {
          const judgment = match.judgments.find(j => j.target_id === target.target_id)
          const label = evidenceTargetLabel(group, target, copy)
          return <div className="posting-match__target" key={target.target_id}>
            <div className="posting-match__heading"><strong>{target.is_example ? copy('example', label) : label}</strong><span className={`posting-match__status posting-match__status--${judgment?.status ?? 'unknown'}`}>{copy(judgment?.status ?? 'unknown')}</span></div>
            {group.dimension === 'preference' && <p>{copy(group.label === 'salary' ? 'savedPay' : 'postingFacts', preferenceFacts(match, target, language, copy))}</p>}
            {!target.posting_available && <p>{copy('unavailablePosting')}</p>}
            <p>{copy(judgment?.confirmed_at ? 'confirmedJudgment' : 'unconfirmedJudgment')}{judgment?.reason ? ` — ${judgment.reason}` : ''}</p>
            {judgment?.evidence.length ? <ul>{judgment.evidence.map(ref => <li key={`${ref.kind}:${ref.entry_id}`}>{basis(match, ref, copy)}</li>)}</ul> : <p>{copy('noLinkedEvidence')}</p>}
            {onEdit && <button type="button" disabled={editDisabled} onClick={event => onEdit(group, target, judgment, event.currentTarget)}>{copy('editJudgment', label)}</button>}
          </div>
        })}
      </details>
    })}
  </>
}
