import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { useInformationHeight } from '../components/motion/useInformationHeight'
import { useJobPageCopy } from '../pages/jobPageCopy'
import { isObservationDay, webUrl } from './observations'
import type { Language } from '../firstVisitLanguage'
import { formatDate } from '../presentation'
import { nationalContextCopy } from './marketNationalContextCopy'
import './MarketNationalContext.css'

type Month = { period: string; value: number | null }
type Snapshot = {
  source_snapshot_date: string
  source_snapshot_time: string
  attribution: string
  statistical_origin: string
  extraction_note: string
  source_url: string
  licence_url: string
  methodology_url: string
  table_code: string
  rows: Month[]
}
type LoadState =
  | { status: 'idle' | 'failed' | 'ready' }
  | { status: 'loading'; retrying: boolean }

const asset = `${import.meta.env.BASE_URL}market-national-context.json`

// Keep the public edition available when Market remounts within the same workspace session.
let acceptedSnapshot: Snapshot | null = null

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isMonth(value: unknown): value is Month {
  return record(value) && typeof value.period === 'string' && /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value.period) &&
    (value.value === null || typeof value.value === 'number' && Number.isSafeInteger(value.value) && value.value >= 0)
}

function isSnapshot(value: unknown): value is Snapshot {
  if (!record(value) || value.schema_version !== 1 || value.kind !== 'manual_reference_extract_from_official_web_table' ||
    value.source_measure_label !== 'Gemeldete Arbeitsstellen' || value.scope_label !== 'Insgesamt' || value.unit !== 'Anzahl' ||
    value.licence !== 'dl-de/by-2-0' || !isObservationDay(value.source_snapshot_date) ||
    typeof value.source_snapshot_time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value.source_snapshot_time) ||
    !webUrl(value.source_url) || !webUrl(value.licence_url) || !webUrl(value.methodology_url) ||
    typeof value.attribution !== 'string' || !value.attribution.trim() ||
    typeof value.statistical_origin !== 'string' || !value.statistical_origin.trim() ||
    typeof value.extraction_note !== 'string' || !value.extraction_note.trim() ||
    typeof value.table_code !== 'string' || !value.table_code.trim() ||
    !Array.isArray(value.rows) || !value.rows.every(isMonth)) return false

  const rows: Month[] = value.rows
  return rows.some(row => row.value !== null) &&
    rows.every((row, index) => index === 0 || rows[index - 1].period < row.period)
}

function NationalStock({ snapshot, language }: { snapshot: Snapshot; language: Language }) {
  const copy = nationalContextCopy(language)
  const locale = language === 'en' ? 'en-GB' : language
  const monthFormat = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const timeFormat = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: 'UTC' })
  const countFormat = new Intl.NumberFormat(locale)
  const edition = `${snapshot.source_snapshot_date}T${snapshot.source_snapshot_time}`
  const largest = snapshot.rows.reduce((maximum, row) => Math.max(maximum, row.value ?? 0), 1)
  return <>
    <p>{copy('scope')}</p>
    <p>{copy('coverage')}</p>
    <p>{copy('edition')} <time dateTime={edition}>
      {formatDate(snapshot.source_snapshot_date, language)} {timeFormat.format(new Date(`${edition}Z`))}</time></p>
    <table className="market-national-context__table">
      <caption>{copy('caption')}</caption>
      <thead><tr><th scope="col">{copy('month')}</th><th scope="col">{copy('positions')}</th></tr></thead>
      <tbody>{snapshot.rows.map(({ period, value }) => <tr key={period}>
        <th scope="row"><time dateTime={period}>{monthFormat.format(new Date(`${period}-01T00:00:00Z`))}</time></th>
        <td>{value === null ? copy('unavailable') : <span className="market-national-context__count">
          <span className="market-national-context__bar" aria-hidden="true"
            style={{ '--market-national-bar': `${value / largest * 100}%` } as CSSProperties} />
          {countFormat.format(value)}
        </span>}</td>
      </tr>)}</tbody>
    </table>
    <p>{snapshot.attribution} · {copy('dataFrom')} {snapshot.statistical_origin}{copy('period')}</p>
    <p>{copy('adaptation')}</p>
    <div className="market-national-context__links">
      <a href={snapshot.source_url} target="_blank" rel="noreferrer">{copy('openTable')} {snapshot.table_code}</a>
      <a href={snapshot.licence_url} target="_blank" rel="noreferrer">Datenlizenz Deutschland – Namensnennung – Version 2.0</a>
      <a href={snapshot.methodology_url} target="_blank" rel="noreferrer">{copy('methodology')}</a>
    </div>
  </>
}

export function MarketNationalContext() {
  const { copy, language } = useJobPageCopy()
  const content = nationalContextCopy(language)
  const [load, setLoad] = useState<LoadState>({ status: 'idle' })
  const [snapshot, setSnapshot] = useState(() => acceptedSnapshot)
  const { frameRef, contentRef, animateHeight } = useInformationHeight()
  const pending = useRef<AbortController | null>(null)
  const summary = useRef<HTMLElement>(null)
  const retry = useRef<HTMLButtonElement>(null)

  useEffect(() => () => pending.current?.abort(), [])
  useLayoutEffect(animateHeight, [animateHeight, load])

  async function handleLoad(retrying: boolean) {
    if (pending.current) return
    const request = new AbortController()
    pending.current = request
    setLoad({ status: 'loading', retrying })
    try {
      const result = await fetch(asset, { signal: request.signal, cache: 'no-cache', mode: 'same-origin', redirect: 'error' })
      if (!result.ok) throw new Error('Could not read the national snapshot.')
      const snapshot: unknown = await result.json()
      if (!isSnapshot(snapshot)) throw new Error('Invalid national snapshot.')
      if (request.signal.aborted) return
      if (retry.current && retry.current === document.activeElement) summary.current?.focus({ preventScroll: true })
      acceptedSnapshot = snapshot
      setSnapshot(snapshot)
      setLoad({ status: 'ready' })
    } catch {
      if (!request.signal.aborted) setLoad({ status: 'failed' })
    } finally {
      pending.current = null
    }
  }

  const failed = load.status === 'failed'
  const loading = load.status === 'loading'
  return <details className="market-national-context information-details" onToggle={event => {
    if (event.currentTarget.open && load.status === 'idle') void handleLoad(false)
  }}>
    <summary ref={summary}>{copy('nationalContext')}</summary>
    <div className="information-height" ref={frameRef}><div ref={contentRef}>
      <div className="market-national-context__body information-reveal">
        {loading && <p role="status">{content(snapshot ? 'refreshing' : 'loading')}</p>}
        {failed && <p role="alert">{content('failed')}{snapshot && ` ${content('retained')}`}</p>}
        {(failed || loading && load.retrying) && <button type="button" ref={retry} className="market-page__action"
          aria-disabled={loading} onClick={() => void handleLoad(true)}>{content('retry')}</button>}
        {snapshot && <NationalStock snapshot={snapshot} language={language} />}
      </div>
    </div></div>
  </details>
}
