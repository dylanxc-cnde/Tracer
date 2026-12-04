import { useId } from 'react'
import { formatDateTime } from '../../presentation'
import type { PostingImportRequest } from '../../postings/types/postingImport'
import { useImportHistoryCopy } from './importHistoryCopy'

type PostingImportSummaryProps = {
    postingImport: PostingImportRequest
    isDeleting: boolean
    deleteFailed: boolean
    onDelete: (importKey: string) => void
    onRetry: (request: PostingImportRequest) => void
}

function getSourceSummary(postingImport: PostingImportRequest): string {
    if (postingImport.source.kind === 'url') {
        return postingImport.source.url
    }

    const text = postingImport.source.text
        .replace(/\s+/g, ' ')
        .trim()

    if (text.length <= 120) {
        return text
    }

    return `${text.slice(0, 120)}…`
}

export function PostingImportSummary(
    {postingImport, isDeleting, deleteFailed, onDelete, onRetry}: PostingImportSummaryProps
) {
    const { copy, language, t } = useImportHistoryCopy()
    const id = useId()
    const recordLabel = `${id}-source ${id}-time`
    return (
        <article className="posting-import-summary">
            <h2 className="posting-import-summary__title">
                {copy(postingImport.source.kind === 'url' ? 'url' : 'text')}
            </h2>
            <p className="posting-import-summary__metadata" id={`${id}-source`}>
                {getSourceSummary(postingImport)}
            </p>
            <p className="posting-import-summary__metadata">
                {copy('imported')}{' '}
                <time id={`${id}-time`} dateTime={postingImport.submitted_at}>
                    {formatDateTime(postingImport.submitted_at, language)}
                </time>
            </p>
            {postingImport.parse_failed && <>
                <p>{t('failed')}</p>
                <button id={`${id}-analyze`} type="button" aria-labelledby={`${id}-analyze ${recordLabel}`}
                    onClick={() => onRetry(postingImport)}>
                    {copy('analyzeAgain')}
                </button>
            </>}
            {deleteFailed && <p role="alert">{copy('deleteError')}</p>}
            <button
                className="button--danger posting-import-summary__delete-button"
                id={`${id}-delete`}
                aria-labelledby={`${id}-delete ${recordLabel}`}
                type="button"
                onClick={() => onDelete(postingImport.import_key)}
                disabled={isDeleting}
            >
                {copy(isDeleting ? 'removing' : 'remove')}
            </button>
        </article>
    )
}
