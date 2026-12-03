import { useEffect, useRef, useState } from 'react'
import type { SyntheticEvent } from 'react'
import { getPostingCardSourceReceipt } from '../../../../postings/api/postings'
import type { PostingSourceObservation } from '../../../../postings/types/postingCard'
import type { PostingImportReceipt } from '../../../../postings/types/postingImport'
import { formatDateTime } from '../../../../presentation'
import { getSafeHttpUrl } from '../PostingCardSanitizers'
import { useCardDetailCopy } from '../cardDetailCopy'
import { PostingCardOriginalMarketObservation } from './PostingCardOriginalMarketObservation'
import { PostingCardSourceChecks } from './PostingCardSourceChecks'
import './PostingCardImportSource.css'

type ReceiptRead = { status: 'loading' | 'retrying' | 'failed' }
  | { status: 'ready'; receipt: PostingImportReceipt | null }

export function PostingCardImportSource({ cardKey, importKey, workspaceFile, isReadOnly, onSourceCheckObserved }: {
  cardKey: string
  importKey: string
  workspaceFile?: string
  isReadOnly: boolean
  onSourceCheckObserved?: (observation: PostingSourceObservation) => void
}) {
  const { language, copy } = useCardDetailCopy()
  const [sourceDisclosure, setSourceDisclosure] = useState({ open: false, session: 0 })
  const isOpen = sourceDisclosure.open
  const disclosure = useRef<HTMLDetailsElement>(null)
  const summary = useRef<HTMLElement>(null)
  const [read, setRead] = useState<ReceiptRead>({ status: 'loading' })
  const retryButton = useRef<HTMLButtonElement>(null)
  const isReading = read.status === 'loading' || read.status === 'retrying'

  useEffect(() => {
    if (!isOpen || (read.status !== 'loading' && read.status !== 'retrying')) return

    const controller = new AbortController()
    // Start after React's development effect replay has cleaned up.
    queueMicrotask(() => {
      if (controller.signal.aborted) return
      getPostingCardSourceReceipt(cardKey, controller.signal, workspaceFile ? { workspaceFile, importKey } : undefined).then(
        (receipt) => {
          if (controller.signal.aborted) return
          if (retryButton.current && retryButton.current === document.activeElement) {
            summary.current?.focus({ preventScroll: true })
          }
          setRead({ status: 'ready', receipt })
        },
        () => {
          if (!controller.signal.aborted) setRead({ status: 'failed' })
        },
      )
    })
    return () => controller.abort()
  }, [cardKey, importKey, workspaceFile, isOpen, read])

  function handleToggle(event: SyntheticEvent<HTMLDetailsElement>) {
    if (event.target !== event.currentTarget) return
    const open = event.currentTarget.open
    setSourceDisclosure(current => ({ open, session: current.session + 1 }))
    // The browser can combine a quick close and reopen into a single event.
    setRead({ status: 'loading' })
  }

  const receipt = read.status === 'ready' ? read.receipt : null
  const safeSourceUrl = getSafeHttpUrl(receipt?.source_url ?? null)

  return (
    <details className="posting-card-import-source" ref={disclosure} onToggle={handleToggle}>
      <summary ref={summary}>{copy('importSource')}</summary>
      {isOpen && <div className="posting-card-import-source__receipt">
        <div role="status">
          {isReading && <p>{copy('loadingSource')}</p>}
          {read.status === 'failed' && <p>{copy('sourceFailed')}</p>}
          {read.status === 'ready' && receipt === null && <p>{copy('noSource')}</p>}
          {receipt && <dl>
            <dt>{copy('input')}</dt>
            <dd>{copy(receipt.kind === 'url' ? 'submittedLink' : 'pastedText')}</dd>
            <dt>{copy('submitted')}</dt>
            <dd><time dateTime={receipt.submitted_at}>{formatDateTime(receipt.submitted_at, language)}</time></dd>
            {safeSourceUrl !== null && <>
              <dt>{copy('sourceLink')}</dt>
              <dd><a href={safeSourceUrl} target="_blank" rel="noopener noreferrer">{receipt.source_url}</a></dd>
            </>}
          </dl>}
        </div>
        {(read.status === 'failed' || read.status === 'retrying') && <button
          ref={retryButton}
          type="button"
          aria-disabled={isReading}
          onClick={() => { if (!isReading) setRead({ status: 'retrying' }) }}
        >{copy('retry')}</button>}
      </div>}
      {isOpen && <PostingCardOriginalMarketObservation
        key={sourceDisclosure.session} cardKey={cardKey} workspaceFile={workspaceFile}
      />}
      <PostingCardSourceChecks
        cardKey={cardKey}
        workspaceFile={workspaceFile}
        isSourceOpen={isOpen}
        canRecord={!isReadOnly && safeSourceUrl !== null}
        onSourceUnavailable={() => setRead({ status: 'ready', receipt: null })}
        onSourceCheckObserved={onSourceCheckObserved && ((observation) => {
          if (disclosure.current?.open) onSourceCheckObserved(observation)
        })}
      />
    </details>
  )
}
