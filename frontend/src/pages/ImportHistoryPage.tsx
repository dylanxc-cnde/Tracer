import { useEffect, useRef, useState } from 'react'
import { ImportHistory } from '../components/import-history/ImportHistory'
import { useImportHistoryCopy } from '../components/import-history/importHistoryCopy'
import {
  deletePostingImport,
  listPostingImports,
} from '../postings/api/postings'
import { usePostingImportSession } from '../postings/context/usePostingImportSession'
import type { PostingImportRequest } from '../postings/types/postingImport'

export function ImportHistoryPage({ onResume }: { onResume: () => void }) {
  const { retryPostingImport, syncPostingImportDeletion } = usePostingImportSession()
  const { copy, t } = useImportHistoryCopy()
  const [postingImports, setPostingImports] = useState<PostingImportRequest[] | null>(null)
  const read = useRef<ReturnType<typeof listPostingImports> | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const reloadButton = useRef<HTMLButtonElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [deletingImportKey, setDeletingImportKey] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [failedDeleteKey, setFailedDeleteKey] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    const request = read.current ??= listPostingImports()
    void request.then(imports => {
      if (active) setPostingImports(imports)
    }, () => {
      if (active) setLoadFailed(true)
    })
    return () => { active = false }
  }, [attempt])

  useEffect(() => {
    if (loadFailed && attempt > 0 && document.activeElement === heading.current) {
      reloadButton.current?.focus()
    }
  }, [attempt, loadFailed])

  function retryLoad() {
    heading.current?.focus()
    read.current = null
    setLoadFailed(false)
    setAttempt(value => value + 1)
  }

  async function handleDeleteImport(importKey: string) {
    if (!window.confirm(copy('confirmDelete'))) return

    setDeletingImportKey(importKey)
    setFailedDeleteKey(null)

    try {
      await deletePostingImport(importKey)
      setPostingImports((currentImports) =>
        currentImports?.filter(
          (postingImport) => postingImport.import_key !== importKey,
        ) ?? null,
      )
      syncPostingImportDeletion(importKey)
    } catch {
      setFailedDeleteKey(importKey)
    } finally {
      setDeletingImportKey(null)
    }
  }

  return (
    <>
      <h1 className="page-title" ref={heading} tabIndex={-1}>{t('history')}</h1>
      {loadFailed && <>
        <p role="alert">{copy('loadError')}</p>
        <button className="button--primary" type="button" onClick={retryLoad} ref={reloadButton}>
          {copy('reload')}
        </button>
      </>}
      {!postingImports && !loadFailed && <p role="status">{copy('loading')}</p>}

      {postingImports && (
        <ImportHistory
          postingImports={postingImports}
          deletingImportKey={deletingImportKey}
          failedDeleteKey={failedDeleteKey}
          onDelete={handleDeleteImport}
          onRetry={request => { if (retryPostingImport(request)) onResume() }}
        />
      )}
    </>
  )
}
