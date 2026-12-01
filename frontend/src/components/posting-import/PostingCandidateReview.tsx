import {
  checkCompensationCorrection, createCompensationRangeDraft, needsCompensationCorrection,
} from '../../postings/postingCompensationCorrection'
import type { CompensationCorrections, CompensationRangeDraft } from '../../postings/postingCompensationCorrection'
import type { CompensationType, Requirement, RequirementImportance } from '../../postings/types/postingDetails'
import type { ParsedPosting } from '../../postings/types/postingParse'
import { formatCompensationEntry, formatRequirementItemRuleLabel } from '../posting-card/details/PostingCardFormatters'
import { PostingCardSourceEvidence } from '../posting-card/details/components/PostingCardSourceEvidence'
import { getAmbiguityFieldLabel } from './PostingAmbiguityLabels'
import './PostingCandidateReview.css'

const importanceLabels: Record<RequirementImportance, string> = {
  required: 'Required',
  preferred: 'Nice to have',
  unknown: 'Importance unknown',
}

const compensationLabels: Record<CompensationType, string> = {
  base_salary: 'Base salary', bonus: 'Bonus', allowance: 'Allowance', other: 'Other',
}

function RequirementGroup({ group }: { group: Requirement }) {
  const items = group.items.filter(item => !item.is_example)
  const examples = group.items.filter(item => item.is_example)

  return (
    <li>
      <strong>{importanceLabels[group.importance]}</strong>
      {items.length > 0 && <>
        <p>{formatRequirementItemRuleLabel(group.item_rule)}</p>
        <ul>{items.map((item, index) => <li key={index}>{item.name}</li>)}</ul>
      </>}
      {examples.length > 0 && <>
        <p>Examples</p>
        <ul>{examples.map((item, index) => <li key={index}>{item.name}</li>)}</ul>
      </>}
    </li>
  )
}

type PostingCandidateReviewProps = {
  posting: ParsedPosting
  titleId: string
  isConfirmedRecovery?: boolean
  compensationCorrections?: CompensationCorrections
  onCompensationCorrection: (entryIndex: number, range: CompensationRangeDraft) => void
  isCorrectionDisabled: boolean
}

export function PostingCandidateReview({
  posting, titleId, isConfirmedRecovery, compensationCorrections, onCompensationCorrection, isCorrectionDisabled,
}: PostingCandidateReviewProps) {
  const { details, parse_ambiguities: ambiguities } = posting
  const { role_content: role, requirements, classification, compensation } = details
  const hasLocationAmbiguity = ambiguities.some(ambiguity => getAmbiguityFieldLabel(ambiguity.field_path) === 'Location')
  const hasRoleDetails = role.role_summary !== null || role.responsibilities.length > 0
  const notice = hasLocationAmbiguity ? 'Location needs review' : 'Extraction needs review'
  const noticeId = `${titleId}-review-notice`
  const correctionNoticeId = `${titleId}-compensation-notice`
  const corrections = compensation.entries.flatMap((entry, index) => {
    if (isConfirmedRecovery || !needsCompensationCorrection(entry)) return []
    const range = compensationCorrections?.[index] ?? createCompensationRangeDraft(entry)
    return [{ entry, index, range, error: checkCompensationCorrection(range, entry).error }]
  })
  const requiresCorrection = corrections.some(({ error }) => error !== null)
  const description = [titleId, ambiguities.length > 0 ? noticeId : null, requiresCorrection ? correctionNoticeId : null]
    .filter(Boolean).join(' ')

  return <>
    {ambiguities.length > 0 && <p id={noticeId} className="posting-candidate-review__notice">{notice}</p>}
    {requiresCorrection && <p id={correctionNoticeId} className="posting-candidate-review__notice">
      Correct the compensation range before saving.
    </p>}
    <details className="posting-candidate-review">
      <summary aria-describedby={description}>Review proposal</summary>
      <div className="posting-candidate-review__content">
        {ambiguities.length > 0 && (
          <section>
            <h4>Uncertainties</h4>
            <ul className="posting-candidate-review__entries">
              {ambiguities.map((ambiguity, index) => (
                <li key={`${ambiguity.field_path}-${index}`}>
                  <strong>{getAmbiguityFieldLabel(ambiguity.field_path)}</strong>
                  <p>{ambiguity.description}</p>
                  {ambiguity.alternatives.length > 0 && <>
                    <p>Alternatives</p>
                    <ul>
                      {ambiguity.alternatives.map((alternative, alternativeIndex) => (
                        <li key={alternativeIndex}>{alternative}</li>
                      ))}
                    </ul>
                  </>}
                  <PostingCardSourceEvidence
                    source={ambiguity.source}
                    areSourcesVisible
                    isModified={false}
                    summaryLabel="View uncertainty source"
                  />
                </li>
              ))}
            </ul>
          </section>
        )}

        {isConfirmedRecovery && compensation.entries.length > 0 && <section>
          <h4>Confirmed compensation</h4>
          <ul className="posting-candidate-review__entries">
            {compensation.entries.map((entry, index) => <li key={index}>
              <strong>{compensationLabels[entry.compensation_type]}</strong>
              <p>{formatCompensationEntry(entry)}</p>
              {entry.origin === 'user_defined' && <p>User-entered</p>}
            </li>)}
          </ul>
          <PostingCardSourceEvidence
            source={compensation.source}
            areSourcesVisible
            isModified={false}
            summaryLabel="View recorded compensation source"
          />
        </section>}

        {corrections.length > 0 && <section>
          <h4>Compensation</h4>
          {corrections.map(({ entry, index, range, error }) => {
            const errorId = `${titleId}-compensation-${index}-error`
            return <fieldset className="posting-candidate-review__compensation" key={index} disabled={isCorrectionDisabled}>
              <legend>Salary entry {index + 1} · {compensationLabels[entry.compensation_type]}</legend>
              <div className="posting-candidate-review__amounts">
                {(['minimum', 'maximum'] as const).map(bound => <label key={bound}>
                  {bound === 'minimum' ? 'Minimum amount' : 'Maximum amount'}
                  <input
                    type="text"
                    inputMode="decimal"
                    value={range[bound]}
                    aria-invalid={error !== null || undefined}
                    aria-describedby={error === null ? undefined : errorId}
                    onChange={event => onCompensationCorrection(index, { ...range, [bound]: event.target.value })}
                  />
                </label>)}
              </div>
              <p id={errorId} aria-live="polite" className="posting-candidate-review__range-error">{error}</p>
            </fieldset>
          })}
          <PostingCardSourceEvidence
            source={compensation.source}
            areSourcesVisible
            isModified={corrections.some(({ error }) => error === null)}
            summaryLabel="View compensation source"
          />
        </section>}

        <section>
          <h4>Role and responsibilities</h4>
          {!hasRoleDetails && <p>Role details unknown</p>}
          {role.role_summary && <p>{role.role_summary.value}</p>}
          {role.responsibilities.length > 0 && (
            <ul>
              {role.responsibilities.map((responsibility, index) => <li key={index}>{responsibility.value}</li>)}
            </ul>
          )}
          {hasRoleDetails && (
            <PostingCardSourceEvidence
              source={role.source}
              areSourcesVisible
              isModified={false}
              summaryLabel="View role source"
            />
          )}
        </section>

        <section>
          <h4>Requirements</h4>
          {classification.eligibility && <>
            <p><strong>Eligibility</strong> {classification.eligibility.value}</p>
            <PostingCardSourceEvidence
              source={classification.source}
              areSourcesVisible
              isModified={false}
              summaryLabel="View eligibility source"
            />
          </>}
          {requirements.groups.length > 0 ? <>
            <ul className="posting-candidate-review__entries">
              {requirements.groups.map((group, index) => <RequirementGroup key={index} group={group} />)}
            </ul>
            <PostingCardSourceEvidence
              source={requirements.source}
              areSourcesVisible
              isModified={false}
              summaryLabel="View requirements source"
            />
          </> : <p>Requirement groups unknown</p>}
        </section>
      </div>
    </details>
  </>
}
