import { useCardDetailCopy } from '../cardDetailCopy'
import './PostingCardSaveError.css'

type PostingCardSaveErrorProps = {
  message: string
  onDismiss: () => void
}

export function PostingCardSaveError({
  message,
  onDismiss,
}: PostingCardSaveErrorProps) {
  const { copy } = useCardDetailCopy()
  return (
    <div className="posting-card-save-error">
      <div className="posting-card-save-error__content" role="alert">
        <p className="posting-card-save-error__message">{message}</p>
      </div>

      <button
        className="posting-card-save-error__dismiss"
        type="button"
        aria-label={copy('dismissError')}
        onClick={onDismiss}
      >
        {copy('dismiss')}
      </button>
    </div>
  )
}
