import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useInformationHeight } from '../components/motion/useInformationHeight'
import { confirmMarketCardLink, MarketRelinkUnconfirmed, reviewMarketCardLink } from './marketCardRelinkApi'
import type { MarketRelinkCandidate, MarketRelinkReference } from './marketCardRelinkApi'
import { formatDay } from './observations'

type Review =
  | { status: 'loading' }
  | { status: 'failed'; message: string; original?: File }
  | { status: 'ready'; candidate: MarketRelinkCandidate | null; original?: File; message?: string; unconfirmed?: boolean }

export function MarketCardRelink({ reference, available, onLinked, onOpenCard }: {
  reference: MarketRelinkReference
  available: boolean
  onLinked: (confirmed: MarketRelinkCandidate, restoreFocus: boolean) => void
  onOpenCard: (key: string, trigger: HTMLButtonElement) => void
}) {
  const [review, setReview] = useState<Review | null>(null)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const request = useRef<AbortController | null>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const section = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const label = useId()
  const panelId = `${label}-panel`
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
      if (!active.signal.aborted) setReview({ status: 'failed',
        message: error instanceof Error ? error.message : 'Could not read the existing Card. Try again.', original })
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
      if (!active.signal.aborted) setReview({ status: 'ready', candidate, original,
        message: error instanceof Error ? error.message : 'Could not confirm the link.', unconfirmed: error instanceof MarketRelinkUnconfirmed })
    } finally {
      if (request.current === active) request.current = null
      if (!active.signal.aborted) setSaving(false)
    }
  }

  const candidate = review?.status === 'ready' ? review.candidate : null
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
          }}>Review existing Card</button>
        <div id={panelId} className="information-disclosure" inert={!open}>
          <div>
            <div ref={frameRef} className="information-height">
              <div ref={contentRef}>
                {review && <section ref={section} aria-labelledby={label} className="market-evidence__relink-panel information-reveal">
                  <h5 ref={heading} id={label} tabIndex={-1}>Review existing Card</h5>
                  {review.status === 'loading' && <p role="status">Checking for the original Card…</p>}
                  {review.status === 'failed' && <>
                    <p role="alert" className="market-evidence__error">{review.message}</p>
                    <button type="button" onClick={() => void read(review.original)}>Try again</button>
                  </>}
                  {review.status === 'ready' && !candidate && <p>No matching original Card was found. You can check the original observation file if you have it.</p>}
                  {((review.status === 'ready' && !candidate) || (review.status === 'failed' && review.original)) &&
                    <label>Original observation file<input type="file" accept="application/json,.json" onChange={event => {
                      const file = event.target.files?.[0]
                      if (file) void read(file)
                    }} /></label>
                  }
                  {review.status === 'ready' && candidate && <>
                    <p>{candidate.equivalence === 'formatting_only' ? 'Only JSON formatting changed.' : 'The accepted observation facts match.'}</p>
                    <dl>
                      <div><dt>Original Card</dt><dd>{candidate.card_title}</dd></div>
                      <div><dt>Posting ID</dt><dd>{candidate.posting_id}</dd></div>
                      <div><dt>Original observation</dt><dd><time dateTime={candidate.original_observed_on}>{formatDay(candidate.original_observed_on)}</time>
                        <code>{candidate.original_file_sha256}</code></dd></div>
                      <div><dt>Current observation</dt><dd><time dateTime={candidate.observed_on}>{formatDay(candidate.observed_on)}</time>
                        <code>{candidate.file_sha256}</code></dd></div>
                    </dl>
                    {review.message && <p role="alert" className="market-evidence__error">{review.message}</p>}
                    <div className="market-evidence__actions">
                      <button type="button" data-card-key={candidate.card_key}
                        onClick={event => onOpenCard(candidate.card_key, event.currentTarget)}>Open original Card</button>
                      <button type="button" aria-disabled={saving} onClick={() => void link()}>
                        {saving ? 'Linking…' : review.unconfirmed ? 'Retry link' : 'Link existing Card'}
                      </button>
                    </div>
                  </>}
                  <button type="button" disabled={saving} onClick={close}>Close review</button>
                </section>}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
}
