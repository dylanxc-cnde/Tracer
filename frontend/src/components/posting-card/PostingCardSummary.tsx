import { useFirstVisitLanguage } from '../../firstVisitLanguage'
import { formatDateTime } from '../../presentation'
import type { PostingCard } from '../../postings/types/postingCard'
import { formatAddressPreview, visiblePostingText } from './details/PostingCardFormatters'

type PostingCardSummaryProps = {
    card: PostingCard
    isDeleting: boolean
    onDelete: (cardKey: string) => void
    onOpen: (card: PostingCard) => void
    onShowOriginal?: (cardKey: string) => void
}

export function PostingCardSummary(
    {card, isDeleting, onDelete, onOpen, onShowOriginal} : PostingCardSummaryProps
) {
    const { language, t } = useFirstVisitLanguage()
    const posting = card.posting
    const title = visiblePostingText(card.posting_alias) ??
        visiblePostingText(posting.identity.position_title?.value) ??
        'Unknown position'

    const company = posting.identity.company_name?.value ??
        'Unknown company'

    const location = formatAddressPreview(
        posting.work_conditions.primary_address?.value ?? null,
    ) ?? 'Unknown location'

    const workMode =
        posting.work_conditions.work_modes?.value.join(', ') ??
        'Unknown workmode'

    return (
        <article className="posting-card-summary">
            <h2 className="posting-card-summary__title">{title}</h2>
            <p className="posting-card-summary__metadata">{company}</p>
            <p className="posting-card-summary__metadata">{location}</p>
            <p className="posting-card-summary__metadata">{workMode}</p>
            <p className="posting-card-summary__metadata">
                {t('savedOn')} <time dateTime={card.created_at}>{formatDateTime(card.created_at, language)}</time>
            </p>
            <button
                className="button--danger posting-card-summary__action"
                type="button"
                onClick={() => onDelete(card.card_key)}
                disabled={isDeleting}
            >
                {isDeleting ? 'Deleting...' : 'Delete'}
            </button>
            <button
                className="button--primary posting-card-summary__action"
                type="button"
                onClick={() => onOpen(card)}
            >
                View details
            </button>
            {onShowOriginal && (
              <button
                className="button--primary posting-card-summary__action"
                type="button"
                onClick={() => onShowOriginal(card.card_key)}
                disabled={isDeleting}
              >
                Show original
              </button>
            )}
        </article>
    )
}
