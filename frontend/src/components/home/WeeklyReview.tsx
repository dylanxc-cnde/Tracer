import { useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import { confirmsWeeklyReview, currentReviewWeek, getWeeklyReview, isReviewWeek, addReviewDays, berlinReviewDay,
  saveWeeklyReview, weeklyInterviewKey, WeeklyReviewError } from '../../home/api/weeklyReview'
import type { SaveWeeklyReview, WeeklyReviewEntry, WeeklyReviewErrorCode, WeeklyReviewFeedback, WeeklyReviewInterview, WeeklyReviewRead, WeeklyReviewReceipt } from '../../home/api/weeklyReview'
import { daysUntil } from '../../home/briefDeadlines'
import { SavedDecisionDetails } from '../../market/MarketSavedDecisions'
import type { MarketDecision } from '../../market/decisions'
import type { TrackingConditions } from '../../market/marketTracking'
import { regions } from '../../market/observations'
import { SearchResultViewer } from '../search/SearchResultViewer'
import { useModalSurface } from '../motion/useModalSurface'
import { visiblePostingText } from '../posting-card/details/PostingCardFormatters'
import { RecordedApplicationMaterials } from './HomeApplicationMaterials'
import { WeeklyMarketActivity } from './WeeklyMarketActivity'
import type { WeeklyEvidenceRecord } from './WeeklyMarketActivity'
import { useWeeklyReviewCopy } from './weeklyReviewCopy'
import './WeeklyReview.css'

type ConditionField = keyof TrackingConditions
type Draft = { note: string; feedbackKey: string; conditionEdits: Partial<TrackingConditions>; conditionBases: Partial<TrackingConditions> }
type OpenEvidence = (kind: 'application' | 'event', item: WeeklyReviewInterview, trigger: HTMLButtonElement) => void
type Recovery = { request: SaveWeeklyReview; checked: boolean }
export type WeeklyReviewSession = {
  week?: string
  drafts: Map<string, Draft>
  attempts: Map<string, SaveWeeklyReview>
}
const noteLimit = 2_000
type ReviewDisplay = ReturnType<typeof useWeeklyReviewCopy>
const progressLabels = { card: 'progressCard', application: 'progressApplication', event: 'progressInterview' } as const

type WeekEntryControl = { onOpen: (record: WeeklyEvidenceRecord, trigger: HTMLButtonElement) => void; openingDisabled: boolean }

function entryTarget(item: WeeklyReviewEntry): WeeklyEvidenceRecord {
  return { target: { kind: item.kind, id: item.record_id }, expectedCard: item.card_key,
    interviewApplication: item.interview_application_id ?? undefined }
}

function WeekEntries({ items, agenda = false, onOpen, openingDisabled }: WeekEntryControl & {
  items: WeeklyReviewEntry[]; agenda?: boolean
}) {
  const { copy, day } = useWeeklyReviewCopy()
  const heading = useId()
  const today = berlinReviewDay(new Date())
  return <section className="weekly-review__progress" data-agenda={agenda || undefined} aria-labelledby={heading}>
    <h3 id={heading}>{copy(agenda ? 'upcoming' : 'weeklyProgress')}</h3>
    <ol>
      {items.map(item => {
        const label = copy(agenda ? (item.kind === 'event' ? 'agendaInterview' : 'agendaDeadline') : progressLabels[item.kind])
        const title = item.title ?? copy('progressUnknownJob')
        const urgent = agenda && item.kind === 'card' && item.on >= today && daysUntil(item.on, today) <= 3
        return <li key={`${item.kind}:${item.record_id}`}>
          <time dateTime={item.on}>{day(item.on)}</time>
          {agenda && <strong data-urgent={urgent || undefined}>{label}</strong>}
          <div>
            <button type="button" aria-label={`${label} · ${title}`} aria-haspopup="dialog" disabled={openingDisabled}
              onClick={event => onOpen(entryTarget(item), event.currentTarget)}>
              {!agenda && <strong>{label}</strong>}
              <span className="weekly-review__entry-title">{title}</span>
            </button>
            {item.company && <span>{item.company}</span>}
          </div>
        </li>
      })}
    </ol>
  </section>
}

function WeekNext({ item, onOpen, openingDisabled }: WeekEntryControl & { item: WeeklyReviewEntry }) {
  const { copy, day } = useWeeklyReviewCopy()
  const heading = useId()
  const interview = item.kind === 'event'
  return <section className="weekly-review__next" aria-labelledby={heading}>
    <p>{copy('nextStep')}</p>
    <h3 id={heading}>{copy(interview ? 'nextInterview' : 'agendaDeadline')}</h3>
    {item.title && <strong>{item.title}</strong>}
    <p>{item.company && `${item.company} · `}<time dateTime={item.on}>{day(item.on)}</time></p>
    <button className="weekly-review__next-action" type="button" aria-haspopup="dialog" disabled={openingDisabled}
      onClick={event => onOpen(entryTarget(item), event.currentTarget)}>{copy(interview ? 'openInterview' : 'openDeadlineJob')}</button>
  </section>
}

function feedbackKey(feedback: WeeklyReviewFeedback) {
  return `${weeklyInterviewKey(feedback)}:${feedback.reflection.revision}`
}

function conditionName({ region, role }: TrackingConditions, copy: ReviewDisplay['copy']) {
  return `${conditionValue('role', role, copy)} · ${conditionValue('region', region, copy)}`
}

function conditionValue(field: ConditionField, value: string | null, copy: ReviewDisplay['copy']) {
  if (field === 'role') return value ?? copy('allRoles')
  return value === 'unknown' ? copy('unknownRegion') : value ? regions[value as keyof typeof regions] : copy('allRegions')
}

function visibleSessionTitle(title: string) {
  return title.replace(/[\t\n\f\r ]+/gu, ' ').trim()
}

function disambiguateSession(item: WeeklyReviewInterview, sessions: WeeklyReviewInterview[], { copy, interviewTime }: ReviewDisplay) {
  const { event } = item
  const title = visibleSessionTitle(event.title)
  const time = interviewTime(event.starts_at)
  return sessions.some(({ event: other }) => other.event_id !== event.event_id && other.cancelled === event.cancelled &&
    visibleSessionTitle(other.title) === title && interviewTime(other.starts_at) === time)
    ? ` · ${copy('interviewReference')} ${event.event_id}` : ''
}

function newDraft(): Draft {
  return { note: '', feedbackKey: '', conditionEdits: {}, conditionBases: {} }
}

function InterviewEvidence({ item, decisions, distinction = '', workspaceFile, onOpen, openingDisabled }: {
  item: WeeklyReviewInterview | WeeklyReviewFeedback; decisions: MarketDecision[]; distinction?: string
  workspaceFile: string; onOpen: OpenEvidence; openingDisabled: boolean
}) {
  const { copy, day, timestamp, interviewTime } = useWeeklyReviewCopy()
  const titleId = useId()
  const dateId = useId()
  const describedBy = `${titleId} ${dateId}`
  const { event, application } = item
  const reflection = 'reflection' in item ? item.reflection : null
  return <article className="weekly-review__evidence" aria-labelledby={titleId} aria-describedby={dateId}>
    <h4 id={titleId}>{event.title}</h4>
    <p id={dateId}><time dateTime={event.starts_at}>{interviewTime(event.starts_at)}</time>
      {event.cancelled && ` · ${copy('cancelled')}`}{distinction} · {copy('applied')} <time dateTime={application.applied_on}>{day(application.applied_on)}</time></p>
    {reflection ? <details>
      <summary>{copy('readFeedback')}</summary>
      <p className="weekly-review__text">{reflection.text}</p>
    </details> : <p>{copy('noInterviewFeedback')}</p>}
    <div className="weekly-review__actions">
      <button type="button" aria-haspopup="dialog" aria-describedby={describedBy} disabled={openingDisabled}
        onClick={event => onOpen('event', item, event.currentTarget)}>
        {copy('openInterview')}
      </button>
      <button type="button" aria-haspopup="dialog" aria-describedby={describedBy} disabled={openingDisabled}
        onClick={event => onOpen('application', item, event.currentTarget)}>
        {copy('openApplication')}
      </button>
    </div>
    {(application.cv_version || application.cover_letter_version) &&
      <RecordedApplicationMaterials record={application} titleId={titleId} workspaceFile={workspaceFile} />}
    {decisions.length > 0 && <div className="weekly-review__interview-decisions">
      <h5>{copy('decisionsForInterview')}</h5>
      {decisions.map(decision => <details key={decision.decision_id}>
        <summary>{copy(decision.action === 'follow_up' ? 'followUp' : 'later')} · {copy(decision.source.kind === 'observation' ? 'observedPosting' : 'savedCard')} ·{' '}
          <time dateTime={decision.captured_at}>{timestamp(decision.captured_at)}</time></summary>
        <SavedDecisionDetails saved={decision} workspace={workspaceFile} />
      </details>)}
    </div>}
  </article>
}

function SavedReview({ review, decisions, distinction, workspaceFile, onOpen, latest, openingDisabled }: {
  review: WeeklyReviewReceipt; decisions: MarketDecision[]; workspaceFile: string
  distinction: string; onOpen: OpenEvidence; latest: boolean; openingDisabled: boolean
}) {
  const { copy, day, timestamp } = useWeeklyReviewCopy()
  const { saved_at: savedAt, applies_from: applied, tracking_snapshot: snapshot, feedback } = review
  return <details open={latest} className="weekly-review__saved">
    <summary>{copy('reviewSaved')} <time dateTime={savedAt}>{timestamp(savedAt)}</time></summary>
    <p className="weekly-review__text">{review.note}</p>
    <p>{copy('conditionsChanged')} · {conditionName(review.previous_conditions, copy)} → {conditionName(review.conditions, copy)}</p>
    <p>{copy('appliesOn')} <time dateTime={applied}>{day(applied)}</time> {copy('futureObservations')}{' '}
      {copy('batchObserved')} <time dateTime={snapshot.observed_on}>{day(snapshot.observed_on)}</time>.</p>
    {feedback && <InterviewEvidence item={feedback} decisions={decisions} distinction={distinction}
      workspaceFile={workspaceFile} onOpen={onOpen} openingDisabled={openingDisabled} />}
  </details>
}

export function WeeklyReview({ workspaceFile, session, onClose, onOpenApplication }: {
  workspaceFile: string; session: WeeklyReviewSession
  onClose: () => void
  onOpenApplication: (applicationId: string, cardKey: string, workspaceFile: string) => void
}) {
  const display = useWeeklyReviewCopy()
  const { copy, day, interviewTime } = display
  const [week, setWeek] = useState(session.week ?? currentReviewWeek)
  const [weekInput, setWeekInput] = useState(week)
  const [data, setData] = useState<WeeklyReviewRead | null>(null)
  const [draft, setDraft] = useState<Draft | null>(() => session.drafts.get(week) ?? null)
  const [editing, setEditing] = useState(() => session.drafts.has(week))
  const [recovery, setRecovery] = useState<Recovery | null>(() => {
    const request = session.attempts.get(week)
    return request ? { request, checked: false } : null
  })
  const [reading, setReading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<WeeklyReviewErrorCode | ''>('')
  const [notice, setNotice] = useState<'savedNotice' | 'notSavedYet' | ''>('')
  const [weekError, setWeekError] = useState(false)
  const [noteError, setNoteError] = useState(false)
  const [evidence, setEvidence] = useState<WeeklyEvidenceRecord | null>(null)
  const pending = useRef<AbortController | null>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const noteField = useRef<HTMLTextAreaElement>(null)
  const statusHeading = useRef<HTMLHeadingElement>(null)
  const focusSaved = useRef(false)
  const { dialog, close } = useModalSurface(title)
  const pickedFeedback = data?.interviews.find(item => feedbackKey(item) === draft?.feedbackKey)
  const feedbackChanged = Boolean(draft?.feedbackKey && !pickedFeedback)
  const interviews = [...(data?.interviews ?? []), ...(data?.interviews_without_feedback ?? [])]
    .sort((a, b) => Date.parse(a.event.starts_at) - Date.parse(b.event.starts_at) || a.event.event_id.localeCompare(b.event.event_id))
  const nextEntry = data?.upcoming?.find(item => item.kind === 'event') ?? data?.upcoming?.[0]
  const currentConditions = data?.tracking?.settings.conditions
  const nextConditions = currentConditions && { ...currentConditions, ...draft?.conditionEdits }
  const conditionConflicts = (['region', 'role'] as const).filter(field => {
    const edit = draft?.conditionEdits[field]
    return currentConditions && draft && edit !== undefined &&
      draft.conditionBases[field] !== currentConditions[field] && edit !== currentConditions[field]
  })
  const todayWeek = currentReviewWeek()
  const feedbackChangedId = useId()
  const feedbackLabelId = useId()
  const regionLabelId = useId()

  useEffect(() => {
    if (!editing && focusSaved.current) {
      focusSaved.current = false
      statusHeading.current?.focus()
    }
  }, [editing, data])

  function confirmSaved() {
    session.drafts.delete(week)
    session.attempts.delete(week)
    setDraft(null)
    setEditing(false)
    setRecovery(null)
    setNoteError(false)
    setNotice('savedNotice')
    focusSaved.current = true
  }

  async function read() {
    if (pending.current) return
    const request = new AbortController()
    pending.current = request
    setReading(true)
    setError('')
    setNotice('')
    if (recovery?.checked) setRecovery({ ...recovery, checked: false })
    try {
      const result = await getWeeklyReview(week, workspaceFile, request.signal)
      if (request.signal.aborted) return
      if (recovery) {
        const stored = result.reviews.find(review => review.operation_id === recovery.request.operation_id)
        if (stored) {
          if (!confirmsWeeklyReview(stored, recovery.request)) throw new WeeklyReviewError('saveFailed')
          confirmSaved()
        } else {
          setRecovery({ ...recovery, checked: true })
          setNotice('notSavedYet')
        }
      }
      setData(result)
      const retained = session.drafts.get(week)
      if (retained) {
        setDraft(retained)
        setEditing(true)
      } else if (!result.reviews.length && !recovery) {
        setDraft(newDraft())
        setEditing(true)
      }
    } catch (caught) {
      if (!request.signal.aborted) setError(caught instanceof WeeklyReviewError ? caught.code : 'readFailed')
    } finally {
      if (pending.current === request) {
        pending.current = null
        if (!request.signal.aborted) setReading(false)
      }
    }
  }

  const readSelectedWeek = useEffectEvent(() => { void read() })
  useEffect(() => {
    readSelectedWeek()
    return () => {
      pending.current?.abort()
      pending.current = null
    }
  }, [week])

  function updateDraft(next: Draft) {
    setDraft(next)
    session.week = week
    session.drafts.set(week, next)
    setNoteError(false)
  }

  function editCondition<Field extends ConditionField>(field: Field, value: TrackingConditions[Field], confirmed = false) {
    if (!draft || !currentConditions) return
    const conditionEdits = { ...draft.conditionEdits }
    const conditionBases = { ...draft.conditionBases }
    if (value === currentConditions[field]) {
      delete conditionEdits[field]
      delete conditionBases[field]
    } else {
      if (conditionEdits[field] === undefined || confirmed) conditionBases[field] = currentConditions[field]
      conditionEdits[field] = value
    }
    updateDraft({ ...draft, conditionEdits, conditionBases })
  }

  function openWeek() {
    if (reading || saving || recovery) return
    if (!isReviewWeek(weekInput) || weekInput > todayWeek) {
      setWeekError(true)
      return
    }
    if (weekInput === week) return
    setWeekError(false)
    setNoteError(false)
    setNotice('')
    setError('')
    setData(null)
    setDraft(session.drafts.get(weekInput) ?? null)
    setEditing(false)
    setReading(true)
    setWeek(weekInput)
    session.week = weekInput
  }

  async function submit() {
    if (!data?.tracking || !draft || !nextConditions || error || reading || saving || pending.current || (recovery && !recovery.checked)) return
    const note = draft.note.trim()
    if (!recovery && (!visiblePostingText(note) || Array.from(note).length > noteLimit)) {
      setNoteError(true)
      noteField.current?.focus()
      return
    }
    if (!recovery && (feedbackChanged || conditionConflicts.length > 0)) return
    const requestBody = recovery?.request ?? {
      operation_id: crypto.randomUUID(),
      expected_week_revision: data.week_revision,
      note,
      event_id: pickedFeedback?.event.event_id ?? null,
      expected_event_revision: pickedFeedback?.event.revision ?? null,
      expected_reflection_revision: pickedFeedback?.reflection.revision ?? null,
      expected_tracking_revision: data.tracking.settings.revision,
      expected_tracking_file_sha256: data.tracking.latest.file_sha256,
      conditions: { ...nextConditions, role: nextConditions.role?.trim() || null },
    }
    const request = new AbortController()
    // Keep the exact request in the originating file's session before it can reach SQLite.
    session.drafts.set(week, draft)
    session.attempts.set(week, requestBody)
    pending.current = request
    setSaving(true)
    setNotice('')
    setError('')
    try {
      const saved = await saveWeeklyReview(week, workspaceFile, requestBody, request.signal)
      if (request.signal.aborted) return
      setData(current => current && { ...current, week_revision: saved.revision, reviews: [saved, ...current.reviews],
        tracking: current.tracking && { latest: saved.tracking_snapshot,
          settings: { ...current.tracking.settings, revision: saved.tracking_revision, conditions: saved.conditions } } })
      confirmSaved()
    } catch (caught) {
      if (!request.signal.aborted) {
        const failure = caught instanceof WeeklyReviewError ? caught : new WeeklyReviewError('saveFailed', { uncertain: true })
        setError(failure.code)
        const keepAttempt = failure.uncertain || (recovery !== null && failure.workspaceChanged)
        if (!keepAttempt) session.attempts.delete(week)
        setRecovery(keepAttempt ? { request: requestBody, checked: false } : null)
      }
    } finally {
      if (pending.current === request) {
        pending.current = null
        if (!request.signal.aborted) setSaving(false)
      }
    }
  }

  function openRecord(record: WeeklyEvidenceRecord, trigger: HTMLButtonElement) {
    if (saving) return
    opener.current = trigger
    setEvidence(record)
  }
  function openEvidence(kind: 'event' | 'application', feedback: WeeklyReviewInterview, trigger: HTMLButtonElement) {
    openRecord({
      target: { kind, id: kind === 'event' ? feedback.event.event_id : feedback.application.application_id },
      expectedCard: feedback.application.card_key,
      interviewApplication: kind === 'event' ? feedback.application.application_id : undefined,
    }, trigger)
  }
  function closeEvidence() {
    setEvidence(null)
    requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }))
  }

  return <>
    <dialog ref={dialog} className="weekly-review app-modal" aria-label={copy('title')} onCancel={event => {
      event.preventDefault()
      if (!saving && !evidence) close(onClose)
    }}>
      <header className="weekly-review__header">
        <h2 ref={title} tabIndex={-1}>{copy('title')}</h2>
        <button type="button" aria-disabled={saving} onClick={() => { if (!saving) close(onClose) }}>{copy('close')}</button>
      </header>
      <form className="weekly-review__week" onSubmit={event => { event.preventDefault(); openWeek() }}>
        <label>{copy('weekStart')}
          <input type="date" required min="0001-01-01" max={todayWeek} value={weekInput} disabled={saving || Boolean(recovery)}
            onChange={event => { setWeekInput(event.target.value); setWeekError(false) }} />
        </label>
        <div className="weekly-review__actions">
          <button type="submit" disabled={reading || saving || !!recovery || weekInput === week}>{copy('openWeek')}</button>
          <button type="button" disabled={reading || saving} onClick={() => void read()}>
            {copy(error || recovery ? 'readSaved' : 'refresh')}
          </button>
        </div>
      </form>
      {weekError && <p role="alert">{copy('invalidWeek')}</p>}
      <p className="weekly-review__muted">
        {copy('rangeStart')}<time dateTime={week}>{day(week)}</time> {copy('rangeTo')} <time dateTime={addReviewDays(week, 6)}>{day(addReviewDays(week, 6))}</time> · {copy('berlinDates')}
      </p>
      {reading && <p role="status">{copy('reading')}</p>}
      {saving && <p role="status">{copy('saving')}</p>}
      {error && <p role="alert">{copy(error)}{data && copy('lastResult')}</p>}
      {notice && <p role="status">{copy(notice)}</p>}
      {data && <>
        {(!!data.progress?.length || nextEntry) && <div className="weekly-review__summary">
          {!!data.progress?.length && <WeekEntries items={data.progress} onOpen={openRecord} openingDisabled={saving} />}
          {nextEntry && <WeekNext item={nextEntry} onOpen={openRecord} openingDisabled={saving} />}
        </div>}
        {!!data.upcoming?.length && <WeekEntries items={data.upcoming} agenda onOpen={openRecord} openingDisabled={saving} />}
        <section className="weekly-review__section" aria-label={copy('savedSection')}>
          <h3 ref={statusHeading} tabIndex={-1}>{copy('saved')}</h3>
          {data.reviews.length === 0 && <p>{copy('noSaved')}</p>}
          {data.reviews.map((review, index) => <SavedReview key={review.operation_id} review={review} latest={index === 0}
            decisions={review.feedback ? data.interview_decisions?.[weeklyInterviewKey(review.feedback)] ?? [] : []}
            distinction={review.feedback ? disambiguateSession(review.feedback, interviews, display) : ''}
            workspaceFile={workspaceFile} onOpen={openEvidence} openingDisabled={saving} />)}
          {data.tracking && !editing && <button type="button" disabled={reading || !!error} onClick={() => {
            setDraft(newDraft())
            setEditing(true)
          }}>{copy('another')}</button>}
        </section>
        <section className="weekly-review__section" aria-label={copy('interviewSection')}>
          <h3>{copy('interviews')}</h3>
          {!interviews.length && <p>{copy('noInterviews')}</p>}
          {interviews.map(item => <InterviewEvidence key={item.event.event_id} item={item} workspaceFile={workspaceFile}
            distinction={disambiguateSession(item, interviews, display)} decisions={data.interview_decisions?.[weeklyInterviewKey(item)] ?? []}
            onOpen={openEvidence} openingDisabled={saving} />)}
        </section>
        {data.market && <WeeklyMarketActivity market={data.market} workspaceFile={workspaceFile}
          onOpenRecord={openRecord} openingDisabled={saving} />}
        <section className="weekly-review__section" aria-label={copy('next')}>
          <h3>{copy('next')}</h3>
          {!data.tracking && <p>{copy('noTracking')}</p>}
          {data.tracking && <>
            <p>{copy('currentConditions')} · {conditionName(data.tracking.settings.conditions, copy)}</p>
            <p><a href={data.tracking.settings.source.url} target="_blank" rel="noreferrer">{data.tracking.settings.source.name}</a>
              {` · ${copy('observed')} `}<time dateTime={data.tracking.latest.observed_on}>{day(data.tracking.latest.observed_on)}</time></p>
            <p className="weekly-review__muted">{copy('saveApplies')}</p>
          </>}
          {draft && editing && nextConditions && <form aria-label={copy('saveForm')} onSubmit={event => { event.preventDefault(); void submit() }}>
            <fieldset disabled={saving || !!recovery}>
              <label>{copy('note')}<textarea ref={noteField} value={draft.note} maxLength={noteLimit * 2} required rows={4}
                aria-invalid={!!noteError} onChange={event => updateDraft({ ...draft, note: event.target.value })} /></label>
              {noteError && <p role="alert">{copy('invalidNote')}</p>}
              <label><span id={feedbackLabelId}>{copy('feedbackChoice')}</span>
                <select aria-labelledby={feedbackLabelId} value={pickedFeedback ? draft.feedbackKey : feedbackChanged ? 'unavailable' : ''}
                  aria-describedby={feedbackChanged ? feedbackChangedId : undefined}
                  onChange={event => updateDraft({ ...draft, feedbackKey: event.target.value })}>
                  {feedbackChanged && <option value="unavailable" disabled>{copy('unavailableFeedback')}</option>}
                  <option value="">{copy('noFeedbackChoice')}</option>
                  {data.interviews.map(item => <option key={feedbackKey(item)} value={feedbackKey(item)}>
                    {item.event.title} · {interviewTime(item.event.starts_at)}{item.event.cancelled && ` · ${copy('cancelled')}`}{disambiguateSession(item, data.interviews, display)}
                  </option>)}
                </select>
              </label>
              {feedbackChanged && <p role="alert" id={feedbackChangedId}>{copy('chooseFeedback')}</p>}
              <div className="weekly-review__conditions">
                <label><span id={regionLabelId}>{copy('nextRegion')}</span>
                  <select aria-labelledby={regionLabelId} value={nextConditions.region ?? ''}
                    onChange={event => editCondition('region', (event.target.value || null) as TrackingConditions['region'])}>
                    <option value="">{copy('allRegions')}</option>
                    {Object.entries(regions).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                    <option value="unknown">{copy('unknownRegion')}</option>
                  </select>
                </label>
                <label>{copy('nextRole')}
                  <input type="text" maxLength={200} value={nextConditions.role ?? ''} placeholder={copy('allRoles')}
                    onChange={event => editCondition('role', event.target.value || null)} />
                </label>
              </div>
              {currentConditions && conditionConflicts.map(field => {
                const values = { field: copy(field), saved: conditionValue(field, currentConditions[field], copy), draft: conditionValue(field, nextConditions[field], copy) }
                return <div key={field} className="weekly-review__evidence" aria-label={copy('resolveField', values)}>
                  <p role="alert">{copy('fieldConflict', values)}</p>
                  <div className="weekly-review__actions">
                    <button type="button" onClick={() => editCondition(field, currentConditions[field], true)}>{copy('useSaved', values)}</button>
                    <button type="button" onClick={() => editCondition(field, nextConditions[field], true)}>{copy('keepMine', values)}</button>
                  </div>
                </div>
              })}
            </fieldset>
            <button type="submit" className="weekly-review__primary"
              disabled={reading || saving || !!error || (recovery ? !recovery.checked : feedbackChanged || conditionConflicts.length > 0)}>
              {copy(recovery ? 'retrySave' : 'save')}
            </button>
          </form>}
        </section>
      </>}
    </dialog>
    {evidence && <SearchResultViewer target={evidence.target}
      expectedCard={evidence.expectedCard}
      expectedInterviewApplication={evidence.interviewApplication}
      expectedWorkspaceFile={workspaceFile} closeLabel={copy('back')}
      onClose={closeEvidence} onOpenApplicationInHome={(applicationId, cardKey, file) => {
        if (!saving) close(() => onOpenApplication(applicationId, cardKey, file))
      }} />}
  </>
}
