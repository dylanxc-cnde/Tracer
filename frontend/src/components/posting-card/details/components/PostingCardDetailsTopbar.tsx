import type { RefCallback, RefObject } from 'react'
import { useCardDetailCopy } from '../cardDetailCopy'

type PostingCardDetailsTopbarProps = {
  displayedTitle: string
  positionTitle: string | null
  isPositionTitleVisible: boolean
  isEditing: boolean
  isSavingCardChanges: boolean
  isRecoveryLocked: boolean
  editButton: RefCallback<HTMLButtonElement>
  saveButton: RefObject<HTMLButtonElement | null>
  hasChanges: boolean
  onCancel: () => void
  onClose: () => void
  onEdit: () => void
  onSave: () => void
  isReadOnly: boolean
}

export function PostingCardDetailsTopbar({
  displayedTitle,
  positionTitle,
  isPositionTitleVisible,
  isEditing,
  isSavingCardChanges,
  isRecoveryLocked,
  editButton,
  saveButton,
  hasChanges,
  onCancel,
  onClose,
  onEdit,
  onSave,
  isReadOnly,
}: PostingCardDetailsTopbarProps) {
  const { copy, t } = useCardDetailCopy()
  const editLabel = copy(isEditing ? 'cancelEditing' : 'edit')
  return (
    <div className="posting-card-details__topbar">
      <div className="posting-card-details__title-group">
        <h2 className="posting-card-details__title">{displayedTitle}</h2>

        {isPositionTitleVisible && (
          <details className="posting-card-details__position-title">
            <summary>{copy('positionTitle')}</summary>
            <p>{positionTitle}</p>
          </details>
        )}
      </div>

      <div className="posting-card-details__topbar-actions">
        {!isReadOnly && (<button
          ref={editButton}
          className="posting-card-details__edit-toggle"
          type="button"
          aria-label={editLabel}
          title={editLabel}
          disabled={isSavingCardChanges || isRecoveryLocked}
          onClick={isEditing ? onCancel : onEdit}
        >
          <span aria-hidden="true">{isEditing ? '×' : '✎'}</span>
        </button>
        )}

        {!isReadOnly && isEditing ? (
          <button
            ref={saveButton}
            className="button--primary posting-card-details__primary-action"
            type="button"
            disabled={isSavingCardChanges || isRecoveryLocked || !hasChanges}
            onClick={onSave}
          >
            {copy(isSavingCardChanges ? 'saving' : 'save')}
          </button>
        ) : (
          <button
            className="button--primary posting-card-details__primary-action"
            type="button"
            onClick={onClose}
          >
            {t('close')}
          </button>
        )}
      </div>
    </div>
  )
}
