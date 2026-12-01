import { useLayoutEffect, useRef, useState } from 'react'
import type { SyntheticEvent } from 'react'
import { formatDay } from '../../../../market/observations'
import { getMarketCardHistory } from '../../../../market/observationCardHistory'
import type { MarketCardHistory } from '../../../../market/observationCardHistory'
import './PostingCardOriginalMarketObservation.css'

type HistoryRead = { status: 'idle' | 'loading' | 'retrying' | 'failed' }
  | { status: 'ready'; history: MarketCardHistory | null }

export function PostingCardOriginalMarketObservation({ cardKey }: { cardKey: string }) {
  const [read, setRead] = useState<HistoryRead>({ status: 'idle' })
  const disclosure = useRef<HTMLDetailsElement>(null)
  const summary = useRef<HTMLElement>(null)
  const retryButton = useRef<HTMLButtonElement>(null)
  const request = useRef<AbortController>(null)

  useLayoutEffect(() => () => request.current?.abort(), [])

  function retireRead() {
    request.current?.abort()
    request.current = null
  }

  function isOpen() {
    const details = disclosure.current
    const dialog = details?.closest('dialog')
    return details?.open && !details.closest('details:not([open])') && dialog?.open && !dialog.inert
  }

  async function readHistory(retrying: boolean) {
    if (request.current || !isOpen()) return
    const controller = new AbortController()
    request.current = controller
    setRead({ status: retrying ? 'retrying' : 'loading' })
    const isCurrent = () => request.current === controller && !controller.signal.aborted && isOpen()
    try {
      const history = await getMarketCardHistory(cardKey, controller.signal)
      if (!isCurrent()) return
      if (retryButton.current && document.activeElement === retryButton.current) {
        summary.current?.focus({ preventScroll: true })
      }
      setRead({ status: 'ready', history })
    } catch {
      if (isCurrent()) setRead({ status: 'failed' })
    } finally {
      if (request.current === controller) request.current = null
    }
  }

  function handleToggle(event: SyntheticEvent<HTMLDetailsElement>) {
    if (event.target !== event.currentTarget) return
    retireRead()
    if (event.currentTarget.open) void readHistory(false)
    else setRead({ status: 'idle' })
  }

  const history = read.status === 'ready' ? read.history : undefined
  const evidence = history?.evidence
  return <details className="posting-card-market-history" ref={disclosure} onToggle={handleToggle}>
    <summary ref={summary} onClick={() => { if (disclosure.current?.open) retireRead() }}>Original Market observation</summary>
    {read.status !== 'idle' && <div className="posting-card-market-history__content">
      {(read.status === 'loading' || read.status === 'retrying') && <p role="status">Reading original Market observation…</p>}
      {read.status === 'failed' && <p role="alert">Could not verify the original Market observation. Try again.</p>}
      {(read.status === 'failed' || read.status === 'retrying') && <button ref={retryButton} type="button"
        aria-disabled={read.status === 'retrying'} onClick={() => void readHistory(true)}>Retry original Market observation</button>}
      {history === null && <p role="status">This Card has no recorded Market observation.</p>}
      {history && <>
        {evidence === null && <p role="status">The original link is recorded. Its historical observation details are unavailable.</p>}
        <dl>
          {evidence && <>
            <dt>Observation date</dt><dd><time dateTime={evidence.observed_on}>{formatDay(evidence.observed_on)}</time></dd>
            <dt>Recorded publication date</dt><dd>{evidence.published_on
              ? <time dateTime={evidence.published_on}>{formatDay(evidence.published_on)}</time> : 'Unknown'}</dd>
            <dt>Recorded source</dt><dd><a href={evidence.source_url} target="_blank" rel="noopener noreferrer">{evidence.source_name}</a></dd>
            {evidence.source_record_url && <><dt>Source record</dt><dd><a href={evidence.source_record_url} target="_blank"
              rel="noopener noreferrer">Open recorded source record</a></dd></>}
            <dt>Original posting</dt><dd><a href={evidence.posting_url} target="_blank" rel="noopener noreferrer">Open original posting</a></dd>
          </>}
          <dt>Posting ID</dt><dd>{history.posting_id}</dd>
          <dt>Observation file SHA-256</dt><dd><code>{history.file_sha256}</code></dd>
        </dl>
      </>}
    </div>}
  </details>
}
