import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, SyntheticEvent } from 'react'
import {
  getApplicationInterviews, InterviewNoteError, maxInterviewNoteLength,
  normalizeInterviewNote, saveInterviewNote,
} from '../../home/api/interviews'
import type { ApplicationInterview, InterviewNote, InterviewNoteKind } from '../../home/api/interviews'
import { formatDateTime } from '../../presentation'
import { useHomeRecordsCopy } from './homeRecordsCopy'
import './ApplicationInterviews.css'

type Draft = { text: string; revision: number }
type Feedback = { kind: 'error' | 'status'; message: string }
type Operation = { kind: 'save' } | { kind: 'read'; controller: AbortController }

function revision(note: InterviewNote | null) {
  return note?.revision ?? 0
}

function latest(local: InterviewNote | null, received: InterviewNote | null) {
  return revision(local) >= revision(received) ? local : received
}

function InterviewNotes({ interview, kind, titleId, workspaceFile, visible = true, onClose, onReturnToApplication }: {
  interview: ApplicationInterview
  kind: InterviewNoteKind
  titleId: string
  workspaceFile?: string
  visible?: boolean
  onClose?: () => void
  onReturnToApplication?: () => void
}) {
  const { event } = interview
  const kindLabel = kind === 'reflection' ? 'Reflection' : 'Preparation'
  const emptyNote = `No ${kind} notes saved.`
  const [receipt, setReceipt] = useState<InterviewNote | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState<Operation['kind'] | null>(null)
  const [needsRead, setNeedsRead] = useState(false)
  const [hasReadVersion, setHasReadVersion] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const saved = latest(receipt, interview[kind] ?? null)
  const savedRevision = revision(saved)
  const currentSaved = useRef(saved)
  const pending = useRef<Operation | null>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const readTrigger = useRef<HTMLButtonElement | null>(null)
  const notesId = useId()
  const revisionId = useId()
  const hasNewerVersion = draft !== null && savedRevision > draft.revision
  const requireRead = needsRead || hasNewerVersion
  const canSave = draft !== null && !requireRead && !busy &&
    normalizeInterviewNote(draft.text) !== (saved?.text ?? '')

  useLayoutEffect(() => { currentSaved.current = saved }, [saved])
  useLayoutEffect(() => {
    if (kind === 'reflection' && visible) textarea.current?.focus()
  }, [kind, visible])
  useLayoutEffect(() => {
    if (busy || !readTrigger.current) return
    const previous = readTrigger.current
    readTrigger.current = null
    if (visible && (document.activeElement === previous || document.activeElement === document.body)) {
      textarea.current?.focus({ preventScroll: true })
    }
  }, [busy, visible])
  useEffect(() => () => {
    if (pending.current?.kind === 'read') pending.current.controller.abort()
    pending.current = null
  }, [])

  async function handleSave(formEvent: FormEvent<HTMLFormElement>) {
    formEvent.preventDefault()
    if (!draft || !canSave || pending.current) return
    if ([...draft.text].length > maxInterviewNoteLength) {
      setFeedback({ kind: 'error', message: `Enter at most 8,000 characters for ${kind} notes.` })
      textarea.current?.focus()
      return
    }

    const operation = { kind: 'save' } as const
    pending.current = operation
    setBusy('save')
    setFeedback(null)
    try {
      const confirmed = await saveInterviewNote(event.application_id, event.event_id, kind, draft.text, draft.revision, workspaceFile)
      if (pending.current !== operation) return
      if (confirmed.revision < revision(currentSaved.current)) {
        setNeedsRead(true)
        setFeedback({ kind: 'error', message: `A newer ${kind} revision is available. Read it before saving again.` })
        return
      }
      setReceipt(confirmed)
      setDraft(null)
      setHasReadVersion(false)
      setFeedback({ kind: 'status', message: `${kindLabel} saved.` })
    } catch (caught) {
      if (pending.current !== operation) return
      const error = caught instanceof InterviewNoteError ? caught :
        new InterviewNoteError(`Could not confirm this save. Read saved ${kind} before trying again.`, true)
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
      const result = await getApplicationInterviews(event.application_id, operation.controller.signal, workspaceFile)
      if (pending.current !== operation) return
      const session = result.interviews.find(({ event: entry }) => entry.event_id === event.event_id)
      if (!session) {
        setFeedback({ kind: 'error', message: 'This interview is no longer available. Your draft is still here.' })
        return
      }
      const checked = session[kind] ?? null
      const checkedRevision = revision(checked)
      if (checkedRevision < revision(currentSaved.current)) {
        setFeedback({ kind: 'error', message: `The read returned an older revision. Read saved ${kind} again.` })
        return
      }
      setReceipt(checked)
      setNeedsRead(false)
      const alreadySaved = (checked?.text ?? '') === normalizeInterviewNote(draft.text)
      setDraft(alreadySaved ? null : { text: draft.text, revision: checkedRevision })
      setHasReadVersion(!alreadySaved)
      setFeedback({ kind: 'status', message: alreadySaved ? `Saved ${kind} matches the draft.` :
        `Saved ${kind} read. Review the saved version before saving your draft again.` })
      if (document.activeElement === trigger) readTrigger.current = trigger
    } catch (error) {
      if (pending.current === operation) {
        const reason = error instanceof InterviewNoteError ? error.message : `Could not read saved ${kind}.`
        setFeedback({ kind: 'error', message: `${reason} Your draft is still here.` })
      }
    } finally {
      if (pending.current === operation) {
        pending.current = null
        setBusy(null)
      }
    }
  }

  return <form className="application-interviews__notes" aria-label={`Interview ${kind}`} aria-describedby={titleId}
    onSubmit={event => void handleSave(event)} onKeyDown={onClose ? event => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    } : undefined}>
      <p id={revisionId}>{savedRevision ? `Saved revision ${savedRevision}` : emptyNote}</p>
      {hasReadVersion && <div className="application-interviews__saved-note">
        <strong>Saved {kind}</strong>
        <p>{saved?.text || emptyNote}</p>
      </div>}
      <label htmlFor={notesId}>{kindLabel} notes</label>
      <textarea ref={textarea} id={notesId} rows={4} value={draft?.text ?? saved?.text ?? ''} disabled={busy !== null}
        aria-describedby={revisionId}
        onChange={event => {
          setDraft({ text: event.target.value, revision: draft?.revision ?? savedRevision })
          setFeedback(null)
        }} />
      <div className="application-interviews__actions">
        <button type="submit" className="button--primary" aria-disabled={!canSave}>Save {kind}</button>
        {requireRead && <button type="button" aria-disabled={busy !== null} onClick={event => void handleRead(event.currentTarget)}>
          Read saved {kind}
        </button>}
        {onClose && <button type="button" onClick={onClose}>Close reflection</button>}
        {onReturnToApplication && <button type="button" onClick={onReturnToApplication}>Return to application</button>}
      </div>
      {busy && <p role="status">{busy === 'save' ? `Saving ${kind}…` : `Reading saved ${kind}…`}</p>}
      {feedback ? <p role={feedback.kind === 'error' ? 'alert' : 'status'}>{feedback.message}</p> :
        hasNewerVersion && !busy && <p role="status">Read the newer saved {kind} before saving your draft.</p>}
  </form>
}

function InterviewSession({ interview, onReturnToApplication, workspaceFile }: {
  interview: ApplicationInterview
  onReturnToApplication: () => void
  workspaceFile?: string
}) {
  const { copy, language } = useHomeRecordsCopy()
  const { event } = interview
  const [reflectionOpen, setReflectionOpen] = useState(false)
  const reflectionTrigger = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const reflectionId = useId()

  function handleCloseReflection() {
    setReflectionOpen(false)
    reflectionTrigger.current?.focus()
  }

  function handleReturnToApplication() {
    setReflectionOpen(false)
    onReturnToApplication()
  }

  return <details className="application-interviews__session">
    <summary>
      <strong id={titleId}>{event.title}</strong>
      <span className="application-interviews__session-facts">
        <time dateTime={event.starts_at}>{formatDateTime(event.starts_at, language)}</time>
        {event.ends_at && <> {copy('interviewUntil')} <time dateTime={event.ends_at}>{formatDateTime(event.ends_at, language)}</time></>}
        {' · '}{copy(event.cancelled ? 'interviewCancelled' : 'interviewScheduled')}
      </span>
    </summary>
    <InterviewNotes interview={interview} kind="preparation" titleId={titleId} workspaceFile={workspaceFile} />
    <div className="application-interviews__reflection">
      <div className="application-interviews__actions">
        <button type="button" ref={reflectionTrigger} aria-controls={reflectionId} aria-expanded={reflectionOpen}
          onClick={() => reflectionOpen ? handleCloseReflection() : setReflectionOpen(true)}>Reflect on interview</button>
      </div>
      <div id={reflectionId} className="information-reveal" hidden={!reflectionOpen}>
        <InterviewNotes interview={interview} kind="reflection" titleId={titleId} visible={reflectionOpen} workspaceFile={workspaceFile}
          onClose={handleCloseReflection} onReturnToApplication={handleReturnToApplication} />
      </div>
    </div>
  </details>
}

type ApplicationInterviewsProps = {
  applicationId: string
  workspaceFile?: string
  refreshToken: number
  notice?: string
  onSchedule?: (trigger: HTMLButtonElement) => void
  onReturnToApplication: () => void
}

type SessionRead = { kind: 'loading' | 'ready' } | { kind: 'failed'; requiresOriginalFile: boolean }

export function ApplicationInterviews({ applicationId, refreshToken, notice, onSchedule, onReturnToApplication, workspaceFile }: ApplicationInterviewsProps) {
  const { copy } = useHomeRecordsCopy()
  const [isOpen, setIsOpen] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [read, setRead] = useState<SessionRead>({ kind: 'loading' })
  const [data, setData] = useState<Awaited<ReturnType<typeof getApplicationInterviews>> | null>(null)
  const pending = useRef<AbortController>(null)
  const interviews = data?.application_id === applicationId ? data.interviews : null

  useEffect(() => {
    if (!isOpen) return
    const request = new AbortController()
    pending.current = request
    setRead({ kind: 'loading' })

    async function load() {
      await Promise.resolve()
      if (request.signal.aborted) return
      try {
        const result = await getApplicationInterviews(applicationId, request.signal, workspaceFile)
        if (request.signal.aborted) return
        setData(result)
        setRead({ kind: 'ready' })
      } catch (error) {
        if (!request.signal.aborted) setRead({ kind: 'failed',
          requiresOriginalFile: error instanceof InterviewNoteError,
        })
      }
    }

    void load()
    return () => {
      request.abort()
      if (pending.current === request) pending.current = null
    }
  }, [applicationId, isOpen, loadAttempt, refreshToken, workspaceFile])

  function handleToggle(event: SyntheticEvent<HTMLDetailsElement>) {
    if (event.currentTarget !== event.target) return
    const open = event.currentTarget.open
    if (!open) pending.current?.abort()
    setIsOpen(open)
  }

  return <details className="application-interviews" onToggle={handleToggle}>
    <summary>{copy('interviewSessions')}</summary>
    <div className="application-interviews__body">
      <div className="application-interviews__actions">
        <button type="button" aria-disabled={!onSchedule} onClick={event => onSchedule?.(event.currentTarget)}>{copy('scheduleInterview')}</button>
        <button type="button" aria-disabled={read.kind === 'loading'} onClick={() => {
          if (read.kind !== 'loading') setLoadAttempt(attempt => attempt + 1)
        }}>{copy(read.kind === 'failed' ? 'retryInterviews' : 'reloadInterviews')}</button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {read.kind === 'loading' && <p role="status">{copy('loadingInterviews')}</p>}
      {read.kind === 'failed' && <p role="alert">
        {copy(read.requiresOriginalFile ? 'originalMaterials' : 'interviewsFailed')}
        {interviews?.length ? ` ${copy('previousInterviews')}` : ''}
      </p>}
      {read.kind === 'ready' && interviews?.length === 0 && <p>{copy('noInterviewSessions')}</p>}
      {interviews && interviews.length > 0 && <ul aria-label={copy('savedInterviewSessions')}>
        {interviews.map(interview => <li key={`${applicationId}:${interview.event.event_id}`}>
          <InterviewSession interview={interview} onReturnToApplication={onReturnToApplication} workspaceFile={workspaceFile} />
        </li>)}
      </ul>}
    </div>
  </details>
}
