import { useId } from 'react'
import type { CompensationCorrections, CompensationRangeDraft } from '../../postings/postingCompensationCorrection'
import type { ParsedPosting } from '../../postings/types/postingParse'
import { formatAddressPreview } from '../posting-card/details/PostingCardFormatters'
import { PostingCardSourceEvidence } from '../posting-card/details/components/PostingCardSourceEvidence'
import { PostingCandidateReview } from './PostingCandidateReview'

type PostingCandidateCardProps = {
  posting: ParsedPosting
  isSelected: boolean
  isObservedReview?: boolean
  isConfirmedRecovery?: boolean
  isSelectionDisabled: boolean
  onSelect: () => void
  compensationCorrections?: CompensationCorrections
  onCompensationCorrection: (entryIndex: number, range: CompensationRangeDraft) => void
}

export function PostingCandidateCard({
  posting,
  isSelected,
  isObservedReview,
  isConfirmedRecovery,
  isSelectionDisabled,
  onSelect,
  compensationCorrections,
  onCompensationCorrection,
}: PostingCandidateCardProps) {
  const titleId = useId()
  const title =
    posting.details.identity.position_title?.value ?? 'Unknown position'

  const company =
    posting.details.identity.company_name?.value ?? 'Unknown company'

  const location = formatAddressPreview(
    posting.details.work_conditions.primary_address?.value ?? null,
  ) ?? 'Unknown location'

  const workModes =
    posting.details.work_conditions.work_modes?.value.join(', ') ??
    'Unknown work mode'
  const publishedOn = posting.details.identity.published_on?.value

  return (
    <article
      aria-labelledby={titleId}
      data-observed-review={isObservedReview || undefined}
      className={
        isSelected
          ? 'posting-candidate posting-candidate--selected'
          : 'posting-candidate'
      }
    >
      <h3 id={titleId} className="posting-candidate__title">{title}</h3>

      <p className="posting-candidate__metadata">{company}</p>
      <p className="posting-candidate__metadata">{location}</p>
      <p className="posting-candidate__metadata">{workModes}</p>
      {isObservedReview && <>
        <p className="posting-candidate__metadata">Published {publishedOn ? <time dateTime={publishedOn}>{publishedOn}</time> : 'date unknown'}</p>
        {posting.details.compensation.entries.length === 0 && <p className="posting-candidate__metadata">Compensation unknown</p>}
        {!posting.details.classification.eligibility && <p className="posting-candidate__metadata">Eligibility unknown</p>}
        <PostingCardSourceEvidence source={posting.details.identity.source} areSourcesVisible isModified={false}
          summaryLabel="View observation sources" />
      </>}

      <PostingCandidateReview
        posting={posting}
        titleId={titleId}
        isConfirmedRecovery={isConfirmedRecovery}
        compensationCorrections={compensationCorrections}
        onCompensationCorrection={onCompensationCorrection}
        isCorrectionDisabled={isSelectionDisabled}
      />

      <button
        className="button--primary posting-candidate__select-button"
        type="button"
        disabled={isSelectionDisabled}
        onClick={onSelect}
      >
        {isSelected ? 'Selected' : 'Select'}
      </button>
    </article>
  )
}
