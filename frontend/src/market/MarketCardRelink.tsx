import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useInformationHeight } from '../components/motion/useInformationHeight'
import { formatDate } from '../presentation'
import { confirmMarketCardLink, MarketRelinkError, reviewMarketCardLink } from './marketCardRelinkApi'
import type { MarketRelinkCandidate, MarketRelinkProblem, MarketRelinkReference } from './marketCardRelinkApi'
import { useMarketObservedCopy } from './marketObservedCopy'

type Review =
  | { status: 'loading' }
  | { status: 'failed'; problem: MarketRelinkProblem; original?: File }
  | { status: 'ready'; candidate: MarketRelinkCandidate | null; original?: File; unconfirmed?: boolean }

export function MarketCardRelink({ reference, available, onLinked, onOpenCard, onRefreshObservations }: {
  reference: MarketRelinkReference
  available: boolean
  onLinked: (confirmed: MarketRelinkCandidate, restoreFocus: boolean) => void
  onOpenCard: (key: string, trigger: HTMLButtonElement) => void
  onRefreshObservations: () => void
}) {
  const { copy, language } = useMarketObservedCopy()
  const [review, setReview] = useState<Review | null>(null)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const request = useRef<AbortController | null>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const section = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const label = useId()
  const panelId = `${label}-panel`
  const fileId = `${label}-file`
  const { frameRef, contentRef, animateHeight } = useInformationHeight(false)

  useLayoutEffect(() => () => request.current?.abort(), [])
  useLayoutEffect(() => {
    if (available) return
    request.current?.abort()
    request.current = null
    setOpen(false)
    setSaving(false)
  }, [available])
  useLayoutEffect(() => {
    if (open && document.activeElement === opener.current) heading.current?.focus()
  }, [open])
  useLayoutEffect(() => {
    if (open) animateHeight()
  }, [animateHeight, open, review])

  async function read(original?: File) {
    if (section.current?.contains(document.activeElement)) heading.current?.focus()
    request.current?.abort()
    const active = new AbortController()
    request.current = active
    setReview({ status: 'loading' })
    setOpen(true)
    try {
      const candidate = await reviewMarketCardLink(reference, active.signal, original)
      if (!active.signal.aborted) setReview({ status: 'ready', candidate, original })
    } catch (error) {
      if (!active.signal.aborted) {
        const problem = error instanceof MarketRelinkError ? error.problem : 'relinkReadFailed'
        setReview({ status: 'failed', problem, original })
      }
    } finally {
      if (request.current === active) request.current = null
    }
  }

  function close() {
    request.current?.abort()
    request.current = null
    opener.current?.focus()
    setOpen(false)
  }

  async function link() {
    if (request.current || review?.status !== 'ready' || !review.candidate) return
    const { candidate, original } = review
    const active = new AbortController()
    request.current = active
    setSaving(true)
    setReview({ status: 'ready', candidate, original })
    try {
      const confirmed = await confirmMarketCardLink(reference, candidate, active.signal, original)
      if (!active.signal.aborted) {
        setOpen(false)
        onLinked(confirmed, section.current?.contains(document.activeElement) ?? false)
      }
    } catch (error) {
      if (!active.signal.aborted) {
        const problem = error instanceof MarketRelinkError ? error.problem : 'relinkUnconfirmed'
        if (problem === 'relinkUnconfirmed') setReview({ status: 'ready', candidate, original, unconfirmed: true })
        else {
          if (section.current?.contains(document.activeElement)) heading.current?.focus()
          setReview({ status: 'failed', problem, original })
        }
      }
    } finally {
      if (request.current === active) request.current = null
      if (!active.signal.aborted) setSaving(false)
    }
  }

  const candidate = review?.status === 'ready' ? review.candidate : null
  const refreshNeeded = review?.status === 'failed' && (review.problem === 'relinkStale' || review.problem === 'relinkOccupied')
  const replaceFile = review?.status === 'failed' && (review.problem === 'relinkFileTooLarge' || review.problem === 'relinkInvalid')
  const canChooseFile = (review?.status === 'ready' && !candidate) || (review?.status === 'failed' && !refreshNeeded && review.original)
  return <div className="market-evidence__relink information-disclosure" inert={!available} aria-hidden={!available} onKeyDown={event => {
    if (event.key !== 'Escape' || event.defaultPrevented || !open || saving) return
    event.preventDefault()
    event.stopPropagation()
    close()
  }}>
    <div>
      <div className="market-evidence__relink-content">
        <button type="button" ref={opener} aria-expanded={open} aria-controls={panelId}
          aria-disabled={saving} onClick={() => {
            if (saving) return
            if (open) close()
            else void read()
          }}>{copy('reviewExistingCard')}</button>
        <div id={panelId} className="information-disclosure" inert={!open}>
          <div>
            <div ref={frameRef} className="information-height">
              <div ref={contentRef}>
                {review && <section ref={section} aria-labelledby={label} className="market-evidence__relink-panel information-reveal">
                  <h5 ref={heading} id={label} tabIndex={-1}>{copy('reviewExistingCard')}</h5>
                  {review.status === 'loading' && <p role="status">{copy('relinkLoading')}</p>}
                  {review.status === 'failed' && <>
                    <p role="alert" className="market-evidence__error">{copy(review.problem)}</p>
                    {refreshNeeded ? <button type="button" onClick={() => { close(); onRefreshObservations() }}>{copy('refreshObservations')}</button>
                      : !(replaceFile && review.original) && <button type="button" onClick={() => void read(review.original)}>{copy('relinkRetryRead')}</button>}
                  </>}
                  {review.status === 'ready' && !candidate && <p>{copy('relinkNoMatch')}</p>}
                  {canChooseFile && <div className="market-evidence__file-field">
                    <label htmlFor={fileId}>{copy('relinkFile')}</label>
                    <span className="market-evidence__file">
                      <input id={fileId} type="file" accept="application/json,.json"
                        aria-describedby={review.original ? `${fileId}-name` : undefined} onChange={event => {
                          const file = event.currentTarget.files?.[0]
                          if (file) void read(file)
                        }} />
                      <span aria-hidden="true">{copy('chooseFile')}</span>
                      <span id={`${fileId}-name`} aria-hidden={!review.original}>{review.original?.name ?? copy('noFileChosen')}</span>
                    </span>
                  </div>}
                  {review.status === 'ready' && candidate && <>
                    <p>{copy(candidate.equivalence === 'formatting_only' ? 'relinkFormatting' : 'relinkMatching')}</p>
                    <dl>
                      <div><dt>{copy('relinkOriginalCard')}</dt><dd>{candidate.card_title}</dd></div>
                      <div><dt>{copy('relinkPosting')}</dt><dd>{candidate.posting_id}</dd></div>
                      <div><dt>{copy('relinkOriginalObservation')}</dt><dd><time dateTime={candidate.original_observed_on}>{formatDate(candidate.original_observed_on, language)}</time>
                        <code>{candidate.original_file_sha256}</code></dd></div>
                      <div><dt>{copy('relinkCurrentObservation')}</dt><dd><time dateTime={candidate.observed_on}>{formatDate(candidate.observed_on, language)}</time>
                        <code>{candidate.file_sha256}</code></dd></div>
                    </dl>
                    {review.unconfirmed && <p role="alert" className="market-evidence__error">{copy('relinkUnconfirmed')}</p>}
                    <div className="market-evidence__actions">
                      <button type="button" data-card-key={candidate.card_key}
                        onClick={event => onOpenCard(candidate.card_key, event.currentTarget)}>{copy('relinkOpen')}</button>
                      <button type="button" aria-disabled={saving} onClick={() => void link()}>
                        {copy(saving ? 'relinkLinking' : review.unconfirmed ? 'relinkRetryLink' : 'relinkLink')}
                      </button>
                    </div>
                  </>}
                  <button type="button" disabled={saving} onClick={close}>{copy('relinkClose')}</button>
                </section>}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
}
