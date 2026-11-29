import { useLayoutEffect, useRef, useState } from 'react'
import { adjustEvent, createEvent, HomeApiError, localDateTime } from '../../home/api/home'
import { getApplicationInterviews } from '../../home/api/interviews'
import type { CreateEventRequest, ScheduleEvent } from '../../home/types/home'
import type { PostingCard } from '../../postings/types/postingCard'
import { HomeEventJobField } from './HomeEventJobField'
import { WriteFeedback } from './HomeRecordWriteFeedback'
import { creationId, useRecordWrite } from './useRecordWrite'
import type { HomeRecordsRefresh } from './useRecordWrite'

type InterviewOrigin = { applicationId: string; cardKey: string; title: string; trigger: HTMLButtonElement }
export type EventEditor =
  | { kind: 'create'; initialJob: PostingCard | null; focusTitle?: boolean; interview?: InterviewOrigin }
  | { kind: 'adjust'; event: ScheduleEvent }

export function EventForm({ editor, refresh, close, unavailableJobKey }: {
  editor: EventEditor; refresh: HomeRecordsRefresh; close: (saved?: boolean, laterChange?: boolean) => void; unavailableJobKey?: string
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
  const id = useRef<{ key: string; id: string } | null>(null)
  const write = useRecordWrite<ScheduleEvent>(refresh)
  // Keep the original payload available while verifying an uncertain save.
  const mustChangeLink = cardKey !== null && cardKey === unavailableJobKey && !write.uncertain
  useLayoutEffect(() => {
    if (interview || (initialJob && (focusTitle || document.activeElement === document.body))) titleInput.current?.focus()
  }, [initialJob, interview, focusTitle])
  function submit() {
    if (mustChangeLink) return
    if (end && new Date(end) < new Date(start)) { setValidation('End time must not precede start time.'); return }
    setValidation(null)
    const fields = {
      title: title.trim(), kind, starts_at: new Date(start).toISOString(),
      ends_at: end ? new Date(end).toISOString() : null, cancelled,
      ...(cardKey !== (event?.card_key ?? null) ? { card_key: cardKey } : {}),
    }
    const verifyLinkedJob = event === null || 'card_key' in fields
    const creation = { ...fields, ...(interview ? { application_id: interview.applicationId } : {}) }
    const body: CreateEventRequest = { ...creation, event_id: event?.event_id ?? creationId(id, creation) }
    function matches(saved: CreateEventRequest) {
      return saved.event_id === body.event_id && (!verifyLinkedJob || saved.card_key === cardKey) &&
        (!applicationId || saved.application_id === applicationId) && saved.title === body.title && saved.kind === body.kind &&
        Date.parse(saved.starts_at) === Date.parse(body.starts_at) && (saved.ends_at === null) === (body.ends_at === null) &&
        (saved.ends_at === null || (!!saved.ends_at && !!body.ends_at && Date.parse(saved.ends_at) === Date.parse(body.ends_at))) &&
        saved.cancelled === cancelled
    }
    void write.run({ send: async () => {
      const receipt = event ? await adjustEvent(event.event_id, fields) : await createEvent(body)
      if (applicationId && !matches(receipt)) {
        throw new HomeApiError('The receipt did not confirm this interview. Read the saved sessions before retrying.', true)
      }
      return receipt
    }, saved: receipt => close(true, applicationId !== undefined && receipt !== undefined && !matches(receipt)),
      matches: data => [...data.today.events, ...data.upcoming.events].some(view => matches(view.event)),
      readReceipt: applicationId ? async () => {
        const sessions = await getApplicationInterviews(applicationId)
        const match = sessions.interviews.find(item => matches(event ? item.event : item.creation))
        return match?.event ?? null
      } : undefined,
    })
  }
  return <form className="home-page__record-form" aria-label={event ? 'Adjust event' : 'Add event'} onSubmit={e => { e.preventDefault(); submit() }}>
    <fieldset disabled={write.locked}>
      <label className={applicationId ? 'home-page__interview-origin' : undefined}>Event title<input ref={titleInput} value={title} maxLength={200} required
        onChange={e => setTitle(e.target.value)} autoFocus={!initialJob} /></label>
      {applicationId ? <p className="home-page__interview-origin">Interview · Original application{interview ? ` · ${interview.title}` : ''}</p>
        : <label>Event type<select value={kind} onChange={e => setKind(e.target.value as ScheduleEvent['kind'])}><option value="interview">Interview</option><option value="deadline">Deadline</option><option value="other">Other</option></select></label>}
      <label className="home-page__event-time-field">Starts (local time)<input type="datetime-local" value={start} required onChange={e => setStart(e.target.value)} /></label>
      <label className="home-page__event-time-field">Ends (optional)<input type="datetime-local" value={end} onChange={e => setEnd(e.target.value)} /></label>
      {event && <label className="home-page__check-label"><input type="checkbox" checked={cancelled} onChange={e => setCancelled(e.target.checked)} />Cancel this event</label>}
    </fieldset>
    {!applicationId && <HomeEventJobField cardKey={cardKey} initialJob={initialJob} unavailableJobKey={unavailableJobKey}
      onChange={setCardKey} disabled={write.locked} />}
    {applicationId && mustChangeLink && <p role="alert">This application's saved job is no longer available. Your draft is still here.</p>}
    {validation && <p role="alert">{validation}</p>}
    <div className="home-page__record-actions"><button className="home-page__record-primary" disabled={mustChangeLink || write.pending || (write.uncertain && !write.checked)}>{write.pending ? 'Saving…' : write.uncertain ? 'Retry same request' : event ? 'Save event' : 'Add event'}</button><button type="button" className="home-page__record-action" onClick={() => close()} disabled={write.locked}>Cancel editing</button></div>
    <WriteFeedback write={write} />
  </form>
}
