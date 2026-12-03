import { useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import { confirmsWeeklyReview, currentReviewWeek, getWeeklyReview, isReviewWeek, reviewTimeFormat, reviewInterviewTimeFormat, addReviewDays,
  saveWeeklyReview, weeklyInterviewKey, WeeklyReviewError } from '../../home/api/weeklyReview'
import type { SaveWeeklyReview, WeeklyReviewFeedback, WeeklyReviewInterview, WeeklyReviewRead, WeeklyReviewReceipt } from '../../home/api/weeklyReview'
import { SavedDecisionDetails } from '../../market/MarketSavedDecisions'
import type { MarketDecision } from '../../market/decisions'
import type { TrackingConditions } from '../../market/marketTracking'
import { formatDay, regions } from '../../market/observations'
import { SearchResultViewer } from '../search/SearchResultViewer'
import { useModalSurface } from '../motion/useModalSurface'
import { visiblePostingText } from '../posting-card/details/PostingCardFormatters'
import { RecordedApplicationMaterials } from './HomeApplicationMaterials'
import { WeeklyMarketActivity } from './WeeklyMarketActivity'
import type { WeeklyEvidenceRecord } from './WeeklyMarketActivity'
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
const reviewFailure = 'Could not read the weekly review. Try again.'
const saveFailure = 'Could not confirm the save. Read the saved week before retrying.'

function feedbackKey(feedback: WeeklyReviewFeedback) {
  return `${weeklyInterviewKey(feedback)}:${feedback.reflection.revision}`
}

function conditionName({ region, role }: TrackingConditions) {
  return `${conditionValue('role', role)} · ${conditionValue('region', region)}`
}

function conditionValue(field: ConditionField, value: string | null) {
  if (field === 'role') return value ?? 'All roles'
  return value === 'unknown' ? 'Unknown region' : value ? regions[value as keyof typeof regions] : 'All regions'
}

function appointmentTime(event: WeeklyReviewInterview['event']) {
  return reviewInterviewTimeFormat.format(new Date(event.starts_at))
}

function visibleSessionTitle(title: string) {
  return title.replace(/[\t\n\f\r ]+/gu, ' ').trim()
}

function disambiguateSession(item: WeeklyReviewInterview, sessions: WeeklyReviewInterview[]) {
  const { event } = item
  const title = visibleSessionTitle(event.title)
  const time = appointmentTime(event)
  return sessions.some(({ event: other }) => other.event_id !== event.event_id && other.cancelled === event.cancelled &&
    visibleSessionTitle(other.title) === title && appointmentTime(other) === time)
    ? ` · Interview reference ${event.event_id}` : ''
}

function newDraft(): Draft {
  return { note: '', feedbackKey: '', conditionEdits: {}, conditionBases: {} }
}

function InterviewEvidence({ item, decisions, distinction = '', workspaceFile, onOpen, openingDisabled }: {
  item: WeeklyReviewInterview | WeeklyReviewFeedback; decisions: MarketDecision[]; distinction?: string
  workspaceFile: string; onOpen: OpenEvidence; openingDisabled: boolean
}) {
  const titleId = useId()
  const dateId = useId()
  const describedBy = `${titleId} ${dateId}`
  const { event, application } = item
  const reflection = 'reflection' in item ? item.reflection : null
  return <article className="weekly-review__evidence" aria-labelledby={titleId} aria-describedby={dateId}>
    <h4 id={titleId}>{event.title}</h4>
    <p id={dateId}><time dateTime={event.starts_at}>{appointmentTime(event)}</time>
      {event.cancelled && ' · Cancelled'}{distinction} · Applied <time dateTime={application.applied_on}>{formatDay(application.applied_on)}</time></p>
    {reflection ? <details>
      <summary>Read interview feedback</summary>
      <p className="weekly-review__text">{reflection.text}</p>
    </details> : <p>No feedback saved for this interview.</p>}
    <div className="weekly-review__actions">
      <button type="button" aria-haspopup="dialog" aria-describedby={describedBy} disabled={openingDisabled}
        onClick={event => onOpen('event', item, event.currentTarget)}>
        Open saved interview
      </button>
      <button type="button" aria-haspopup="dialog" aria-describedby={describedBy} disabled={openingDisabled}
        onClick={event => onOpen('application', item, event.currentTarget)}>
        Open original application
      </button>
    </div>
    {(application.cv_version || application.cover_letter_version) &&
      <RecordedApplicationMaterials record={application} titleId={titleId} workspaceFile={workspaceFile} />}
    {decisions.length > 0 && <div className="weekly-review__interview-decisions">
      <h5>Decisions using this application’s evaluation before the interview</h5>
      {decisions.map(decision => <details key={decision.decision_id}>
        <summary>{decision.action === 'follow_up' ? 'Follow up' : 'Decide later'} · {decision.source.kind === 'observation' ? 'Observed posting' : 'Saved card'} ·{' '}
          <time dateTime={decision.captured_at}>{reviewTimeFormat.format(new Date(decision.captured_at))}</time></summary>
        <SavedDecisionDetails saved={decision} workspace={workspaceFile} />
      </details>)}
    </div>}
  </article>
}

function SavedReview({ review, decisions, distinction, workspaceFile, onOpen, latest, openingDisabled }: {
  review: WeeklyReviewReceipt; decisions: MarketDecision[]; workspaceFile: string
  distinction: string; onOpen: OpenEvidence; latest: boolean; openingDisabled: boolean
}) {
  const { saved_at: savedAt, applies_from: applied, tracking_snapshot: snapshot, feedback } = review
  return <details open={latest} className="weekly-review__saved">
    <summary>Review saved <time dateTime={savedAt}>{reviewTimeFormat.format(new Date(savedAt))}</time></summary>
    <p className="weekly-review__text">{review.note}</p>
    <p>Observation conditions · {conditionName(review.previous_conditions)} → {conditionName(review.conditions)}</p>
    <p>Applied <time dateTime={applied}>{formatDay(applied)}</time> for future observations.
      Based on the batch observed <time dateTime={snapshot.observed_on}>{formatDay(snapshot.observed_on)}</time>.</p>
    {feedback && <InterviewEvidence item={feedback} decisions={decisions} distinction={distinction}
      workspaceFile={workspaceFile} onOpen={onOpen} openingDisabled={openingDisabled} />}
  </details>
}

export function WeeklyReview({ workspaceFile, session, onClose, onOpenApplication }: {
  workspaceFile: string; session: WeeklyReviewSession
  onClose: () => void
  onOpenApplication: (applicationId: string, cardKey: string, workspaceFile: string) => void
}) {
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
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [weekError, setWeekError] = useState('')
  const [noteError, setNoteError] = useState('')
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
    setNoteError('')
    setNotice('Your review and observation conditions were saved.')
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
          if (!confirmsWeeklyReview(stored, recovery.request)) throw new WeeklyReviewError(saveFailure)
          confirmSaved()
        } else {
          setRecovery({ ...recovery, checked: true })
          setNotice('The original workspace has no receipt for this save. You can retry the same save.')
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
      if (!request.signal.aborted) setError(caught instanceof WeeklyReviewError ? caught.message : reviewFailure)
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
    setNoteError('')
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
      setWeekError('Choose a Monday in the current or an earlier Berlin week.')
      return
    }
    if (weekInput === week) return
    setWeekError('')
    setNoteError('')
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
      setNoteError('Enter a review note of up to 2,000 characters.')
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
        const failure = caught instanceof WeeklyReviewError ? caught : new WeeklyReviewError(saveFailure, { uncertain: true })
        setError(failure.message)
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
    <dialog ref={dialog} className="weekly-review app-modal" aria-label="Weekly review" onCancel={event => {
      event.preventDefault()
      if (!saving && !evidence) close(onClose)
    }}>
      <header className="weekly-review__header">
        <h2 ref={title} tabIndex={-1}>Weekly review</h2>
        <button type="button" aria-disabled={saving} onClick={() => { if (!saving) close(onClose) }}>Close weekly review</button>
      </header>
      <form className="weekly-review__week" onSubmit={event => { event.preventDefault(); openWeek() }}>
        <label>Week starting Monday
          <input type="date" required min="0001-01-01" max={todayWeek} value={weekInput} disabled={saving || Boolean(recovery)}
            onChange={event => { setWeekInput(event.target.value); setWeekError('') }} />
        </label>
        <div className="weekly-review__actions">
          <button type="submit" disabled={reading || saving || !!recovery || weekInput === week}>Open review week</button>
          <button type="button" disabled={reading || saving} onClick={() => void read()}>
            {error || recovery ? 'Read saved week' : 'Refresh weekly review'}
          </button>
        </div>
      </form>
      {weekError && <p role="alert">{weekError}</p>}
      <p className="weekly-review__muted">
        <time dateTime={week}>{formatDay(week)}</time> to <time dateTime={addReviewDays(week, 6)}>{formatDay(addReviewDays(week, 6))}</time> · Berlin dates
      </p>
      {reading && <p role="status">Reading saved week…</p>}
      {saving && <p role="status">Saving weekly review…</p>}
      {error && <p role="alert">{error}{data && ' The last verified week is still shown.'}</p>}
      {notice && <p role="status">{notice}</p>}
      {data && <>
        <section className="weekly-review__section" aria-label="Saved weekly reviews">
          <h3 ref={statusHeading} tabIndex={-1}>Saved reviews</h3>
          {data.reviews.length === 0 && <p>No review saved for this week.</p>}
          {data.reviews.map((review, index) => <SavedReview key={review.operation_id} review={review} latest={index === 0}
            decisions={review.feedback ? data.interview_decisions?.[weeklyInterviewKey(review.feedback)] ?? [] : []}
            distinction={review.feedback ? disambiguateSession(review.feedback, interviews) : ''}
            workspaceFile={workspaceFile} onOpen={openEvidence} openingDisabled={saving} />)}
          {data.tracking && !editing && <button type="button" disabled={reading || !!error} onClick={() => {
            setDraft(newDraft())
            setEditing(true)
          }}>Write another review</button>}
        </section>
        <section className="weekly-review__section" aria-label="Interview feedback for this week">
          <h3>Interview feedback</h3>
          {!interviews.length && <p>No linked interviews for this week.</p>}
          {interviews.map(item => <InterviewEvidence key={item.event.event_id} item={item} workspaceFile={workspaceFile}
            distinction={disambiguateSession(item, interviews)} decisions={data.interview_decisions?.[weeklyInterviewKey(item)] ?? []}
            onOpen={openEvidence} openingDisabled={saving} />)}
        </section>
        {data.market && <WeeklyMarketActivity market={data.market} workspaceFile={workspaceFile}
          onOpenRecord={openRecord} openingDisabled={saving} />}
        <section className="weekly-review__section" aria-label="Next observation week">
          <h3>Next observation week</h3>
          {!data.tracking && <p>Start observation tracking in Market to set conditions here.</p>}
          {data.tracking && <>
            <p>Current conditions · {conditionName(data.tracking.settings.conditions)}</p>
            <p><a href={data.tracking.settings.source.url} target="_blank" rel="noreferrer">{data.tracking.settings.source.name}</a>
              {' · Observed '}<time dateTime={data.tracking.latest.observed_on}>{formatDay(data.tracking.latest.observed_on)}</time></p>
            <p className="weekly-review__muted">Saving applies the chosen conditions now to future observations.</p>
          </>}
          {draft && editing && nextConditions && <form aria-label="Save weekly review" onSubmit={event => { event.preventDefault(); void submit() }}>
            <fieldset disabled={saving || !!recovery}>
              <label>Review note<textarea ref={noteField} value={draft.note} maxLength={noteLimit * 2} required rows={4}
                aria-invalid={!!noteError} onChange={event => updateDraft({ ...draft, note: event.target.value })} /></label>
              {noteError && <p role="alert">{noteError}</p>}
              <label><span id={feedbackLabelId}>Interview feedback (optional)</span>
                <select aria-labelledby={feedbackLabelId} value={pickedFeedback ? draft.feedbackKey : feedbackChanged ? 'unavailable' : ''}
                  aria-describedby={feedbackChanged ? feedbackChangedId : undefined}
                  onChange={event => updateDraft({ ...draft, feedbackKey: event.target.value })}>
                  {feedbackChanged && <option value="unavailable" disabled>Previously selected feedback changed</option>}
                  <option value="">No interview feedback</option>
                  {data.interviews.map(item => <option key={feedbackKey(item)} value={feedbackKey(item)}>
                    {item.event.title} · {appointmentTime(item.event)}{item.event.cancelled && ' · Cancelled'}{disambiguateSession(item, data.interviews)}
                  </option>)}
                </select>
              </label>
              {feedbackChanged && <p role="alert" id={feedbackChangedId}>Choose the updated feedback or continue without it.</p>}
              <div className="weekly-review__conditions">
                <label><span id={regionLabelId}>Next-week region</span>
                  <select aria-labelledby={regionLabelId} value={nextConditions.region ?? ''}
                    onChange={event => editCondition('region', (event.target.value || null) as TrackingConditions['region'])}>
                    <option value="">All regions</option>
                    {Object.entries(regions).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                    <option value="unknown">Unknown region</option>
                  </select>
                </label>
                <label>Next-week role
                  <input type="text" maxLength={200} value={nextConditions.role ?? ''} placeholder="All roles"
                    onChange={event => editCondition('role', event.target.value || null)} />
                </label>
              </div>
              {currentConditions && conditionConflicts.map(field => {
                const label = field === 'role' ? 'role' : 'region'
                return <div key={field} className="weekly-review__evidence" aria-label={`Resolve next-week ${label}`}>
                  <p role="alert">The saved {label} changed to {conditionValue(field, currentConditions[field])} while you were editing.
                    Your draft says {conditionValue(field, nextConditions[field])}.</p>
                  <div className="weekly-review__actions">
                    <button type="button" onClick={() => editCondition(field, currentConditions[field], true)}>Use saved {label}</button>
                    <button type="button" onClick={() => editCondition(field, nextConditions[field], true)}>Keep my {label}</button>
                  </div>
                </div>
              })}
            </fieldset>
            <button type="submit" className="weekly-review__primary"
              disabled={reading || saving || !!error || (recovery ? !recovery.checked : feedbackChanged || conditionConflicts.length > 0)}>
              {recovery ? 'Retry same save' : 'Save review and apply conditions'}
            </button>
          </form>}
        </section>
      </>}
    </dialog>
    {evidence && <SearchResultViewer target={evidence.target}
      expectedCard={evidence.expectedCard}
      expectedInterviewApplication={evidence.interviewApplication}
      expectedWorkspaceFile={workspaceFile} closeLabel="Back to weekly review"
      onClose={closeEvidence} onOpenApplicationInHome={(applicationId, cardKey, file) => {
        if (!saving) close(() => onOpenApplication(applicationId, cardKey, file))
      }} />}
  </>
}
