import './PostingCardSourceEvidence.css'
import type { PostingSource } from '../../../../postings/types/postingDetails'
import { getSafeHttpUrl } from '../PostingCardSanitizers'
import { useCardDetailCopy } from '../cardDetailCopy'

type PostingCardSourceEvidenceProps = {
  source: PostingSource
  areSourcesVisible: boolean
  isModified: boolean
  summaryLabel?: string
}

export function PostingCardSourceEvidence({
  source,
  areSourcesVisible,
  isModified,
  summaryLabel,
}: PostingCardSourceEvidenceProps) {
  const { copy } = useCardDetailCopy()
  if (!areSourcesVisible) {
    return null
  }

  const modificationNotice = isModified ? (
    <p className="posting-card-source-evidence__modification-notice">
      {copy('userModified')}
    </p>
  ) : null

  if (source.excerpts.length === 0 && source.source_urls.length === 0) {
    return (
      <>
        <p className="posting-card-source-evidence__unavailable">
          {copy('noSource')}
        </p>
        {modificationNotice}
      </>
    )
  }

  return (
    <details className="posting-card-source-evidence">
      <summary>{summaryLabel ?? copy('viewSource')}</summary>

      {source.excerpts.length > 0 && (
        <ul className="posting-card-source-evidence__list">
          {source.excerpts.map((excerpt, index) => (
            <li key={`${excerpt}-${index}`}>
              <blockquote>{excerpt}</blockquote>
            </li>
          ))}
        </ul>
      )}

      {source.source_urls.length > 0 && (
        <div className="posting-card-source-evidence__url">
          <strong>{copy('sourceUrls')}</strong>

          <ul>
            {source.source_urls.map((sourceUrl, index) => {
              const safeSourceUrl = getSafeHttpUrl(sourceUrl)

              return (
                <li key={`${sourceUrl}-${index}`}>
                  {safeSourceUrl === null ? (
                    <span>{sourceUrl}</span>
                  ) : (
                    <a
                      href={safeSourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {sourceUrl}
                    </a>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {modificationNotice}
    </details>
  )
}
