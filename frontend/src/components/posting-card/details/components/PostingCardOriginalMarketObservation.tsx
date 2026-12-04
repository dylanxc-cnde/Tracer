import { useLayoutEffect, useRef, useState } from 'react'
import type { SyntheticEvent } from 'react'
import { getMarketCardHistory } from '../../../../market/observationCardHistory'
import type { MarketCardHistory } from '../../../../market/observationCardHistory'
import { formatDate } from '../../../../presentation'
import { useInformationHeight } from '../../../motion/useInformationHeight'
import { useCardDetailCopy } from '../cardDetailCopy'
import './PostingCardOriginalMarketObservation.css'

type HistoryRead = { status: 'idle' | 'loading' | 'retrying' | 'failed' }
  | { status: 'ready'; history: MarketCardHistory | null }

const observationCopy = {
  loading: ['Reading original Market observation…', '正在读取初次市场观察…', 'Ursprüngliche Arbeitsmarktbeobachtung wird geladen…', 'Chargement de l’observation initiale du marché…'],
  failed: ['Could not load the original Market observation. Try again.', '暂时无法读取初次市场观察，请重试。', 'Die ursprüngliche Arbeitsmarktbeobachtung konnte nicht geladen werden. Versuche es erneut.', 'Impossible de charger l’observation initiale du marché. Réessayez.'],
  retry: ['Retry original Market observation', '重新加载初次市场观察', 'Ursprüngliche Beobachtung erneut laden', 'Recharger l’observation initiale'],
  empty: ['No Market observation for this job yet.', '这份岗位暂无市场观察。', 'Für diese Stelle gibt es noch keine Arbeitsmarktbeobachtung.', 'Aucune observation du marché pour cette offre.'],
  unavailable: ['Original observation details are unavailable. Check the import source above.', '初次市场观察详情无法查看，请查看上方的导入来源。', 'Die Details der ursprünglichen Beobachtung fehlen. Sieh oben in der Importquelle nach.', 'Les détails de l’observation initiale sont indisponibles. Consultez la source de l’import ci-dessus.'],
  observationDate: ['Observation date', '观察日期', 'Beobachtungsdatum', 'Date d’observation'],
  publishedDate: ['Publication date', '发布日期', 'Veröffentlichungsdatum', 'Date de publication'],
  source: ['Source', '来源', 'Quelle', 'Source'],
  sourceRecord: ['Source record', '来源条目', 'Quelleneintrag', 'Notice de la source'],
  openSourceRecord: ['Open source record', '打开来源条目', 'Quelleneintrag öffnen', 'Ouvrir la notice de la source'],
  originalPosting: ['Original posting', '原始招聘公告', 'Ursprüngliche Stellenanzeige', 'Annonce d’origine'],
  openOriginalPosting: ['Open original posting', '打开原始招聘公告', 'Ursprüngliche Stellenanzeige öffnen', 'Ouvrir l’annonce d’origine'],
  postingId: ['Posting ID', '招聘编号', 'Anzeigen-ID', 'Référence de l’annonce'],
  observationReference: ['Observation reference', '观察编号', 'Beobachtungsreferenz', 'Référence de l’observation'],
} as const

export function PostingCardOriginalMarketObservation({ cardKey, workspaceFile }: { cardKey: string; workspaceFile?: string }) {
  const { copy, index, language } = useCardDetailCopy()
  const text = (key: keyof typeof observationCopy) => observationCopy[key][index]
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
        {(read.status === 'loading' || read.status === 'retrying') && <p role="status">{text('loading')}</p>}
        {read.status === 'failed' && <p role="alert">{text('failed')}</p>}
        {(read.status === 'failed' || read.status === 'retrying') && <button ref={retryButton} type="button"
          aria-disabled={read.status === 'retrying'} onClick={() => void readHistory(true)}>{text('retry')}</button>}
        {history === null && <p role="status">{text('empty')}</p>}
        {history && <>
          {evidence === null && <p role="status">{text('unavailable')}</p>}
          <dl className="information-reveal">
            {evidence && <>
              <div><dt>{text('observationDate')}</dt><dd><time dateTime={evidence.observed_on}>{formatDate(evidence.observed_on, language)}</time></dd></div>
              <div><dt>{text('publishedDate')}</dt><dd>{evidence.published_on
                ? <time dateTime={evidence.published_on}>{formatDate(evidence.published_on, language)}</time> : copy('unknown')}</dd></div>
              <div><dt>{text('source')}</dt><dd><a href={evidence.source_url} target="_blank" rel="noopener noreferrer">{evidence.source_name}</a></dd></div>
              {evidence.source_record_url && <div><dt>{text('sourceRecord')}</dt><dd><a href={evidence.source_record_url} target="_blank"
                rel="noopener noreferrer">{text('openSourceRecord')}</a></dd></div>}
              <div><dt>{text('originalPosting')}</dt><dd><a href={evidence.posting_url} target="_blank" rel="noopener noreferrer">{text('openOriginalPosting')}</a></dd></div>
            </>}
            <div><dt>{text('postingId')}</dt><dd>{history.posting_id}</dd></div>
            <div><dt>{text('observationReference')}</dt><dd><code>{history.file_sha256}</code></dd></div>
          </dl>
        </>}
      </div>}
    </div></div>
  </details>
}
