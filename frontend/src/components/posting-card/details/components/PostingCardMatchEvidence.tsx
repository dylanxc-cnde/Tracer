import { formatCompensationOrigin, matchTargetLabel } from '../PostingCardFormatters'
import { importanceLabels, matchDimensionLabels, statusLabels } from '../../../../profile/types/profileMatch'
import type { EvidenceReference, Judgment, MatchGroup, MatchRecord, MatchTarget } from '../../../../profile/types/profileMatch'

const ruleLabels = { all_of: 'All core items (AND)', any_of: 'One core option (OR)', unknown: 'Relationship unknown' }

function basis(record: MatchRecord, ref: EvidenceReference): string {
  const entry = ref.kind === 'profile' ? record.profile_snapshot?.evidence.find(e => e.evidence_id === ref.entry_id)
    : record.goal_snapshot?.constraints.find(e => e.constraint_id === ref.entry_id)
  return entry ? `${entry.label}${entry.description ? ` — ${entry.description}` : ''}` : 'Evidence unavailable in this snapshot'
}

function preferenceFacts(record: MatchRecord, target: MatchTarget): string {
  const kind = record.goal_snapshot?.constraints.find(e => e.constraint_id === target.constraint_id)?.kind
  const p = record.posting_snapshot
  const w = p.work_conditions
  switch (kind) {
    case 'work_type': return [p.classification.role_families?.value.join(', '), p.classification.workload_type?.value].filter(Boolean).join(' · ') || 'Not stated'
    case 'location': return [w.primary_address?.value, ...(w.address_candidates ?? [])].filter(Boolean).join(' · ') || 'Not stated'
    case 'office': return w.work_modes?.value.join(', ') || 'Not stated'
    case 'hours': return [w.weekly_hours ? `${w.weekly_hours.minimum ?? '?'}–${w.weekly_hours.maximum ?? '?'} hours/week` : null, w.schedule?.value].filter(Boolean).join(' · ') || 'Not stated'
    case 'availability': return [w.start_on?.value, w.duration?.value].filter(Boolean).join(' · ') || 'Not stated'
    case 'salary': return (p.compensation.entries ?? []).map(e => `${e.compensation_type}: ${e.minimum_amount ?? '?'}–${e.maximum_amount ?? '?'} ${e.currency ?? 'currency unknown'} / ${e.period ?? 'period unknown'} (${e.pay_basis}); ${e.applicable_groups.join(', ') || 'groups not stated'}; ${e.payment_conditions ?? 'conditions not stated'} · ${formatCompensationOrigin(e.origin)}`).join(' · ') || 'Not stated'
    default: return 'No confirmed Goal constraint'
  }
}

type Props = {
  match: MatchRecord
  onEdit?: (group: MatchGroup, target: MatchTarget, judgment: Judgment | undefined, trigger: HTMLButtonElement) => void
  editDisabled?: boolean
}

export function PostingCardMatchEvidence({ match, onEdit, editDisabled = false }: Props) {
  return <>
    <p className="posting-match__legend">Met: confirmed evidence satisfies the condition. Partially met: confirmed related evidence is insufficient. Confirmed gap: explicitly not satisfied. Unknown: insufficient information. Not applicable: explicitly irrelevant with a reason.</p>
    {match.groups.map(group => {
      const result = match.summary.groups.find(g => g.group_id === group.group_id)
      const source = group.dimension === 'qualification' || group.label === 'work_type' ? match.posting_snapshot.classification.source : group.dimension === 'capability' ? match.posting_snapshot.requirements.source : group.label === 'salary' ? match.posting_snapshot.compensation.source : match.posting_snapshot.work_conditions.source
      return <details className="posting-match__group" key={group.group_id}>
        <summary>{matchDimensionLabels[group.dimension]} · {group.label} <span className={`posting-match__status posting-match__status--${result?.status ?? 'unknown'}`}>{statusLabels[result?.status ?? 'unknown']}</span></summary>
        <p>{importanceLabels[result?.importance ?? group.importance]} · {ruleLabels[group.item_rule]} · Examples do not decide the group result.</p>
        {source?.excerpts.length > 0 && <details><summary>Posting source context (snapshot)</summary>{source.excerpts.map((excerpt, index) => <p key={index}>{excerpt}</p>)}</details>}
        {group.targets.map(target => {
          const judgment = match.judgments.find(j => j.target_id === target.target_id)
          const label = matchTargetLabel(group, target)
          return <div className="posting-match__target" key={target.target_id}>
            <div className="posting-match__heading"><strong>{label}{target.is_example ? ' (example)' : ''}</strong><span className={`posting-match__status posting-match__status--${judgment?.status ?? 'unknown'}`}>{statusLabels[judgment?.status ?? 'unknown']}</span></div>
            {group.dimension === 'preference' && <p>{group.label === 'salary' ? 'Saved compensation' : 'Posting facts'}: {preferenceFacts(match, target)}</p>}
            {!target.posting_available && <p>Posting information missing. This cannot be confirmed as satisfied or a gap.</p>}
            <p>{judgment?.confirmed_at ? 'User-confirmed judgment' : 'Not yet confirmed'}{judgment?.reason ? ` — ${judgment.reason}` : ''}</p>
            {judgment?.evidence.length ? <ul>{judgment.evidence.map(ref => <li key={`${ref.kind}:${ref.entry_id}`}>{basis(match, ref)}</li>)}</ul> : <p>No linked confirmed evidence.</p>}
            {onEdit && <button type="button" disabled={editDisabled} onClick={event => onEdit(group, target, judgment, event.currentTarget)}>Confirm or correct {label}</button>}
          </div>
        })}
      </details>
    })}
  </>
}
