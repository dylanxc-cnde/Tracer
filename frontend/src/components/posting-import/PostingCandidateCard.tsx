import { useId } from 'react'
import type { CompensationCorrections, CompensationRangeDraft } from '../../postings/postingCompensationCorrection'
import type { ParsedPosting } from '../../postings/types/postingParse'
import { formatAddressPreview } from '../posting-card/details/PostingCardFormatters'
import { PostingCandidateReview } from './PostingCandidateReview'

type PostingCandidateCardProps = {
  posting: ParsedPosting
  isSelected: boolean
  isSelectionDisabled: boolean
  onSelect: () => void
  compensationCorrections?: CompensationCorrections
  onCompensationCorrection: (entryIndex: number, range: CompensationRangeDraft) => void
}

export function PostingCandidateCard({
  posting,
  isSelected,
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

  return (
    <article
      aria-labelledby={titleId}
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

      <PostingCandidateReview
        posting={posting}
        titleId={titleId}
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
