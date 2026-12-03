import { useLayoutEffect, useRef, useState } from 'react'
import type { SyntheticEvent } from 'react'
import { formatDay } from '../../../../market/observations'
import { getMarketCardHistory } from '../../../../market/observationCardHistory'
import type { MarketCardHistory } from '../../../../market/observationCardHistory'
import { useInformationHeight } from '../../../motion/useInformationHeight'
import { useCardDetailCopy } from '../cardDetailCopy'
import './PostingCardOriginalMarketObservation.css'

type HistoryRead = { status: 'idle' | 'loading' | 'retrying' | 'failed' }
  | { status: 'ready'; history: MarketCardHistory | null }

export function PostingCardOriginalMarketObservation({ cardKey, workspaceFile }: { cardKey: string; workspaceFile?: string }) {
  const { copy } = useCardDetailCopy()
  const [read, setRead] = useState<HistoryRead>({ status: 'idle' })
  const [presentationOpen, setPresentationOpen] = useState(false)
  const disclosure = useRef<HTMLDetailsElement>(null)
  const summary = useRef<HTMLElement>(null)
  const retryButton = useRef<HTMLButtonElement>(null)
  const request = useRef<AbortController>(null)
  const { frameRef, contentRef, animateHeight } = useInformationHeight(false)

  useLayoutEffect(() => () => request.current?.abort(), [])
  useLayoutEffect(() => {
    if (presentationOpen && disclosure.current?.open) animateHeight()
  }, [animateHeight, presentationOpen, read])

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
      const history = await getMarketCardHistory(cardKey, controller.signal, workspaceFile)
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
    const open = event.currentTarget.open
    setPresentationOpen(open)
    if (open) void readHistory(false)
  }

  function handleSummaryClick() {
    if (disclosure.current?.open) {
      retireRead()
      setPresentationOpen(false)
    } else {
      setRead({ status: 'loading' })
    }
  }

  const history = read.status === 'ready' ? read.history : undefined
  const evidence = history?.evidence
  return <details className="posting-card-market-history" ref={disclosure} onToggle={handleToggle}>
    <summary ref={summary} onClick={handleSummaryClick}>{copy('originalMarketObservation')}</summary>
    <div className="information-height" ref={frameRef} inert={!presentationOpen}><div ref={contentRef}>
      {read.status !== 'idle' && <div className="posting-card-market-history__content">
        {(read.status === 'loading' || read.status === 'retrying') && <p role="status">Reading original Market observation…</p>}
        {read.status === 'failed' && <p role="alert">Could not verify the original Market observation. Try again.</p>}
        {(read.status === 'failed' || read.status === 'retrying') && <button ref={retryButton} type="button"
          aria-disabled={read.status === 'retrying'} onClick={() => void readHistory(true)}>Retry original Market observation</button>}
        {history === null && <p role="status">This Card has no recorded Market observation.</p>}
        {history && <>
          {evidence === null && <p role="status">The original link is recorded. Its historical observation details are unavailable.</p>}
          <dl className="information-reveal">
            {evidence && <>
              <div><dt>Observation date</dt><dd><time dateTime={evidence.observed_on}>{formatDay(evidence.observed_on)}</time></dd></div>
              <div><dt>Recorded publication date</dt><dd>{evidence.published_on
                ? <time dateTime={evidence.published_on}>{formatDay(evidence.published_on)}</time> : 'Unknown'}</dd></div>
              <div><dt>Recorded source</dt><dd><a href={evidence.source_url} target="_blank" rel="noopener noreferrer">{evidence.source_name}</a></dd></div>
              {evidence.source_record_url && <div><dt>Source record</dt><dd><a href={evidence.source_record_url} target="_blank"
                rel="noopener noreferrer">Open recorded source record</a></dd></div>}
              <div><dt>Original posting</dt><dd><a href={evidence.posting_url} target="_blank" rel="noopener noreferrer">Open original posting</a></dd></div>
            </>}
            <div><dt>Posting ID</dt><dd>{history.posting_id}</dd></div>
            <div><dt>Observation file SHA-256</dt><dd><code>{history.file_sha256}</code></dd></div>
          </dl>
        </>}
      </div>}
    </div></div>
  </details>
}
