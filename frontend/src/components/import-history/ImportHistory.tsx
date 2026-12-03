import type { PostingImportRequest } from '../../postings/types/postingImport'
import { useImportHistoryCopy } from './importHistoryCopy'
import { PostingImportSummary } from './PostingImportSummary'

type ImportHistoryProps = {
    postingImports: PostingImportRequest[]
    deletingImportKey: string | null
    failedDeleteKey: string | null
    onDelete: (importKey: string) => void
    onRetry: (request: PostingImportRequest) => void
}

export function ImportHistory(
    {postingImports, deletingImportKey, failedDeleteKey, onDelete, onRetry}: ImportHistoryProps
) {
    const { copy } = useImportHistoryCopy()
    return (
        <section className="import-history">
            {postingImports.length === 0 && (
                <p className="import-history__empty">
                    {copy('empty')}
                </p>
            )}
            {postingImports.map((postingImport) => (
                <PostingImportSummary
                    key={postingImport.import_key}
                    postingImport={postingImport}
                    isDeleting={
                        deletingImportKey === postingImport.import_key
                    }
                    deleteFailed={failedDeleteKey === postingImport.import_key}
                    onDelete={onDelete}
                    onRetry={onRetry}
                />
            ))}
        </section>
    )
}
