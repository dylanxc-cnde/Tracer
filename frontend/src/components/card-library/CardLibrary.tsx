import { IconBuilding, IconChevronRight, IconHistory, IconTrash } from '@tabler/icons-react'
import { useJobPageCopy } from '../../pages/jobPageCopy'
import { jobIdentityDistinctions, savedJobIdentity } from '../../postings/savedJobIdentity'
import type { PostingCard } from '../../postings/types/postingCard'
import { formatAddressPreview, visiblePostingText } from '../posting-card/details/PostingCardFormatters'

type CardLibraryProps = {
  cards: PostingCard[]
  deletingCardKeys: ReadonlySet<string>
  openingCardKey: string | null
  onDelete: (card: PostingCard, label: string) => void
  onOpen: (cardKey: string, opener: HTMLButtonElement) => void
  onShowOriginal: (card: PostingCard) => void
}

export function CardLibrary({
  cards,
  deletingCardKeys,
  openingCardKey,
  onDelete,
  onOpen,
  onShowOriginal,
}: CardLibraryProps) {
  const { copy } = useJobPageCopy()
  const rows = cards.map(card => {
    const identity = savedJobIdentity(card)
    const title = visiblePostingText(card.posting_alias) ?? visiblePostingText(card.posting.identity.position_title?.value) ?? copy('unknownPosition')
    return {
      card, ...identity, title,
      company: card.posting.identity.company_name?.value ?? copy('unknownCompany'),
      titleKey: title.normalize('NFC').trim().replace(/\s+/g, ' '),
      address: identity.address?.trim().replace(/\s+/g, ' ') ?? null,
    }
  })
  const titleCounts = new Map<string, number>()
  const shortIdCounts = new Map<string, number>()
  for (const { cardKey, titleKey } of rows) {
    titleCounts.set(titleKey, (titleCounts.get(titleKey) ?? 0) + 1)
    const suffix = cardKey.slice(-8)
    shortIdCounts.set(suffix, (shortIdCounts.get(suffix) ?? 0) + 1)
  }
  const cardIds = new Map<string, string>()
  const distinctions = jobIdentityDistinctions(rows, cardKey => {
    const suffix = cardKey.slice(-8)
    const label = `${copy('cardId')}: ${shortIdCounts.get(suffix) === 1 ? suffix : cardKey}`
    cardIds.set(cardKey, label)
    return label
  })
  return (
    <ul className="card-library__rows">
      {rows.map(({ card, cardKey, title, company, titleKey }) => {
        const posting = card.posting
        const distinction = distinctions.get(cardKey)
        const detailsLabel = [`${title} ${copy('atCompany')} ${company}`, distinction].filter(Boolean).join(' · ')
        const secondaryLabel = titleCounts.get(titleKey) === 1 ? title : detailsLabel
        const cardId = cardIds.get(cardKey)
        const location = formatAddressPreview(posting.work_conditions.primary_address?.value ?? null) ?? copy('unknownLocation')
        const workModes = posting.work_conditions.work_modes?.value ?? []
        const workMode = workModes.length > 0
          ? workModes.map(copy).join(' · ')
          : copy('unknownMode')
        const isDeleting = deletingCardKeys.has(card.card_key)
        const isOpening = openingCardKey === card.card_key

        return (
          <li key={card.card_key} className="card-library__row">
            {/* Keep row opening separate from original/delete, without nested buttons. */}
            <button
              className="card-library__open"
              type="button"
              onClick={(event) => {
                if (!isOpening) onOpen(card.card_key, event.currentTarget)
              }}
              disabled={isDeleting}
              aria-disabled={isOpening}
              data-card-key={cardKey}
              aria-label={`${copy('viewDetails')}: ${detailsLabel}`}
              aria-haspopup="dialog"
            >
              <span className="card-library__company-mark" aria-hidden="true">
                <IconBuilding focusable="false" />
              </span>
              <span className="card-library__copy">
                <span className="card-library__identity">
                  <span className="card-library__title" title={title}>{title}</span>
                  <span className="card-library__company" title={company}>{company}</span>
                </span>
                <span className="card-library__location-details">
                  <span className="card-library__location" title={location}>{location}</span>
                  <span className="card-library__work-mode">{workMode}{cardId && ` · ${cardId}`}</span>
                </span>
              </span>
              <IconChevronRight className="card-library__chevron" aria-hidden="true" focusable="false" />
            </button>
            <div className="card-library__actions">
              <button
                className="card-library__action"
                type="button"
                onClick={() => onShowOriginal(card)}
                disabled={isDeleting}
                aria-label={`${copy('firstVersion')}: ${secondaryLabel}`}
                title={copy('firstVersion')}
                aria-haspopup="dialog"
              >
                <IconHistory aria-hidden="true" focusable="false" />
              </button>
              <button
                className="card-library__action card-library__action--delete"
                type="button"
                onClick={() => onDelete(card, secondaryLabel)}
                disabled={isDeleting}
                aria-label={`${copy(isDeleting ? 'deleting' : 'deleteJob')}: ${secondaryLabel}`}
                title={isDeleting ? `${copy('deleting')}…` : copy('deleteCard')}
              >
                <IconTrash aria-hidden="true" focusable="false" />
              </button>
            </div>
          </li>
        )
      })}
    </ul>
  )
}
