import { useLayoutEffect, useRef, useState } from 'react'
import { createEvent, getScopedEventCreationReceipt, getScopedScheduleEventReceipt, HomeApiError, localDateTime } from '../../home/api/home'
import { getApplicationInterviews } from '../../home/api/interviews'
import type { AdjustEventRequest, CreateEventRequest, ScheduleEvent } from '../../home/types/home'
import type { PostingCard } from '../../postings/types/postingCard'
import { isCurrentPostingCardMissing } from '../../postings/currentPostingCards'
import { HomeEventJobField } from './HomeEventJobField'
import { WriteFeedback } from './HomeRecordWriteFeedback'
import { useEventAdjustment } from './useEventAdjustment'
import { creationId, useRecordWrite } from './useRecordWrite'
import type { HomeRecordsRefresh } from './useRecordWrite'

type InterviewOrigin = { applicationId: string; cardKey: string; title: string; trigger: HTMLButtonElement }
export type EventEditor =
  | { kind: 'create'; initialJob: PostingCard | null; focusTitle?: boolean; interview?: InterviewOrigin }
  | { kind: 'adjust'; event: ScheduleEvent; fromToday?: boolean }

const eventTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
const eventKinds = { interview: 'Interview', deadline: 'Deadline', other: 'Other' } satisfies Record<ScheduleEvent['kind'], string>

function eventTimestamp(value: string) {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

export function EventForm({ editor, refresh, close, unavailableJobKey, workspaceFile }: {
  editor: EventEditor; refresh: HomeRecordsRefresh; close: (saved?: boolean, laterChange?: ScheduleEvent) => void; unavailableJobKey?: string
  workspaceFile?: string
}) {
  const event = editor.kind === 'adjust' ? editor.event : null
  const initialJob = editor.kind === 'create' ? editor.initialJob : null
  const interview = editor.kind === 'create' ? editor.interview : undefined
  const applicationId = event?.application_id ?? interview?.applicationId
  const focusTitle = editor.kind === 'create' && editor.focusTitle === true
  const [title, setTitle] = useState(event?.title ?? (interview ? 'Interview' : initialJob ? 'Follow up' : ''))
  const [kind, setKind] = useState<ScheduleEvent['kind']>(event?.kind ?? (initialJob ? 'other' : 'interview'))
  const [start, setStart] = useState(event ? localDateTime(event.starts_at) : '')
  const [end, setEnd] = useState(event?.ends_at ? localDateTime(event.ends_at) : '')
  const [cancelled, setCancelled] = useState(event?.cancelled ?? false)
  const [cardKey, setCardKey] = useState(event?.card_key ?? interview?.cardKey ?? initialJob?.card_key ?? null)
  const [validation, setValidation] = useState<string | null>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const focusAfterRebase = useRef(false)
  const id = useRef<{ key: string; id: string } | null>(null)
  const write = useRecordWrite<ScheduleEvent>(refresh)
  const adjustment = useEventAdjustment(event, refresh, close, workspaceFile)
  const { base, recovery } = adjustment
  const draftStart = eventTimestamp(start)
  const draftEnd = end ? eventTimestamp(end) : null
  const changes: AdjustEventRequest = base ? {
    ...(title.trim() !== base.title ? { title: title.trim() } : {}),
    ...(kind !== base.kind ? { kind } : {}),
    ...(draftStart && start !== localDateTime(base.starts_at) ? { starts_at: draftStart } : {}),
    ...(end !== (base.ends_at ? localDateTime(base.ends_at) : '') ? { ends_at: draftEnd } : {}),
    ...(cancelled !== base.cancelled ? { cancelled } : {}),
    ...(cardKey !== base.card_key ? { card_key: cardKey } : {}),
  } : {}
  // Existing links may remain on adjusted records. Keep recovery requests intact.
  const mustChangeLink = cardKey !== null && cardKey !== base?.card_key && !recovery && !write.uncertain &&
    (cardKey === unavailableJobKey || (!workspaceFile && isCurrentPostingCardMissing(cardKey)))
  useLayoutEffect(() => {
    if (interview || (initialJob && (focusTitle || document.activeElement === document.body))) titleInput.current?.focus()
  }, [initialJob, interview, focusTitle])
  useLayoutEffect(() => {
    if (recovery || !focusAfterRebase.current) return
    focusAfterRebase.current = false
    titleInput.current?.focus({ preventScroll: true })
  }, [recovery])

  function handleUseSavedEvent() {
    const rebased = adjustment.useSavedBase()
    if (!rebased) return
    const { current, changes: retained } = rebased
    if (!Object.hasOwn(retained, 'title')) setTitle(current.title)
    if (!Object.hasOwn(retained, 'kind')) setKind(current.kind)
    if (!Object.hasOwn(retained, 'starts_at')) setStart(localDateTime(current.starts_at))
    if (!Object.hasOwn(retained, 'ends_at')) setEnd(current.ends_at ? localDateTime(current.ends_at) : '')
    if (!Object.hasOwn(retained, 'cancelled')) setCancelled(current.cancelled)
    if (!Object.hasOwn(retained, 'card_key')) setCardKey(current.card_key)
    focusAfterRebase.current = true
    setValidation(null)
  }

  function submit() {
    if (mustChangeLink) return
    if (!recovery && (!draftStart || (end !== '' && !draftEnd))) {
      setValidation('Enter a valid start and end time.')
      return
    }
    if (base) {
      const nextStart = changes.starts_at ?? base.starts_at
      const nextEnd = changes.ends_at === undefined ? base.ends_at : changes.ends_at
      if (!recovery && nextEnd && Date.parse(nextEnd) < Date.parse(nextStart)) {
        setValidation('End time must not precede start time.')
        return
      }
      setValidation(null)
      void adjustment.save(changes)
      return
    }
    if (!draftStart) return
    if (draftEnd && Date.parse(draftEnd) < Date.parse(draftStart)) { setValidation('End time must not precede start time.'); return }
    setValidation(null)
    const fields = {
      title: title.trim(), kind, starts_at: draftStart,
      ends_at: draftEnd, cancelled,
      ...(cardKey !== null ? { card_key: cardKey } : {}),
    }
    const creation = { ...fields, ...(interview ? { application_id: interview.applicationId } : {}) }
    const body: CreateEventRequest = { ...creation, event_id: creationId(id, creation) }
    const scopedInterview = workspaceFile !== undefined && kind === 'interview'
    function matches(saved: CreateEventRequest) {
      return saved.event_id === body.event_id && saved.card_key === cardKey &&
        (saved.application_id ?? undefined) === applicationId && saved.title === body.title && saved.kind === body.kind &&
        Date.parse(saved.starts_at) === Date.parse(body.starts_at) && (saved.ends_at === null) === (body.ends_at === null) &&
        (saved.ends_at === null || (!!saved.ends_at && !!body.ends_at && Date.parse(saved.ends_at) === Date.parse(body.ends_at))) &&
        saved.cancelled === cancelled
    }
    void write.run({ send: async () => {
      const receipt = await createEvent(body, workspaceFile)
      if ((workspaceFile || applicationId) && !matches(receipt)) {
        throw new HomeApiError(applicationId
          ? 'The receipt did not confirm this interview. Read the saved sessions before retrying.'
          : 'The receipt did not confirm this event. Refresh to check saved records before retrying.', true)
      }
      return receipt
    }, saved: receipt => close(true, (applicationId || scopedInterview) && receipt &&
      ((receipt.revision ?? 0) > 0 || !matches(receipt)) ? receipt : undefined),
      matches: data => [...data.today.events, ...data.upcoming.events].some(view => matches(view.event)),
      readReceipt: applicationId ? async () => {
        const sessions = await getApplicationInterviews(applicationId, undefined, workspaceFile)
        const match = sessions.interviews.find(item => matches(item.creation))
        return match?.event ?? null
      } : workspaceFile ? async () => {
        if (scopedInterview) {
          const receipt = await getScopedEventCreationReceipt(body.event_id, workspaceFile)
          if (receipt !== undefined) {
            if (receipt && !matches(receipt.creation)) throw new HomeApiError('Could not verify this interview registration. Please retry.')
            return receipt?.event ?? null
          }
        }
        const saved = await getScopedScheduleEventReceipt(body.event_id, workspaceFile)
        return saved && matches(saved) ? saved : null
      } : undefined,
    })
  }

  const locked = event ? adjustment.pending || recovery !== null : write.locked
  const saved = recovery?.kind === 'rebase' || recovery?.kind === 'saved' ? recovery.current : null
  const adjustDisabled = adjustment.pending || (recovery ? recovery.kind !== 'retry' : Object.keys(changes).length === 0)
  return <form className="home-page__record-form" aria-label={event ? 'Adjust event' : 'Add event'} onSubmit={e => { e.preventDefault(); submit() }}>
    <fieldset disabled={locked}>
      <label className={applicationId ? 'home-page__interview-origin' : undefined}>Event title<input ref={titleInput} value={title} maxLength={200} required
        onChange={e => setTitle(e.target.value)} autoFocus={!initialJob} /></label>
      {applicationId ? <p className="home-page__interview-origin">Interview · Original application{interview ? ` · ${interview.title}` : ''}</p>
        : <label>Event type<select value={kind} onChange={e => setKind(e.target.value as ScheduleEvent['kind'])}>
          {Object.entries(eventKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>}
      <label className="home-page__event-time-field">Starts (local time)<input type="datetime-local" value={start} required onChange={e => setStart(e.target.value)} /></label>
      <label className="home-page__event-time-field">Ends (optional)<input type="datetime-local" value={end} onChange={e => setEnd(e.target.value)} /></label>
      {event && <label className="home-page__check-label"><input type="checkbox" checked={cancelled} onChange={e => setCancelled(e.target.checked)} />Cancel this event</label>}
    </fieldset>
    {!applicationId && <HomeEventJobField cardKey={cardKey} initialJob={initialJob} unavailableJobKey={unavailableJobKey} mustChangeLink={mustChangeLink}
      workspaceFile={workspaceFile}
      onChange={setCardKey} disabled={locked} />}
    {applicationId && mustChangeLink && <p role="alert">This application's saved job is no longer available. Your draft is still here.</p>}
    {validation && <p role="alert">{validation}</p>}
    {event ? <>
      <div className="home-page__write-feedback">
        {adjustment.feedback && <p role={adjustment.feedback.kind === 'error' ? 'alert' : 'status'}>{adjustment.feedback.text}</p>}
        {saved && <div aria-label="Saved event">
          <p><strong>Saved event</strong></p>
          <p>{saved.title} · <time dateTime={saved.starts_at}>{eventTime.format(new Date(saved.starts_at))}</time>
            {saved.ends_at && <> to <time dateTime={saved.ends_at}>{eventTime.format(new Date(saved.ends_at))}</time></>}
            {' · '}{saved.cancelled ? 'Cancelled' : 'Scheduled'}</p>
          <p>Event type: {eventKinds[saved.kind]}</p>
          <p>{saved.card_key ? `Linked job key: ${saved.card_key}` : 'No linked job'}</p>
        </div>}
      </div>
      <div className="home-page__record-actions">
        {recovery?.kind !== 'saved' && <button className="home-page__record-primary" aria-disabled={mustChangeLink || adjustDisabled}>
          {adjustment.pending ? 'Working…' : recovery?.kind === 'retry' ? 'Retry same request' : 'Save event'}
        </button>}
        {recovery && <button type="button" className="home-page__record-action" aria-disabled={adjustment.pending}
          onClick={() => {
            if (adjustment.pending) return
            if (recovery.kind === 'saved') close(true, recovery.current)
            else if (recovery.kind === 'rebase') handleUseSavedEvent()
            else void adjustment.check()
          }}>{recovery.kind === 'saved' ? 'Close editor' : recovery.kind === 'rebase' ? 'Use saved event as base' : 'Read saved event'}</button>}
        {recovery?.kind !== 'saved' && <button type="button" className="home-page__record-action" onClick={() => close()} disabled={adjustment.pending}>Cancel editing</button>}
      </div>
    </> : <>
      <div className="home-page__record-actions"><button className="home-page__record-primary" disabled={mustChangeLink || write.pending || (write.uncertain && !write.checked)}>{write.pending ? 'Saving…' : write.uncertain ? 'Retry same request' : 'Add event'}</button><button type="button" className="home-page__record-action" onClick={() => close()} disabled={write.locked}>Cancel editing</button></div>
      <WriteFeedback write={write} />
    </>}
  </form>
}
