import './PostingCardVacation.css'
import type { Compensation } from '../../../../postings/types/postingDetails'
import { useCardDetailCopy } from '../cardDetailCopy'

type PostingCardVacationProps = {
  vacationDays: Compensation['vacation_days']
  draft: string
  isEditing: boolean
  isSavingCardChanges: boolean
  onVacationDaysChange: (value: string) => void
}

export function PostingCardVacation({
  vacationDays,
  draft,
  isEditing,
  isSavingCardChanges,
  onVacationDaysChange,
}: PostingCardVacationProps) {
  const { language, copy } = useCardDetailCopy()
  const days = vacationDays?.value
  const displayedValue = isEditing ? draft : days === undefined ? '' : new Intl.NumberFormat(language).format(days)
  const isEmpty = displayedValue.trim().length === 0

  return (
    <div className="posting-card-vacation">
      <span className="posting-card-vacation__value">
        <span
          className={`posting-card-vacation__text${isEditing ? ' posting-card-vacation__text--sizing' : ''}${isEmpty ? ' posting-card-details__empty-value' : ''}`}
          aria-hidden={isEditing ? true : undefined}
        >
          {isEmpty ? '—' : displayedValue}
        </span>

        {isEditing && (
          <input
            className="posting-card-vacation__input"
            type="text"
            inputMode="numeric"
            aria-label={copy('vacationDays')}
            value={draft}
            disabled={isSavingCardChanges}
            onChange={(event) => onVacationDaysChange(event.target.value)}
          />
        )}
      </span>

      {(isEditing || !isEmpty) && <span>{copy(!isEditing && days === 1 ? 'oneDayPerYear' : 'daysPerYear')}</span>}
    </div>
  )
}
