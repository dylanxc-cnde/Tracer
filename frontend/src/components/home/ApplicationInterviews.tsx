import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, SyntheticEvent } from 'react'
import {
  getApplicationInterviews, InterviewPreparationError, maxInterviewPreparationLength,
  normalizeInterviewPreparation, saveInterviewPreparation,
} from '../../home/api/interviews'
import type { ApplicationInterview, InterviewPreparation } from '../../home/api/interviews'
import './ApplicationInterviews.css'

type Draft = { text: string; revision: number }
type Feedback = { kind: 'error' | 'status'; message: string }
type Operation = { kind: 'save' } | { kind: 'read'; controller: AbortController }

function revision(preparation: InterviewPreparation | null) {
  return preparation?.revision ?? 0
}

function latest(local: InterviewPreparation | null, received: InterviewPreparation | null) {
  return revision(local) >= revision(received) ? local : received
}

const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' })

function InterviewSession({ interview }: { interview: ApplicationInterview }) {
  const { event, preparation } = interview
  const [receipt, setReceipt] = useState<InterviewPreparation | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState<Operation['kind'] | null>(null)
  const [needsRead, setNeedsRead] = useState(false)
  const [hasReadVersion, setHasReadVersion] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const saved = latest(receipt, preparation)
  const savedRevision = revision(saved)
  const currentSaved = useRef(saved)
  const pending = useRef<Operation | null>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const readTrigger = useRef<HTMLButtonElement | null>(null)
  const titleId = useId()
  const notesId = useId()
  const revisionId = useId()
  const hasNewerVersion = draft !== null && savedRevision > draft.revision
  const requireRead = needsRead || hasNewerVersion
  const canSave = draft !== null && !requireRead && !busy &&
    normalizeInterviewPreparation(draft.text) !== (saved?.text ?? '')

  useLayoutEffect(() => { currentSaved.current = saved }, [saved])
  useLayoutEffect(() => {
    if (busy || !readTrigger.current) return
    const previous = readTrigger.current
    readTrigger.current = null
    if (document.activeElement === previous || document.activeElement === document.body) {
      textarea.current?.focus({ preventScroll: true })
    }
  }, [busy])
  useEffect(() => () => {
    if (pending.current?.kind === 'read') pending.current.controller.abort()
    pending.current = null
  }, [])

  async function handleSave(formEvent: FormEvent<HTMLFormElement>) {
    formEvent.preventDefault()
    if (!draft || !canSave || pending.current) return
    if ([...draft.text].length > maxInterviewPreparationLength) {
      setFeedback({ kind: 'error', message: 'Enter at most 8,000 characters for preparation notes.' })
      return
    }

    const operation = { kind: 'save' } as const
    pending.current = operation
    setBusy('save')
    setFeedback(null)
    try {
      const confirmed = await saveInterviewPreparation(event.application_id, event.event_id, draft.text, draft.revision)
      if (pending.current !== operation) return
      if (confirmed.revision < revision(currentSaved.current)) {
        setNeedsRead(true)
        setFeedback({ kind: 'error', message: 'A newer preparation revision is available. Read it before saving again.' })
        return
      }
      setReceipt(confirmed)
      setDraft(null)
      setHasReadVersion(false)
      setFeedback({ kind: 'status', message: 'Preparation saved.' })
    } catch (caught) {
      if (pending.current !== operation) return
      const error = caught instanceof InterviewPreparationError ? caught :
        new InterviewPreparationError('Could not confirm this save. Read saved preparation before trying again.', true)
      setNeedsRead(error.needsRead)
      setHasReadVersion(false)
      setFeedback({ kind: 'error', message: error.message })
    } finally {
      if (pending.current === operation) {
        pending.current = null
        setBusy(null)
      }
    }
  }

  async function handleRead(trigger: HTMLButtonElement) {
    if (!draft || !requireRead || pending.current) return
    const operation = { kind: 'read', controller: new AbortController() } as const
    pending.current = operation
    setBusy('read')
    setFeedback(null)
    try {
      const result = await getApplicationInterviews(event.application_id, operation.controller.signal)
      if (pending.current !== operation) return
      const session = result.interviews.find(({ event: entry }) => entry.event_id === event.event_id)
      if (!session) {
        setFeedback({ kind: 'error', message: 'This interview is no longer available. Your draft is still here.' })
        return
      }
      const checked = session.preparation
      const checkedRevision = revision(checked)
      if (checkedRevision < revision(currentSaved.current)) {
        setFeedback({ kind: 'error', message: 'The read returned an older revision. Read saved preparation again.' })
        return
      }
      setReceipt(checked)
      setNeedsRead(false)
      const alreadySaved = (checked?.text ?? '') === normalizeInterviewPreparation(draft.text)
      setDraft(alreadySaved ? null : { text: draft.text, revision: checkedRevision })
      setHasReadVersion(!alreadySaved)
      setFeedback({ kind: 'status', message: alreadySaved ? 'Saved preparation matches the draft.' :
        'Saved preparation read. Review the saved version before saving your draft again.' })
      if (document.activeElement === trigger) readTrigger.current = trigger
    } catch {
      if (pending.current === operation) {
        setFeedback({ kind: 'error', message: 'Could not read saved preparation. Your draft is still here.' })
      }
    } finally {
      if (pending.current === operation) {
        pending.current = null
        setBusy(null)
      }
    }
  }

  return <details className="application-interviews__session">
    <summary>
      <strong id={titleId}>{event.title}</strong>
      <span className="application-interviews__session-facts">
        <time dateTime={event.starts_at}>{dateTime.format(new Date(event.starts_at))}</time>
        {event.ends_at && <> to <time dateTime={event.ends_at}>{dateTime.format(new Date(event.ends_at))}</time></>}
        {' · '}{event.cancelled ? 'Cancelled' : 'Scheduled'}
      </span>
    </summary>
    <form className="application-interviews__notes" aria-label="Interview preparation" aria-describedby={titleId} onSubmit={event => void handleSave(event)}>
      <p id={revisionId}>{savedRevision ? `Saved revision ${savedRevision}` : 'No preparation notes saved.'}</p>
      {hasReadVersion && <div className="application-interviews__saved-note">
        <strong>Saved preparation</strong>
        <p>{saved?.text || 'No preparation notes saved.'}</p>
      </div>}
      <label htmlFor={notesId}>Preparation notes</label>
      <textarea ref={textarea} id={notesId} rows={4} value={draft?.text ?? saved?.text ?? ''} disabled={busy !== null}
        aria-describedby={revisionId}
        onChange={event => {
          setDraft({ text: event.target.value, revision: draft?.revision ?? savedRevision })
          setFeedback(null)
        }} />
      <div className="application-interviews__actions">
        <button type="submit" className="button--primary" aria-disabled={!canSave}>Save preparation</button>
        {requireRead && <button type="button" aria-disabled={busy !== null} onClick={event => void handleRead(event.currentTarget)}>
          Read saved preparation
        </button>}
      </div>
      {busy && <p role="status">{busy === 'save' ? 'Saving preparation…' : 'Reading saved preparation…'}</p>}
      {feedback ? <p role={feedback.kind === 'error' ? 'alert' : 'status'}>{feedback.message}</p> :
        hasNewerVersion && !busy && <p role="status">Read the newer saved preparation before saving your draft.</p>}
    </form>
  </details>
}

type ApplicationInterviewsProps = {
  applicationId: string
  refreshToken: number
  notice?: string
  onSchedule?: (trigger: HTMLButtonElement) => void
}

export function ApplicationInterviews({ applicationId, refreshToken, notice, onSchedule }: ApplicationInterviewsProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [read, setRead] = useState<'loading' | 'failed' | 'ready'>('loading')
  const [data, setData] = useState<Awaited<ReturnType<typeof getApplicationInterviews>> | null>(null)
  const pending = useRef<AbortController>(null)
  const interviews = data?.application_id === applicationId ? data.interviews : null

  useEffect(() => {
    if (!isOpen) return
    const request = new AbortController()
    pending.current = request
    setRead('loading')

    async function load() {
      await Promise.resolve()
      if (request.signal.aborted) return
      try {
        const result = await getApplicationInterviews(applicationId, request.signal)
        if (request.signal.aborted) return
        setData(result)
        setRead('ready')
      } catch {
        if (!request.signal.aborted) setRead('failed')
      }
    }

    void load()
    return () => {
      request.abort()
      if (pending.current === request) pending.current = null
    }
  }, [applicationId, isOpen, loadAttempt, refreshToken])

  function handleToggle(event: SyntheticEvent<HTMLDetailsElement>) {
    if (event.currentTarget !== event.target) return
    const open = event.currentTarget.open
    if (!open) pending.current?.abort()
    setIsOpen(open)
  }

  return <details className="application-interviews" onToggle={handleToggle}>
    <summary>Interview sessions</summary>
    <div className="application-interviews__body">
      <div className="application-interviews__actions">
        <button type="button" aria-disabled={!onSchedule} onClick={event => onSchedule?.(event.currentTarget)}>Schedule interview</button>
        <button type="button" aria-disabled={read === 'loading'} onClick={() => {
          if (read !== 'loading') setLoadAttempt(attempt => attempt + 1)
        }}>{read === 'failed' ? 'Retry loading interviews' : 'Reload interviews'}</button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {read === 'loading' && <p role="status">Loading interview sessions…</p>}
      {read === 'failed' && <p role="alert">Could not load interview sessions.{interviews?.length ? ' Previously loaded sessions are still shown.' : ''}</p>}
      {read === 'ready' && interviews?.length === 0 && <p>No interview sessions recorded.</p>}
      {interviews && interviews.length > 0 && <ul aria-label="Recorded interview sessions">
        {interviews.map(interview => <li key={`${applicationId}:${interview.event.event_id}`}>
          <InterviewSession interview={interview} />
        </li>)}
      </ul>}
    </div>
  </details>
}
