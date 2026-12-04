import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { FormEvent, ReactNode, RefObject } from 'react'
import { IconBuilding, IconCalendarEvent, IconFileText, IconMail, IconPlus } from '@tabler/icons-react'
import { PostingCardDetails } from '../posting-card/details/PostingCardDetails'
import { formatCompensationEntry, visiblePostingText } from '../posting-card/details/PostingCardFormatters'
import { applicationMaterialsMatchRecord, materialVersion, prepareApplicationMaterials } from '../../home/applicationMaterials'
import type { ApplicationMaterialDraft } from '../../home/applicationMaterials'
import { applicationStatusLabels, formatApplicationStatus, isApplicationStatus } from '../../home/applicationStatuses'
import type { Language } from '../../firstVisitLanguage'
import { assessmentFitsApplicationDate, sameApplicationAssessment } from '../../home/api/applicationAssessment'
import {
  changeApplication, changeApplicationInWorkspace, completeTask, createApplication, createTask,
  getApplicationJobs, getApplicationMaterials, getApplicationStatusChangeReceipt, HomeApiError,
  HomeApplicationStatusConflictError, HomeAssessmentAfterApplicationError, localDate,
} from '../../home/api/home'
import type {
  ApplicationActivityIntent, ApplicationAssessment, ApplicationHistoryDateRange, ApplicationHistoryStatusFilter, ApplicationRecord, ApplicationStatus,
  CreateApplicationRequest, CreateTaskRequest, HomeApplicationHistoryReturn, HomeCardIntent, HomeOverview, ScheduleEvent, Task,
} from '../../home/types/home'
import type { PostingCard } from '../../postings/types/postingCard'
import type { MarketCardOrigin } from '../../market/observationCardOrigin'
import { getPostingCard, MissingPostingCardError, PostingCardEditWorkspaceError } from '../../postings/api/postings'
import {
  isCurrentPostingCardMissing, preferCurrentPostingCard, readCurrentPostingCards,
  rememberMissingPostingCard, subscribeCurrentPostingCards,
} from '../../postings/currentPostingCards'
import { savedJobDistinctions, savedJobIdentity } from '../../postings/savedJobIdentity'
import { useInformationHeight } from '../motion/useInformationHeight'
import { EventForm } from './HomeEventForm'
import type { EventEditor } from './HomeEventForm'
import { WriteFeedback } from './HomeRecordWriteFeedback'
import { ApplicationInterviews } from './ApplicationInterviews'
import { ApplicationAssessmentChoice, RecordedApplicationAssessment } from './HomeApplicationAssessment'
import type { ChosenAssessment } from './HomeApplicationAssessment'
import { ApplicationMaterialFields, RecordedApplicationMaterials } from './HomeApplicationMaterials'
import type { ApplicationMaterialInputs } from './HomeApplicationMaterials'
import { ApplicationMaterialVersionPicker } from './ApplicationMaterialVersionPicker'
import { creationId, useRecordWrite } from './useRecordWrite'
import type { HomeRecordsRefresh } from './useRecordWrite'
import { BriefDeadlineList, HomeBrief } from './HomeBrief'
import { useHomeRecordsCopy } from './homeRecordsCopy'
import { briefDeadlines } from '../../home/briefDeadlines'
import { formatDate, formatDateTime } from '../../presentation'
import type { BriefJob } from '../../home/types/home'
import './HomeRecords.css'

function jobTitle(card: PostingCard, fallback: string): string {
  return visiblePostingText(card.posting_alias) ?? visiblePostingText(card.posting.identity.position_title?.value) ?? fallback
}
function TaskForm({ today, refresh }: { today: string; refresh: HomeRecordsRefresh }) {
  const { t, language, copy } = useHomeRecordsCopy()
  const [title, setTitle] = useState('')
  const [due, setDue] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const focusAfterSave = useRef(false)
  const id = useRef<{ key: string; id: string } | null>(null)
  const write = useRecordWrite(refresh)
  useEffect(() => {
    if (!write.pending && focusAfterSave.current) {
      focusAfterSave.current = false
      input.current?.focus({ preventScroll: true })
    }
  }, [write.pending])
  function submit() {
    const fields = { title: title.trim(), due_on: due || null }
    const body: CreateTaskRequest = { ...fields, task_id: creationId(id, fields) }
    void write.run({ send: () => createTask(body), saved: () => {
      setTitle(''); setDue(''); id.current = null
      // Stay in the same inline form; focus must not scroll the list to a new row.
      focusAfterSave.current = true
    }, matches: data => [...data.today.tasks, ...data.today.completed_tasks, ...data.upcoming.tasks].some(t => t.task_id === body.task_id) })
  }
  return <form className="home-page__record-form home-page__task-form" aria-label={t('addTask')} onSubmit={e => { e.preventDefault(); submit() }}>
    <label>{copy('taskTitle')}<input ref={input} value={title} maxLength={200} required disabled={write.locked} onChange={e => setTitle(e.target.value)} placeholder={copy('nextTask')} /></label>
    <label>{copy('dueDate')} <span className="home-page__optional">{copy('optional')}</span><input type="date" value={due} disabled={write.locked} onChange={e => setDue(e.target.value)} aria-description={copy('todayIs', formatDate(today, language))} /></label>
    <button className="home-page__record-primary" disabled={write.pending || (write.uncertain && !write.checked)}>{write.pending ? copy('saving') : write.uncertain ? copy('retrySave') : t('addTask')}</button>
    <WriteFeedback write={write} />
  </form>
}

function TaskRow({ task, today, refresh }: { task: Task; today: string; refresh: HomeRecordsRefresh }) {
  const { t, language, copy } = useHomeRecordsCopy()
  const write = useRecordWrite(refresh)
  const overdue = task.due_on !== null && task.due_on < today
  return <li className="home-page__task-row" data-home-record={`task:${task.task_id}`}>
    <div className="home-page__row-copy"><strong>{task.title}</strong>{task.due_on ?
      <time dateTime={task.due_on} className={overdue ? 'home-page__overdue' : undefined}>
        {overdue ? `${t('overdue')} · ` : `${t('due')} `}{formatDate(task.due_on, language)}
      </time> : <span>{t('noDue')}</span>}<WriteFeedback write={write} /></div>
    <button className="home-page__record-action" type="button" disabled={write.pending || (write.uncertain && !write.checked)} onClick={() => void write.run({
      send: () => completeTask(task.task_id), saved: () => {},
      matches: data => data.today.completed_tasks.some(t => t.task_id === task.task_id),
    })} aria-label={copy('completeTask', task.title)}>{write.pending ? copy('saving') : write.uncertain ? copy('retrySave') : copy('complete')}</button>
  </li>
}

type ApplicationEditor = { kind: 'choose'; cardKey: string } | { kind: 'fixed'; card: PostingCard }

const emptyMaterialDraft: ApplicationMaterialDraft = {
  cvVersion: '', coverLetterVersion: '', cvText: '', coverLetterText: '',
}

function foldMaterialVersion(value: string) {
  return value.normalize('NFC').toLowerCase().replaceAll('ß', 'ss')
}

const applicationHistoryRanges = [30, 90] as const
const applicationStatuses = Object.keys(applicationStatusLabels).filter(isApplicationStatus)

function statusInRow(status: ApplicationStatus, language: Language) {
  const label = formatApplicationStatus(status, language)
  return language === 'en' ? label.toLowerCase() : label
}

function applicationHistoryStart(today: string, range: ApplicationHistoryDateRange) {
  if (range === 'all') return null
  const start = new Date(`${today}T12:00:00`)
  start.setDate(start.getDate() - range + 1)
  return localDate(start)
}

function ApplicationForm({ jobs = [], editor, today, refresh, close, confirmedRecord, onAlreadyRecorded,
  materialSources, materialDrafts, updateMaterialDraft, workspaceFile }: {
  jobs?: PostingCard[]; editor: ApplicationEditor; today: string; refresh: HomeRecordsRefresh; close: (draftCardKey?: string) => void
  confirmedRecord?: ApplicationRecord; onAlreadyRecorded?: (card: PostingCard, record: ApplicationRecord) => void
  materialSources: HomeOverview['applications']
  materialDrafts: ReadonlyMap<string, ApplicationMaterialDraft>
  updateMaterialDraft: (cardKey: string, changes: Partial<ApplicationMaterialDraft>) => void
  workspaceFile?: string
}) {
  const { language, copy } = useHomeRecordsCopy()
  const fixedJob = editor.kind === 'fixed' ? editor.card : null
  const [key, setKey] = useState(editor.kind === 'fixed' ? editor.card.card_key : editor.cardKey)
  const [date, setDate] = useState(fixedJob ? '' : today)
  const materialDraft = materialDrafts.get(key) ?? emptyMaterialDraft
  const [validateMaterials, setValidateMaterials] = useState(false)
  const materialInputs: ApplicationMaterialInputs = {
    disclosure: useRef<HTMLDetailsElement>(null),
    cvVersion: useRef<HTMLInputElement>(null),
    coverLetterVersion: useRef<HTMLInputElement>(null),
    cvText: useRef<HTMLTextAreaElement>(null),
    coverLetterText: useRef<HTMLTextAreaElement>(null),
  }
  const materials = prepareApplicationMaterials(materialDraft)
  const [assessment, setAssessment] = useState<ChosenAssessment | null>(null)
  const [rejection, setRejection] = useState<{ date: string; assessment: ApplicationAssessment } | null>(null)
  const dateInput = useRef<HTMLInputElement>(null)
  const dateTextId = useId()
  const dateText = formatDate(date, language)
  const id = useRef<{ key: string; id: string } | null>(null)
  const write = useRecordWrite(refresh)
  const unavailable = !workspaceFile && key !== '' && isCurrentPostingCardMissing(key)
  const selectedJob = unavailable ? undefined : fixedJob ?? jobs.find(card => card.card_key === key)
  // A checked retry replays the original request even if its Card has since disappeared.
  const checkedRetry = write.uncertain && write.checked
  const distinctions = savedJobDistinctions(jobs)
  const workplace = visiblePostingText(selectedJob?.posting.work_conditions.primary_address?.value)
  const externalJobId = visiblePostingText(selectedJob?.posting.identity.external_job_id?.value)
  const rejectedAssessment = rejection?.date === date ? rejection.assessment : null
  const attachedRejected = assessment !== null && sameApplicationAssessment(assessment, rejectedAssessment)
  const attachedTooLate = assessment !== null && !assessmentFitsApplicationDate(assessment, date)

  function updateMaterials(changes: Partial<ApplicationMaterialDraft>) {
    if (selectedJob) updateMaterialDraft(selectedJob.card_key, changes)
  }

  function changeAssessment(next: ChosenAssessment | null) {
    if (attachedRejected && !sameApplicationAssessment(next, assessment)) write.clearFeedback()
    setAssessment(next)
  }

  function changeDate(next: string) {
    if (attachedRejected && next !== date) write.clearFeedback()
    setDate(next)
  }
  useLayoutEffect(() => {
    if (fixedJob && document.activeElement === document.body) dateInput.current?.focus()
  }, [fixedJob])
  useLayoutEffect(() => {
    if (fixedJob && confirmedRecord && confirmedRecord.application_id !== id.current?.id && !write.pending) {
      onAlreadyRecorded?.(fixedJob, confirmedRecord)
    }
  }, [confirmedRecord, fixedJob, onAlreadyRecorded, write.pending])
  function submit() {
    if ((!selectedJob && !checkedRetry) || !date || attachedTooLate || attachedRejected) return
    if (confirmedRecord && confirmedRecord.application_id !== id.current?.id) return
    const invalidField = (Object.keys(materials.errors) as Array<keyof ApplicationMaterialDraft>)[0]
    if (invalidField !== undefined) {
      setValidateMaterials(true)
      if ((invalidField === 'cvText' || invalidField === 'coverLetterText') && materialInputs.disclosure.current) {
        materialInputs.disclosure.current.open = true
      }
      materialInputs[invalidField].current?.focus()
      return
    }
    const { cvVersion: cv, coverLetterVersion: coverLetter, cvText, coverLetterText } = materials
    const hasTexts = cvText !== null || coverLetterText !== null
    const fields = {
      card_key: key,
      applied_on: date,
      ...(cv ? { cv_version: cv } : {}),
      ...(coverLetter ? { cover_letter_version: coverLetter } : {}),
      ...(cvText !== null ? { cv_text: cvText } : {}),
      ...(coverLetterText !== null ? { cover_letter_text: coverLetterText } : {}),
      ...(assessment ? { assessment: { match_id: assessment.match_id, revision: assessment.revision } } : {}),
    }
    const body: CreateApplicationRequest = { ...fields, application_id: creationId(id, fields) }
    function matchesCreation(record: ApplicationRecord) {
      return record.application_id === body.application_id && record.card_key === body.card_key
        && record.applied_on === body.applied_on && (record.cv_version ?? null) === cv
        && (record.cover_letter_version ?? null) === coverLetter
        && (record.has_cv_text === true) === (cvText !== null)
        && (record.has_cover_letter_text === true) === (coverLetterText !== null)
        && sameApplicationAssessment(record.assessment, body.assessment)
    }
    void write.run({
      send: async () => {
        const receipt = await createApplication(body, workspaceFile)
        if (!matchesCreation(receipt)) {
          throw new HomeApiError('Save could not be confirmed. Refresh to check saved records before retrying.', true)
        }
        return receipt
      },
      saved: () => close(body.card_key),
      onRejected: error => {
        if (error instanceof HomeAssessmentAfterApplicationError && body.assessment) {
          setRejection({ date: body.applied_on, assessment: body.assessment })
        }
      },
      matches: async data => {
        const recorded = data.applications.find(({ record }) => record.application_id === body.application_id)?.record
        if (!recorded) return false
        if (!hasTexts) return matchesCreation(recorded)
        if (!matchesCreation(recorded)) throw new Error('The record could not be verified.')
        const saved = await getApplicationMaterials(recorded.application_id, undefined, workspaceFile)
        if (!applicationMaterialsMatchRecord(saved, recorded) ||
          saved.cv_text !== cvText || saved.cover_letter_text !== coverLetterText) {
          throw new Error('The saved material text could not be verified.')
        }
        return true
      },
    })
  }
  return <form className="home-page__record-form home-page__application-form" aria-label={copy('recordApplication')} onSubmit={e => { e.preventDefault(); submit() }}>
    <p>{copy('recordApplicationHelp')}</p>
    <fieldset disabled={write.locked}>
      {!fixedJob && <label>{copy('job')}<select value={key} required autoFocus aria-describedby={selectedJob ? 'home-selected-job' : undefined} onChange={e => {
        setKey(e.target.value)
        setValidateMaterials(false)
        changeAssessment(null)
      }}><option value="">{copy('chooseSavedJob')}</option>{jobs.map(card => <option key={card.card_key} value={card.card_key}>
        {[jobTitle(card, copy('untitledJob')), savedJobIdentity(card).company, distinctions.get(card.card_key)].filter(Boolean).join(' · ')}
      </option>)}</select></label>}
      <div className="home-page__application-date">
        <label>{copy('applicationDate')}<input ref={dateInput} type="date" value={date} required
          aria-describedby={[fixedJob && selectedJob && 'home-selected-job', dateText && dateTextId].filter(Boolean).join(' ') || undefined}
          onChange={e => changeDate(e.target.value)} /></label>
        {dateText && <small id={dateTextId}><time dateTime={date}>{dateText}</time></small>}
      </div>
      {selectedJob && <p className="home-page__selected-job" id="home-selected-job" aria-live="polite">
        {copy('selectedJob')}: <strong>{jobTitle(selectedJob, copy('untitledJob'))}</strong> · {visiblePostingText(selectedJob.posting.identity.company_name?.value) ?? copy('companyUnknown')}
        {' · '}{copy('workplace')}: {workplace ?? copy('workplaceUnknown')}
        {externalJobId && ` · ${copy('jobId')}: ${externalJobId}`}
      </p>}
      {selectedJob && <ApplicationMaterialFields key={selectedJob.card_key} draft={materialDraft}
        errors={validateMaterials ? materials.errors : {}} inputs={materialInputs}
        onChange={(field, value) => updateMaterials({ [field]: value })} />}
      {selectedJob && <ApplicationMaterialVersionPicker key={`saved-materials:${selectedJob.card_key}`} sources={materialSources}
        draft={materialDraft} workspaceFile={workspaceFile} onUse={(changes, field) => {
          updateMaterials(changes)
          materialInputs[field].current?.focus()
        }} />}
    </fieldset>
    {unavailable && <p role="alert">{copy('jobUnavailable')}</p>}
    {selectedJob && <ApplicationAssessmentChoice key={key} cardKey={key} appliedOn={date} chosen={assessment}
      rejected={rejectedAssessment} disabled={write.locked} onChoose={changeAssessment} workspaceFile={workspaceFile} />}
    {(attachedTooLate || attachedRejected) && !(attachedRejected && write.error) && <p role="alert" className="posting-match__error">
      {copy('assessmentAfterDate')}
    </p>}
    <div className="home-page__record-actions">
      <button className="home-page__record-primary" disabled={(unavailable && !checkedRetry) || attachedTooLate || attachedRejected ||
        write.pending || (write.uncertain && !write.checked)}>
        {write.pending ? copy('saving') : write.uncertain ? copy('retrySave') : copy('recordApplication')}
      </button>
      <button type="button" className="home-page__record-action" disabled={write.locked} onClick={() => close(selectedJob?.card_key)}>{copy('cancel')}</button>
    </div>
    <WriteFeedback write={write} />
  </form>
}

type LinkedJobRead = { sourceKey: string; cardKey: string; error?: string }
type CardOpener = { trigger: HTMLButtonElement; sourceKey?: string }
type OpenedJob = { card: PostingCard; opener: CardOpener }

function canUseCardOpener({ trigger, sourceKey }: CardOpener) {
  return trigger.isConnected && trigger.closest('details:not([open])') === null &&
    trigger.closest('[hidden]') === null &&
    (sourceKey === undefined || trigger.dataset.jobSource === sourceKey)
}

type SavedApplicationStatus = Pick<ApplicationRecord, 'status' | 'updated_at'>
type ApplicationStatusReceipt = { previous: ApplicationRecord; saved: SavedApplicationStatus; workspaceFile?: string }

function isLaterStatusRevision(next: string, previous: string) {
  const nextTime = Date.parse(next)
  const previousTime = Date.parse(previous)
  if (nextTime !== previousTime) return nextTime > previousTime
  // The API retains microseconds, which Date.parse drops.
  const fractionalSecond = (value: string) =>
    (value.match(/\.(\d+)(?:Z|[+-]\d{2}:\d{2})?$/i)?.[1] ?? '').padEnd(6, '0')
  return fractionalSecond(next) > fractionalSecond(previous)
}

function appliesStatusReceipt(receipt: ApplicationStatusReceipt | undefined, record: ApplicationRecord, workspaceFile?: string) {
  if (!receipt || receipt.workspaceFile !== workspaceFile || receipt.previous.card_key !== record.card_key) return false
  // Only a verified file can relate records from different overview responses.
  return receipt.previous === record || (workspaceFile !== undefined && isLaterStatusRevision(receipt.saved.updated_at, record.updated_at))
}

function ApplicationRow({ record, title, saved, refresh, linkedJobAction, interviewRefreshToken, interviewNotice,
  onScheduleInterview, hidden, onViewActivity, activityActionRef, returnTitleRef, hiddenFocusTarget, onStatusConfirmed, workspaceFile }: {
  record: ApplicationRecord; title: string; refresh: HomeRecordsRefresh; linkedJobAction: ReactNode; hidden: boolean
  interviewRefreshToken: number
  interviewNotice?: string
  onScheduleInterview?: (trigger: HTMLButtonElement) => void
  saved: SavedApplicationStatus
  onViewActivity: () => void
  activityActionRef?: RefObject<HTMLButtonElement | null>
  returnTitleRef?: RefObject<HTMLElement | null>
  hiddenFocusTarget: RefObject<HTMLSelectElement | null>
  onStatusConfirmed: (receipt: ApplicationStatusReceipt) => void
  workspaceFile?: string
}) {
  const { language, copy } = useHomeRecordsCopy()
  const [draft, setDraft] = useState<{ initial: ApplicationStatus; status: ApplicationStatus; updatedAt: string } | null>(null)
  const [needsStatusReload, setNeedsStatusReload] = useState(false)
  const [reloadingStatus, setReloadingStatus] = useState(false)
  const [statusReloadNotice, setStatusReloadNotice] = useState<ApplicationStatus | 'failed' | null>(null)
  const latestRecord = useRef(record)
  const action = useRef<HTMLButtonElement>(null)
  const row = useRef<HTMLLIElement>(null)
  const localTitleTarget = useRef<HTMLElement>(null)
  const titleTarget = returnTitleRef ?? localTitleTarget
  const editor = useRef<HTMLFormElement>(null)
  const returnFocus = useRef(false)
  const titleId = useId()
  const changeId = useRef<{ key: string; id: string } | null>(null)
  const write = useRecordWrite<SavedApplicationStatus>(refresh)
  const isEditing = draft !== null
  const savedStatus = saved.status
  const cvVersion = visiblePostingText(record.cv_version)
  const coverLetterVersion = visiblePostingText(record.cover_letter_version)

  useLayoutEffect(() => { latestRecord.current = record }, [record])
  useLayoutEffect(() => {
    if (!row.current || row.current.hidden === hidden) return
    const focused = document.activeElement
    // A confirmed save can close the focused editor in the same render that hides its row.
    if (hidden && (row.current.contains(focused) || (returnFocus.current && focused === document.body))) {
      returnFocus.current = false
      hiddenFocusTarget.current?.focus()
    }
    row.current.hidden = hidden
  }, [hidden, hiddenFocusTarget])
  useEffect(() => {
    if (!isEditing && !write.pending && returnFocus.current) {
      returnFocus.current = false
      if (document.activeElement === document.body) action.current?.focus({ preventScroll: true })
    }
  }, [isEditing, write.pending])

  function handleChangeStatus() {
    write.clearFeedback()
    setDraft({ initial: savedStatus, status: savedStatus, updatedAt: saved.updated_at })
  }

  function closeEditor(restoreFocus = editor.current?.contains(document.activeElement) ?? false) {
    returnFocus.current = restoreFocus
    setDraft(null)
    setNeedsStatusReload(false)
    setStatusReloadNotice(null)
    changeId.current = null
  }

  function handleCancel() {
    write.clearFeedback()
    closeEditor(true)
  }

  function focusEditor() {
    editor.current?.focus({ preventScroll: true })
  }

  async function reloadSavedStatus() {
    if (reloadingStatus) return
    focusEditor()
    setReloadingStatus(true)
    setStatusReloadNotice(null)
    const { generation, result } = refresh.start()
    try {
      const updated = (await result).applications.find(({ record: saved }) =>
        saved.application_id === record.application_id && saved.card_key === record.card_key)?.record
      if (!refresh.isCurrent(generation) || !updated) throw new Error('Could not verify the saved application status.')
      write.clearFeedback()
      changeId.current = null
      setDraft(current => current && { ...current, initial: updated.status, updatedAt: updated.updated_at })
      setNeedsStatusReload(false)
      setStatusReloadNotice(updated.status)
    } catch {
      setStatusReloadNotice('failed')
    } finally {
      setReloadingStatus(false)
    }
  }

  const canSave = draft !== null && !write.pending && !needsStatusReload && (write.uncertain
    ? write.checked
    : draft.status !== draft.initial && draft.status !== savedStatus)

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSave) return

    focusEditor()
    const applicationId = record.application_id
    const requestedStatus = draft.status
    if (workspaceFile) {
      const fields = { expected_updated_at: draft.updatedAt, status: requestedStatus }
      const operation = { ...fields, change_id: creationId(changeId, fields) }
      void write.run({
        send: async () => {
          const receipt = await changeApplicationInWorkspace(applicationId, record.card_key, operation, workspaceFile)
          return { status: receipt.status, updated_at: receipt.occurred_at }
        },
        readReceipt: async () => {
          const receipt = await getApplicationStatusChangeReceipt(applicationId, record.card_key, operation, workspaceFile)
          return receipt && { status: receipt.status, updated_at: receipt.occurred_at }
        },
        saved: result => {
          const currentRecord = latestRecord.current
          if (result && isLaterStatusRevision(result.updated_at, currentRecord.updated_at)) {
            onStatusConfirmed({ previous: currentRecord, saved: result, workspaceFile })
          }
          closeEditor()
        },
        matches: () => false,
        onRejected: error => {
          if (error instanceof HomeApplicationStatusConflictError) {
            setNeedsStatusReload(true)
            setStatusReloadNotice(null)
          }
        },
      })
      return
    }
    void write.run({
      send: async () => {
        const result = await changeApplication(applicationId, requestedStatus)
        if (result.application_id !== applicationId || result.status !== requestedStatus) {
          throw new HomeApiError('Save response did not confirm this application status. Refresh to check saved records before retrying.', true)
        }
        return result
      },
      saved: result => {
        const currentRecord = latestRecord.current
        if (result && (currentRecord === record || isLaterStatusRevision(result.updated_at, currentRecord.updated_at))) {
          onStatusConfirmed({ previous: currentRecord, saved: result })
        }
        closeEditor()
      },
      matches: data => data.applications.some(({ record: saved }) => saved.application_id === applicationId && saved.status === requestedStatus),
    })
  }

  return <li ref={row} data-home-record={`application:${record.application_id}`}>
    <div className="home-page__application-row-summary">
      <span className="home-page__application-row-copy">
        <strong ref={titleTarget} className="home-page__application-row-title" id={titleId} tabIndex={-1}>{title}</strong>
        {' · '}{statusInRow(savedStatus, language)} · <time dateTime={record.applied_on}>{formatDate(record.applied_on, language)}</time>
        {cvVersion && <small className="home-page__application-material">{copy('cvVersion', cvVersion)}</small>}
        {coverLetterVersion && <small className="home-page__application-material">{copy('coverVersion', coverLetterVersion)}</small>}
      </span>
      <div className="home-page__record-actions">
        {linkedJobAction}
        <button ref={activityActionRef} type="button" className="home-page__record-action home-page__record-action--activity" aria-describedby={titleId}
          onClick={onViewActivity} disabled={isEditing || write.pending}>{copy('viewApplicationActivity')}</button>
        {!isEditing && <button ref={action} type="button" className="home-page__record-action" aria-describedby={titleId}
          onClick={handleChangeStatus} disabled={write.pending}>{copy('changeStatus')}</button>}
      </div>
    </div>
    {isEditing && <form ref={editor} tabIndex={-1} className="home-page__record-form home-page__application-status-form"
      aria-label={copy('changeApplicationStatus')} aria-describedby={titleId} onSubmit={handleSubmit}>
      <label>{copy('status')}<select autoFocus value={draft.status} disabled={write.locked || reloadingStatus}
        onChange={event => setDraft({ ...draft, status: event.target.value as ApplicationStatus })}>
        {applicationStatuses.map(status => <option key={status} value={status}>{formatApplicationStatus(status, language)}</option>)}
      </select></label>
      {statusReloadNotice === 'failed' ? <p role="alert">{copy('statusReloadFailed')}</p>
        : statusReloadNotice && <p role="status">{copy('statusReloaded', formatApplicationStatus(statusReloadNotice, language))}</p>}
      <div className="home-page__record-actions">
        {needsStatusReload && <button type="button" className="home-page__record-action" disabled={reloadingStatus || write.locked}
          onClick={() => void reloadSavedStatus()}>{copy(reloadingStatus ? 'reloadingSavedStatus' : 'reloadSavedStatus')}</button>}
        <button className="home-page__record-primary" disabled={!canSave}>{copy(write.pending ? 'saving' : write.uncertain ? 'retrySave' : 'saveStatus')}</button>
        <button type="button" className="home-page__record-action" onClick={handleCancel} disabled={write.locked || reloadingStatus}>{copy('cancel')}</button>
      </div>
    </form>}
    <WriteFeedback write={write} onCheckStart={focusEditor} />
    {(record.has_cv_text || record.has_cover_letter_text) &&
      <RecordedApplicationMaterials record={record} titleId={titleId} workspaceFile={workspaceFile} />}
    {record.assessment && <RecordedApplicationAssessment key={`${record.assessment.match_id}:${record.assessment.revision}`}
      applicationId={record.application_id} cardKey={record.card_key} appliedOn={record.applied_on}
      assessment={record.assessment} titleId={titleId} workspaceFile={workspaceFile} />}
    <ApplicationInterviews key={workspaceFile ?? ''} applicationId={record.application_id} refreshToken={interviewRefreshToken}
      workspaceFile={workspaceFile}
      notice={interviewNotice} onSchedule={onScheduleInterview} onReturnToApplication={() => titleTarget.current?.focus()} />
  </li>
}

export function HomeRecords({ data, today, refresh, overviewStatus, homeIntent, onViewApplicationActivity, applicationHistoryReturn,
  onOpenMarketObservation, overviewWorkspaceFile, briefActions }: {
  data: HomeOverview; today: string; refresh: HomeRecordsRefresh; homeIntent?: HomeCardIntent
  overviewStatus: 'loading' | 'failed' | 'ready'
  onViewApplicationActivity: (intent: ApplicationActivityIntent) => void
  applicationHistoryReturn?: HomeApplicationHistoryReturn
  onOpenMarketObservation?: (origin: MarketCardOrigin) => void
  overviewWorkspaceFile?: string
  briefActions?: ReactNode
}) {
  const workspaceFile = homeIntent?.workspaceFile ?? applicationHistoryReturn?.workspaceFile ?? overviewWorkspaceFile
  const { t, language, copy } = useHomeRecordsCopy()
  const count = new Intl.NumberFormat(language)
  const taskCount = data.today.tasks.length
  const taskNoun = new Intl.PluralRules(language).select(taskCount) === 'one' ? t('taskOne') : t('taskMany')
  const currentCards = useSyncExternalStore(subscribeCurrentPostingCards, readCurrentPostingCards)
  const [eventEditor, setEventEditor] = useState<EventEditor | null>(() =>
    homeIntent?.kind === 'follow-up' ? { kind: 'create', initialJob: homeIntent.card } : null)
  const [eventReturn, setEventReturn] = useState<{ eventId: string; saved: boolean; fromToday: boolean } | null>(null)
  const [interviewRefresh, setInterviewRefresh] = useState<Record<string, number>>({})
  const [changedInterviewApplication, setChangedInterviewApplication] = useState<string | null>(null)
  const [changedStandaloneInterview, setChangedStandaloneInterview] = useState<ScheduleEvent | null>(null)
  const initialEventJobKey = eventEditor?.kind === 'create' ? eventEditor.interview?.cardKey ?? eventEditor.initialJob?.card_key : undefined
  const unavailableEventJobKey = data.applications.find(({ record, card_missing }) =>
    card_missing && record.card_key === initialEventJobKey)?.record.card_key
  const applicationJob = homeIntent?.kind === 'application' ? homeIntent.card : null
  const [alreadyRecorded, setAlreadyRecorded] = useState(() => applicationJob && data.applications.some(({ record }) => record.card_key === applicationJob.card_key)
    ? applicationJob : null)
  const [applicationEditor, setApplicationEditor] = useState<ApplicationEditor | null>(() =>
    applicationJob && !alreadyRecorded ? { kind: 'fixed', card: applicationJob } : null)
  const [materialDrafts, setMaterialDrafts] = useState(() => new Map<string, ApplicationMaterialDraft>())
  const [jobs, setJobs] = useState<PostingCard[] | null>(null)
  const currentJobs = jobs?.filter(card => !isCurrentPostingCardMissing(card.card_key, workspaceFile))
    .map(card => preferCurrentPostingCard(card, currentCards.get(card.card_key), workspaceFile))
  const availableRecentJobs = data.recent_jobs
    .filter(({ card }) => !isCurrentPostingCardMissing(card.card_key, workspaceFile))
    .map(({ card, application }) => ({ card: preferCurrentPostingCard(card, currentCards.get(card.card_key), workspaceFile), application }))
  const [jobsError, setJobsError] = useState(false)
  const [jobsLoading, setJobsLoading] = useState(false)
  const [openedJob, setOpenedJob] = useState<OpenedJob | null>(null)
  const [linkedJobRead, setLinkedJobRead] = useState<LinkedJobRead | null>(null)
  const [applicationVersionFilter, setApplicationVersionFilter] = useState(applicationHistoryReturn?.versionFilter ?? '')
  const [applicationDateRange, setApplicationDateRange] = useState<ApplicationHistoryDateRange>(applicationHistoryReturn?.dateRange ?? 'all')
  const [applicationStatusFilter, setApplicationStatusFilter] = useState<ApplicationHistoryStatusFilter>(applicationHistoryReturn?.statusFilter ?? 'all')
  const [statusReceipts, setStatusReceipts] = useState(() => new Map<string, ApplicationStatusReceipt>())
  const pendingLinkedJob = useRef<(LinkedJobRead & { controller: AbortController }) | null>(null)
  const cardReturnFrame = useRef<number | null>(null)
  const active = useRef(false)
  const jobsGuard = useRef(false)
  const applicationHeading = useRef<HTMLHeadingElement>(null)
  const wasApplicationEditorOpen = useRef(false)
  const applicationHistory = useRef<HTMLDetailsElement>(null)
  const applicationHistorySummary = useRef<HTMLElement>(null)
  const applicationHistoryList = useRef<HTMLUListElement>(null)
  const applicationDateRangeInput = useRef<HTMLSelectElement>(null)
  const applicationStatusInput = useRef<HTMLSelectElement>(null)
  const applicationVersionFilterInput = useRef<HTMLInputElement>(null)
  const returnedApplicationAction = useRef<HTMLButtonElement>(null)
  const returnedApplicationTitle = useRef<HTMLElement>(null)
  const handledApplicationHistoryReturn = useRef<HomeApplicationHistoryReturn>(undefined)
  const originalApplicationUnavailable = useRef<HTMLParagraphElement>(null)
  const eventHeading = useRef<HTMLHeadingElement>(null)
  const schedule = useRef<HTMLDivElement>(null)
  const canPlanApplicationFollowUp = eventEditor === null && openedJob !== null && data.applications.some(({ record, card_missing }) =>
    !card_missing && openedJob.card.card_key === record.card_key && openedJob.opener.sourceKey === `application:${record.application_id}`)
  const confirmedApplication = applicationEditor?.kind === 'fixed'
    ? data.applications.find(({ record }) => record.card_key === applicationEditor.card.card_key)?.record
    : undefined
  const currentApplicationEditor = applicationEditor?.kind === 'fixed'
    ? { ...applicationEditor, card: preferCurrentPostingCard(applicationEditor.card, currentCards.get(applicationEditor.card.card_key), workspaceFile) }
    : applicationEditor
  const filterValue = materialVersion(applicationVersionFilter)
  const versionQuery = filterValue ? foldMaterialVersion(filterValue) : null
  const historyStart = applicationHistoryStart(today, applicationDateRange)
  function matchesVersion(record: ApplicationRecord) {
    return !versionQuery || [record.cv_version, record.cover_letter_version].some(version => version && foldMaterialVersion(version).includes(versionQuery))
  }
  function matchesDate(record: ApplicationRecord) {
    return !historyStart || (record.applied_on >= historyStart && record.applied_on <= today)
  }
  function savedApplicationStatus(record: ApplicationRecord): SavedApplicationStatus {
    const receipt = statusReceipts.get(record.application_id)
    return receipt && appliesStatusReceipt(receipt, record, workspaceFile) ? receipt.saved : record
  }
  function matchesStatus(status: ApplicationStatus) {
    return applicationStatusFilter === 'all' || status === applicationStatusFilter
  }
  const filterCount = [versionQuery, historyStart, applicationStatusFilter !== 'all'].filter(Boolean).length
  const matchingApplications = filterCount ? new Set(data.applications.filter(({ record }) =>
    matchesVersion(record) && matchesDate(record) && matchesStatus(savedApplicationStatus(record).status)).map(({ record }) => record.application_id)) : null
  const returnedApplications = applicationHistoryReturn
    ? data.applications.filter(({ record }) => record.application_id === applicationHistoryReturn.applicationId) : []
  const searchCardKey = applicationHistoryReturn?.expectedCardKey
  const returnedApplication = returnedApplications.length === 1 &&
    (!searchCardKey || returnedApplications[0].record.card_key === searchCardKey)
    ? returnedApplications[0].record : undefined
  const returnedApplicationId = returnedApplication?.application_id
  const returnedApplicationFiltered = !!returnedApplicationId && !!matchingApplications && !matchingApplications.has(returnedApplicationId)
  const unavailableSearchApplication = !!searchCardKey && !returnedApplication
  const hasApplications = data.applications.length > 0
  const noMatchingApplications = matchingApplications?.size === 0
  const emptyFilterMessage = copy(filterCount > 1 ? 'noMatchingApplications'
    : applicationStatusFilter !== 'all' ? 'noApplicationsWithStatus'
    : historyStart ? 'noApplicationsInRange' : 'noApplicationsWithVersion')
  const showApplicationVersionFilter = applicationVersionFilter !== '' || data.applications.some(({ record }) =>
    visiblePostingText(record.cv_version) || visiblePostingText(record.cover_letter_version))
  function handleApplicationStatusConfirmed(receipt: ApplicationStatusReceipt) {
    setStatusReceipts(current => new Map(current).set(receipt.previous.application_id, receipt))
  }
  useEffect(() => {
    setStatusReceipts(current => {
      if (current.size === 0) return current
      const remaining = new Map<string, ApplicationStatusReceipt>()
      for (const { record } of data.applications) {
        const receipt = current.get(record.application_id)
        if (receipt && appliesStatusReceipt(receipt, record, workspaceFile)) remaining.set(record.application_id, receipt)
      }
      return remaining.size === current.size ? current : remaining
    })
  }, [data.applications, workspaceFile])
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      pendingLinkedJob.current?.controller.abort()
      if (cardReturnFrame.current !== null) cancelAnimationFrame(cardReturnFrame.current)
    }
  }, [])
  useLayoutEffect(() => {
    if (applicationHistoryList.current) applicationHistoryList.current.hidden = noMatchingApplications
  }, [hasApplications, noMatchingApplications])
  useLayoutEffect(() => {
    if (!applicationHistoryReturn || handledApplicationHistoryReturn.current === applicationHistoryReturn) return
    if (searchCardKey && returnedApplicationFiltered) {
      setApplicationVersionFilter(applicationHistoryReturn.versionFilter)
      setApplicationDateRange(applicationHistoryReturn.dateRange)
      setApplicationStatusFilter(applicationHistoryReturn.statusFilter)
      return
    }
    handledApplicationHistoryReturn.current = applicationHistoryReturn
    if (unavailableSearchApplication) {
      if (document.activeElement === document.body) originalApplicationUnavailable.current?.focus()
      return
    }
    const history = applicationHistory.current
    if (history) history.open = true
    if (document.activeElement !== document.body) return
    const action = returnedApplicationAction.current
    const target = action && !action.disabled ? action : returnedApplicationTitle.current
    if (target && target.closest('[hidden]') === null) target.focus()
    else (applicationHistorySummary.current ?? applicationHeading.current)?.focus()
  }, [applicationHistoryReturn, returnedApplicationFiltered, searchCardKey, unavailableSearchApplication])
  useLayoutEffect(() => {
    if (!alreadyRecorded) return
    const history = applicationHistory.current
    if (history) history.open = true
    if (document.activeElement === document.body) applicationHeading.current?.focus()
  }, [alreadyRecorded])
  useLayoutEffect(() => {
    const editorOpen = applicationEditor !== null
    const editorClosed = wasApplicationEditorOpen.current && !editorOpen
    wasApplicationEditorOpen.current = editorOpen
    if (editorClosed && document.activeElement === document.body) {
      applicationHeading.current?.focus({ preventScroll: true })
    }
  }, [applicationEditor])
  async function openApplication(key: string) {
    if (jobsGuard.current) return
    setApplicationEditor({ kind: 'choose', cardKey: key })
    setJobsError(false)
    setJobsLoading(true)
    jobsGuard.current = true
    try { const cards = await getApplicationJobs(workspaceFile); if (active.current) setJobs(cards) } catch {
      if (active.current) { setJobs(null); setJobsError(true) }
    } finally { jobsGuard.current = false; if (active.current) setJobsLoading(false) }
  }
  function updateMaterialDraft(cardKey: string, changes: Partial<ApplicationMaterialDraft>) {
    setMaterialDrafts(current => new Map(current).set(cardKey, {
      ...(current.get(cardKey) ?? emptyMaterialDraft), ...changes,
    }))
  }
  function closeApplication(draftCardKey?: string) {
    if (draftCardKey !== undefined) {
      setMaterialDrafts(current => {
        if (!current.has(draftCardKey)) return current
        const remaining = new Map(current)
        remaining.delete(draftCardKey)
        return remaining
      })
    }
    setApplicationEditor(null)
  }
  function showRecordedApplication(card: PostingCard, record: ApplicationRecord) {
    if (!matchesVersion(record)) handleApplicationVersionFilter('')
    if (!matchesDate(record)) handleApplicationDateRange('all')
    if (!matchesStatus(savedApplicationStatus(record).status)) handleApplicationStatusFilter('all')
    setAlreadyRecorded(card)
    setApplicationEditor(null)
  }
  function closeEvent(saved = false, laterChange?: ScheduleEvent) {
    if (cardReturnFrame.current !== null) {
      cancelAnimationFrame(cardReturnFrame.current)
      cardReturnFrame.current = null
    }
    const interview = eventEditor?.kind === 'create' ? eventEditor.interview : undefined
    const applicationId = interview?.applicationId ?? (eventEditor?.kind === 'adjust' ? eventEditor.event.application_id : undefined)
    if (saved && applicationId) setInterviewRefresh(current => ({ ...current, [applicationId]: (current[applicationId] ?? 0) + 1 }))
    if (laterChange && applicationId) setChangedInterviewApplication(applicationId)
    if (eventEditor?.kind === 'create' && !interview) setChangedStandaloneInterview(laterChange ?? null)
    setEventEditor(null)
    if (eventEditor?.kind === 'adjust' && (eventEditor.fromToday || (workspaceFile && eventEditor.event.application_id))) {
      setEventReturn({ eventId: eventEditor.event.event_id, saved, fromToday: eventEditor.fromToday === true })
      return
    }
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return
      const trigger = interview?.trigger
      if (trigger?.isConnected && !trigger.closest('[hidden]')) {
        trigger.focus({ preventScroll: true })
        if (document.activeElement === trigger) return
      }
      eventHeading.current?.focus({ preventScroll: true })
    })
  }
  function handlePlanApplicationFollowUp(card: PostingCard) {
    setEventEditor(current => current ?? { kind: 'create', initialJob: card, focusTitle: true })
  }
  function handleScheduleInterview(record: ApplicationRecord, title: string, trigger: HTMLButtonElement) {
    setChangedInterviewApplication(current => current === record.application_id ? null : current)
    setEventEditor(current => current ?? { kind: 'create', initialJob: null,
      interview: { applicationId: record.application_id, cardKey: record.card_key, title, trigger } })
  }
  function cancelApplicationJobRead() {
    const request = pendingLinkedJob.current
    if (!request?.sourceKey.startsWith('application:')) return
    request.controller.abort()
    pendingLinkedJob.current = null
    setLinkedJobRead(null)
  }
  function handleApplicationHistorySummary() {
    if (applicationHistory.current?.open) cancelApplicationJobRead()
  }
  function handleApplicationVersionFilter(value: string) {
    cancelApplicationJobRead()
    setApplicationVersionFilter(value)
  }
  function handleApplicationDateRange(range: ApplicationHistoryDateRange) {
    cancelApplicationJobRead()
    setApplicationDateRange(range)
  }
  function handleApplicationStatusFilter(status: ApplicationHistoryStatusFilter) {
    cancelApplicationJobRead()
    setApplicationStatusFilter(status)
  }
  function handleClearApplicationVersionFilter() {
    handleApplicationVersionFilter('')
    applicationVersionFilterInput.current?.focus()
  }
  function handleCloseOpenedCard() {
    const previousOpener = openedJob?.opener
    setOpenedJob(null)
    if (cardReturnFrame.current !== null) cancelAnimationFrame(cardReturnFrame.current)
    cardReturnFrame.current = requestAnimationFrame(() => {
      cardReturnFrame.current = null
      if (!previousOpener || (document.activeElement !== document.body && document.activeElement !== previousOpener.trigger)) return
      if (canUseCardOpener(previousOpener)) {
        previousOpener.trigger.focus({ preventScroll: true })
      } else if (previousOpener.sourceKey?.startsWith('application:')) {
        (applicationHistorySummary.current ?? applicationHeading.current)?.focus({ preventScroll: true })
      }
    })
  }
  async function handleOpenLinkedJob(sourceKey: string, cardKey: string, trigger: HTMLButtonElement) {
    if (pendingLinkedJob.current?.sourceKey === sourceKey && pendingLinkedJob.current.cardKey === cardKey) return
    pendingLinkedJob.current?.controller.abort()
    const request = { sourceKey, cardKey, controller: new AbortController() }
    pendingLinkedJob.current = request
    setLinkedJobRead({ sourceKey, cardKey })
    const stillLinked = () => canUseCardOpener({ trigger, sourceKey }) && trigger.value === cardKey
    try {
      const card = await getPostingCard(cardKey, request.controller.signal, workspaceFile)
      if (request.controller.signal.aborted || !stillLinked()) return
      setOpenedJob({ card, opener: { trigger, sourceKey } })
      setLinkedJobRead(null)
    } catch (error) {
      if (request.controller.signal.aborted || !stillLinked()) return
      const missing = error instanceof MissingPostingCardError
      if (missing) rememberMissingPostingCard(cardKey, workspaceFile)
      let message = missing ? 'This linked job is no longer available.' : 'Could not open the linked job. Try again.'
      if (error instanceof PostingCardEditWorkspaceError) {
        message = error.issue === 'workspace-changed'
          ? 'The local workspace changed. Reopen the original workspace and try again.'
          : 'Could not verify the original workspace. Try again.'
      }
      setLinkedJobRead({ sourceKey, cardKey, error: message })
    } finally {
      if (pendingLinkedJob.current === request) {
        pendingLinkedJob.current = null
        if (!stillLinked()) setLinkedJobRead(null)
      }
    }
  }
  function renderLinkedJobAction(sourceKey: string, cardKey: string | null, title: string, missing: boolean) {
    if (!cardKey || missing) return null
    const read = linkedJobRead?.sourceKey === sourceKey && linkedJobRead.cardKey === cardKey ? linkedJobRead : null
    const opening = read !== null && !read.error
    return <>
      <button type="button" className="home-page__record-action" aria-label={`${copy('linkedJob')}: ${title}`}
        aria-haspopup="dialog" aria-disabled={opening} value={cardKey} data-job-source={sourceKey}
        onClick={(e) => { if (!opening) void handleOpenLinkedJob(sourceKey, cardKey, e.currentTarget) }}>
        {opening ? copy('opening') : copy('linkedJob')}
      </button>
      {read?.error && <span role="alert">{read.error}</span>}
    </>
  }
  function renderBriefJob(place: string, job: BriefJob, label = job.title) {
    const sourceKey = `brief:${place}:${job.card_key}`
    const read = linkedJobRead?.sourceKey === sourceKey ? linkedJobRead : null
    return <><button type="button" className="home-brief__job" aria-haspopup="dialog" data-job-source={sourceKey}
      value={job.card_key} onClick={event => void handleOpenLinkedJob(sourceKey, job.card_key, event.currentTarget)}>{label}</button>
      {read?.error && <span role="alert">{t('briefOpenError')}</span>}</>
  }
  const briefJobs = (data.saved_jobs ?? []).filter(job => !isCurrentPostingCardMissing(job.card_key, workspaceFile))
  const deadlines = briefDeadlines(briefJobs, today)
  const interviews = (data.brief_interviews ?? data.upcoming.events).filter(({ event }) =>
    event.kind === 'interview' && !event.cancelled && Date.parse(event.starts_at) >= Date.now())
  const interview = interviews[0]
  const showBrief = briefJobs.length > 0 && !homeIntent && !applicationHistoryReturn
  const laterInterview = interview && !data.upcoming.events.some(({ event }) => event.event_id === interview.event.event_id) ? interview : undefined
  const upcoming = [
    ...data.upcoming.events.map(v => ({ key: v.event.event_id, date: v.event.starts_at, title: v.event.title, detail: `${copy(v.event.kind)}${v.card_missing ? ` · ${copy('deletedJob')}` : ''}`, event: v.event, cardMissing: v.card_missing })),
    ...data.upcoming.tasks.map(t => ({ key: t.task_id, date: `${t.due_on}T00:00:00`, title: t.title, detail: copy('taskDue'), event: null, cardMissing: false })),
  ].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
  const nextEvent = data.today.events.find(v => new Date(v.event.ends_at ?? v.event.starts_at).getTime() >= Date.now())
  const { frameRef: todayCard, contentRef: todayCardContent, animateHeight: resizeTodayCard } = useInformationHeight(false)
  const { frameRef: todayTasks, contentRef: todayTaskContent, animateHeight: resizeTodayTasks } = useInformationHeight(false)
  const { frameRef: upcomingList, contentRef: upcomingContent, animateHeight: resizeUpcomingList } = useInformationHeight(false)
  const { frameRef: historyFrame, contentRef: historyContent, animateHeight: resizeHistory } = useInformationHeight(false)
  const { frameRef: recentJobs, contentRef: recentJobsContent, animateHeight: resizeRecentJobs } = useInformationHeight(false)
  useLayoutEffect(resizeTodayCard, [nextEvent, resizeTodayCard])
  useLayoutEffect(resizeTodayTasks, [data.today.tasks, data.today.completed_count, data.today.completed_tasks, resizeTodayTasks])
  useLayoutEffect(resizeUpcomingList, [data.upcoming.events, data.upcoming.tasks, resizeUpcomingList])
  useLayoutEffect(() => {
    if (!eventReturn) return
    const canRestore = !eventEditor && (document.activeElement === document.body || document.activeElement === eventHeading.current)
    if (canRestore && eventReturn.saved && overviewStatus === 'loading') {
      eventHeading.current?.focus({ preventScroll: true })
      return
    }
    setEventReturn(null)
    if (!canRestore) return

    if (!eventReturn.saved || overviewStatus === 'ready') {
      const selector = `[data-adjust-event="${CSS.escape(eventReturn.eventId)}"]`
      const upcomingAction = eventReturn.fromToday ? null : upcomingContent.current?.querySelector<HTMLButtonElement>(selector)
      const action = upcomingAction ?? schedule.current?.querySelector<HTMLButtonElement>(selector)
      if (action && !action.disabled) {
        action.focus()
        if (document.activeElement === action) return
      }
    }
    eventHeading.current?.focus({ preventScroll: true })
  }, [eventReturn, eventEditor, overviewStatus, upcomingContent])
  // Measure this branch independently so the schedule and recent jobs can resize alongside it.
  useLayoutEffect(() => {
    if (applicationHistory.current?.open) resizeHistory()
  }, [data.applications, resizeHistory])
  useLayoutEffect(resizeRecentJobs, [currentCards, data.recent_jobs, resizeRecentJobs])
  function recentList(list: typeof availableRecentJobs, label: string) {
    return <ul className="home-page__recent-list" aria-label={label}>{list.map(({ card, application }) => {
      const company = visiblePostingText(card.posting.identity.company_name?.value)
      const pay = showBrief ? card.posting.compensation.entries.filter(entry => entry.period === 'hour' && entry.compensation_type === 'base_salary')
        .map(entry => formatCompensationEntry(entry, language)).filter(Boolean).join(' · ') : ''
      const deadline = deadlines.find(job => job.card_key === card.card_key)?.deadline
      const meeting = interviews.find(({ event }) => event.card_key === card.card_key)?.event
      const next = meeting && (!deadline || localDate(new Date(meeting.starts_at)) <= deadline) ? meeting : null
      return <li className="home-page__recent-row home-page__record-job" key={card.card_key} data-home-record={`card:${card.card_key}`}>
        <span className="home-page__company-mark" aria-hidden="true">{showBrief && company ? Array.from(company)[0] : <IconBuilding />}</span>
        <div className="home-page__row-copy"><button type="button" className="home-page__job-title" onClick={event => {
          pendingLinkedJob.current?.controller.abort()
          pendingLinkedJob.current = null
          setLinkedJobRead(null)
          setOpenedJob({ card, opener: { trigger: event.currentTarget } })
        }}>{jobTitle(card, copy('untitledJob'))}</button><span>{company || copy('companyUnknown')}</span>
          {!showBrief && <span>{application ? copy('application', statusInRow(savedApplicationStatus(application).status, language)) : copy('noApplication')}</span>}
        </div>
        {showBrief ? <><span>{pay || t('notStated')}</span>
          <div className="home-brief__job-status">{application ? formatApplicationStatus(savedApplicationStatus(application).status, language) : <>
            <span>{t('saved')}</span><button className="home-brief__job" type="button" disabled={applicationEditor !== null}
              onClick={() => void openApplication(card.card_key)}>{copy('recordApplication')}</button>
          </>}</div>
          {next ? <time dateTime={next.starts_at}>{formatDateTime(next.starts_at, language)} · {t('interviewing')}</time>
            : deadline ? <time dateTime={deadline}>{formatDate(deadline, language)} · {t('deadline')}</time> : <span>—</span>}</>
          : !application && <button className="home-page__record-action" type="button" disabled={applicationEditor !== null}
            onClick={() => void openApplication(card.card_key)}>{copy('recordApplication')}</button>}
      </li>
    })}</ul>
  }
  const recentSection = (summary?: ReactNode) => <section className="home-page__recent-jobs" aria-labelledby="home-recent-jobs-title">
    <div className="home-page__section-heading"><h2 className="home-page__section-title" id="home-recent-jobs-title" tabIndex={-1}>{copy('recentJobs')}</h2>
      {summary ?? <span className="home-page__count">{copy('latestJobs')}</span>}
    </div>
    <div className="information-height" ref={recentJobs}><div ref={recentJobsContent}>
      {showBrief && availableRecentJobs.length > 0 && <div className="home-brief__job-columns" aria-hidden="true">
        <span>{t('jobAndCompany')}</span><span>{t('briefPay')}</span><span>{t('progress')}</span><span>{t('upcoming')}</span>
      </div>}
      {availableRecentJobs.length === 0 ? <p className="home-page__empty">{copy('noRecentJobs')}</p>
        : recentList(showBrief ? availableRecentJobs.slice(0, 3) : availableRecentJobs, copy('recentList'))}
      {showBrief && availableRecentJobs.length > 3 && <details className="home-brief__more-jobs">
        <summary>{t('moreSavedJobs')}</summary>{recentList(availableRecentJobs.slice(3), t('moreSavedJobs'))}
      </details>}
    </div></div>
  </section>
  return <>
    {showBrief && <HomeBrief data={data} jobs={briefJobs} deadlines={deadlines} today={today} renderJob={renderBriefJob}
      refresh={refresh} interviews={interviews.map(item => item.event)} headerActions={briefActions} savedJobs={recentSection} />}
    <div className="home-page__schedule-columns" ref={schedule}>
      <section className="home-page__today" aria-labelledby="home-today-title">
        <div className="home-page__section-heading"><h2 className="home-page__section-title" id="home-today-title">{t('today')}</h2><span className="home-page__count">{count.format(taskCount)} {taskNoun}</span></div>
        {(nextEvent || !briefJobs.length) && <div className="home-page__featured-event" ref={todayCard}>
          <div ref={todayCardContent}>
            {nextEvent ? <article className="home-page__featured-event-content" data-home-record={`event:${nextEvent.event.event_id}`}>
              <span className="home-page__eyebrow">{copy('nextUp')} · {copy(nextEvent.event.kind)}</span><strong>{nextEvent.event.title}</strong>
              <span>{formatDateTime(nextEvent.event.starts_at, language)}{nextEvent.card_missing ? ` · ${copy('deletedJob')}` : ''}</span>
              <button className="home-page__record-action" type="button" disabled={eventEditor !== null} data-adjust-event={nextEvent.event.event_id}
                onClick={() => setEventEditor({ kind: 'adjust', event: nextEvent.event, fromToday: true })}>{copy('adjustEvent')}</button>
              {renderLinkedJobAction(`today:${nextEvent.event.event_id}`, nextEvent.event.card_key, nextEvent.event.title, nextEvent.card_missing)}
            </article> : <div className="home-page__featured-event-content home-page__featured-event--empty">
              <p className="home-page__empty">{copy('noEventsToday')}</p>
            </div>}
          </div>
        </div>}
        <TaskForm today={today} refresh={refresh} />
        <div className="information-height" ref={todayTasks}>
          <div ref={todayTaskContent}>
            <ul className="home-page__task-list home-page__stable-list" aria-label={copy('todayTasks')}>{data.today.tasks.map(t => <TaskRow key={t.task_id} task={t} today={today} refresh={refresh} />)}</ul>
            {data.today.tasks.length === 0 && <p className="home-page__empty">{copy('noTasksToday')}</p>}
            <details className="home-page__completed"><summary>{copy('completedToday', count.format(data.today.completed_count))}</summary><ul>{data.today.completed_tasks.map(t => <li key={t.task_id} data-home-record={`task:${t.task_id}`}>{t.title}</li>)}</ul></details>
          </div>
        </div>
      </section>
      <section className="home-page__upcoming" aria-labelledby="home-upcoming-title">
        <div className="home-page__section-heading"><h2 className="home-page__section-title" id="home-upcoming-title" ref={eventHeading} tabIndex={-1}>{t('upcoming')}</h2><span className="home-page__count">{t('scheduleWindow')}</span><button className="home-page__record-action" type="button" disabled={eventEditor !== null} onClick={() => setEventEditor({ kind: 'create', initialJob: null })}><IconPlus aria-hidden="true" />{copy('addEvent')}</button></div>
        {eventEditor && <EventForm key={eventEditor.kind === 'create' ? 'new' : eventEditor.event.event_id}
          editor={eventEditor} refresh={refresh} close={closeEvent} unavailableJobKey={unavailableEventJobKey} workspaceFile={workspaceFile} />}
        {!eventEditor && changedStandaloneInterview && <div className="home-page__write-feedback" role="status">
          <p>Interview saved. The event was changed later.</p>
          <p>{changedStandaloneInterview.title} · <time dateTime={changedStandaloneInterview.starts_at}>{formatDateTime(changedStandaloneInterview.starts_at, language)}</time>
            {changedStandaloneInterview.ends_at && <> to <time dateTime={changedStandaloneInterview.ends_at}>{formatDateTime(changedStandaloneInterview.ends_at, language)}</time></>}
            {' · '}{changedStandaloneInterview.cancelled ? 'Cancelled' : 'Scheduled'}</p>
        </div>}
        <div className="information-height" ref={upcomingList}>
          <div ref={upcomingContent}>
            {upcoming.length === 0 ? (deadlines.length === 0 && !laterInterview && <p className="home-page__empty">{t('emptySchedule')}</p>) : <ul className="home-page__upcoming-list" aria-label={copy('upcomingList')}>{upcoming.map(item => <li className="home-page__upcoming-row home-page__record-upcoming" key={item.key} data-home-record={`${item.event ? 'event' : 'task'}:${item.key}`}
              id={item.event?.kind === 'interview' ? `home-interview-${item.key}` : `home-schedule-${item.event ? 'event' : 'task'}-${item.key}`} tabIndex={-1}>
              <div className="home-page__row-copy"><time dateTime={item.event ? item.date : item.date.slice(0, 10)}>{formatDateTime(item.event ? item.date : item.date.slice(0, 10), language)}</time><strong>{item.title}</strong><span>{item.detail}</span></div>
              {item.event && <div className="home-page__record-actions">
                <button className="home-page__record-action" type="button" disabled={eventEditor !== null} data-adjust-event={item.event.event_id}
                  onClick={() => { if (item.event) setEventEditor({ kind: 'adjust', event: item.event }) }}>{t('adjust')}</button>
                {renderLinkedJobAction(`upcoming:${item.event.event_id}`, item.event.card_key, item.event.title, item.cardMissing)}
              </div>}
            </li>)}</ul>}
            {laterInterview && <div className="home-page__upcoming-row" id={`home-interview-${laterInterview.event.event_id}`} tabIndex={-1}>
              <div className="home-page__row-copy"><span>{t('nextInterview')}</span><strong>{laterInterview.event.title}</strong>
                <time dateTime={laterInterview.event.starts_at}>{formatDateTime(laterInterview.event.starts_at, language)}</time></div>
              <button className="home-page__record-action" type="button" disabled={eventEditor !== null} data-adjust-event={laterInterview.event.event_id}
                onClick={() => setEventEditor({ kind: 'adjust', event: laterInterview.event })}>{t('adjust')}</button>
              {renderLinkedJobAction(`upcoming:${laterInterview.event.event_id}`, laterInterview.event.card_key, laterInterview.event.title, laterInterview.card_missing)}
            </div>}
            {deadlines.length > 0 && <section aria-labelledby="home-application-deadlines">
              <h3 id="home-application-deadlines" tabIndex={-1}>{t('briefDeadlines')}</h3>
              <BriefDeadlineList jobs={deadlines} today={today} renderJob={renderBriefJob} place="schedule" />
            </section>}
          </div>
        </div>
      </section>
    </div>
    <section className="home-page__search" aria-labelledby="home-search-title">
      <div className="home-page__section-heading"><h2 className="home-page__section-title" id="home-search-title" ref={applicationHeading} tabIndex={-1}>{copy('yourSearch')}</h2><button className="home-page__record-action" type="button" disabled={applicationEditor !== null} onClick={() => void openApplication('')}>{copy('recordApplication')}</button></div>
      <dl className="home-page__metrics"><div className="home-page__metric"><span className="home-page__metric-icon home-page__metric-icon--applications" aria-hidden="true"><IconFileText /></span><dt>{copy('activeApplications')}</dt><dd>{count.format(data.your_search.active)}</dd></div><div className="home-page__metric"><span className="home-page__metric-icon" aria-hidden="true"><IconMail /></span><dt>{copy('awaitingReply')}</dt><dd>{count.format(data.your_search.awaiting_reply)}</dd></div><div className="home-page__metric"><span className="home-page__metric-icon" aria-hidden="true"><IconCalendarEvent /></span><dt>{copy('weekInterviews')}</dt><dd>{count.format(data.your_search.interviews)}</dd></div></dl>
      {alreadyRecorded && !applicationEditor && <div role="status">
        <p>{copy('applicationAlreadyRecorded')}</p><p className="home-page__selected-job">{jobTitle(alreadyRecorded, copy('untitledJob'))}</p>
      </div>}
      {currentApplicationEditor !== null && <div className="home-page__application-editor">
        {currentApplicationEditor.kind === 'fixed' ? <ApplicationForm editor={currentApplicationEditor} today={today} refresh={refresh} materialSources={data.applications}
            workspaceFile={workspaceFile}
            materialDrafts={materialDrafts} updateMaterialDraft={updateMaterialDraft} close={closeApplication}
            confirmedRecord={confirmedApplication} onAlreadyRecorded={showRecordedApplication} />
          : jobsLoading ? <p role="status">{copy('loadingSavedJobs')}</p>
          : jobsError ? <div><p role="alert">{copy('failedSavedJobs')}</p><button className="home-page__record-action" type="button" onClick={() => void openApplication(currentApplicationEditor.cardKey)}>{copy('retrySavedJobs')}</button><button className="home-page__record-action" type="button" onClick={() => closeApplication()}>{copy('cancel')}</button></div>
          : jobs?.length ? <ApplicationForm jobs={currentJobs ?? undefined} editor={currentApplicationEditor} today={today} refresh={refresh} close={closeApplication}
            workspaceFile={workspaceFile}
            materialSources={data.applications} materialDrafts={materialDrafts} updateMaterialDraft={updateMaterialDraft} />
          : <p className="home-page__empty">{copy('saveJobFirst')} <button className="home-page__record-action" type="button" onClick={() => closeApplication()}>{t('close')}</button></p>}
      </div>}
      <div className="information-height" ref={historyFrame}><div ref={historyContent}>
      {unavailableSearchApplication && <p className="home-page__empty" ref={originalApplicationUnavailable} role="status" tabIndex={-1}>
        {copy('applicationUnavailable')}
      </p>}
      {hasApplications && <details className="home-page__application-history" ref={applicationHistory}>
        <summary ref={applicationHistorySummary} onClick={handleApplicationHistorySummary}>{copy('applications')} ({count.format(data.applications.length)})</summary>
        <div className="home-page__record-form home-page__application-filter" role="search" aria-label={copy('filterApplications')}>
          <label>{copy('dateRange')}
            <select ref={applicationDateRangeInput} value={applicationDateRange} onChange={event => {
              const value = event.target.value
              handleApplicationDateRange(applicationHistoryRanges.find(days => String(days) === value) ?? 'all')
            }}>
              <option value="all">{copy('allDates')}</option>
              {applicationHistoryRanges.map(days => <option key={days} value={days}>{copy('lastDays', count.format(days))}</option>)}
            </select>
          </label>
          <label>{copy('applicationStatus')}
            <select ref={applicationStatusInput} value={applicationStatusFilter} onChange={event => {
              const value = event.target.value
              handleApplicationStatusFilter(isApplicationStatus(value) ? value : 'all')
            }}>
              <option value="all">{copy('allStatuses')}</option>
              {applicationStatuses.map(status => <option key={status} value={status}>{formatApplicationStatus(status, language)}</option>)}
            </select>
          </label>
          {showApplicationVersionFilter && <label>{copy('versionFilter')}
            <input ref={applicationVersionFilterInput} value={applicationVersionFilter} onChange={event => handleApplicationVersionFilter(event.target.value)} />
          </label>}
          {applicationVersionFilter !== '' && <button type="button" className="home-page__record-action" onClick={handleClearApplicationVersionFilter}>{copy('clearVersionFilter')}</button>}
        </div>
        {matchingApplications && <p role="status" className="home-page__empty">
          {matchingApplications.size === 0 ? emptyFilterMessage
            : copy(matchingApplications.size === 1 ? 'matchingApplication' : 'matchingApplications', count.format(matchingApplications.size))}
        </p>}
        <ul ref={applicationHistoryList}>{data.applications.map(({ record, card_missing, card_title }) => {
        const confirmedTitle = visiblePostingText(card_title)
        const handedOffCard = applicationJob?.card_key === record.card_key ? applicationJob : undefined
        const card = confirmedTitle ? undefined : handedOffCard ??
          data.recent_jobs.find(j => j.card.card_key === record.card_key)?.card ?? jobs?.find(j => j.card_key === record.card_key)
        const title = card_missing ? null : confirmedTitle ?? (card ? jobTitle(card, copy('untitledJob')) : null)
        const rowTitle = card_missing ? copy('deletedJob') : title ?? copy('savedJob')
        const saved = savedApplicationStatus(record)
        return <ApplicationRow key={record.application_id} record={record} title={rowTitle} saved={saved} refresh={refresh}
          workspaceFile={workspaceFile}
          hidden={matchingApplications !== null && !matchingApplications.has(record.application_id)}
          hiddenFocusTarget={matchesStatus(saved.status) ? applicationDateRangeInput : applicationStatusInput}
          onStatusConfirmed={handleApplicationStatusConfirmed}
          activityActionRef={record.application_id === returnedApplicationId ? returnedApplicationAction : undefined}
          returnTitleRef={record.application_id === returnedApplicationId ? returnedApplicationTitle : undefined}
          linkedJobAction={renderLinkedJobAction(`application:${record.application_id}`, record.card_key, rowTitle, card_missing)}
          interviewRefreshToken={interviewRefresh[record.application_id] ?? 0}
          interviewNotice={changedInterviewApplication === record.application_id ? 'Interview saved. The session was changed later.' : undefined}
          onScheduleInterview={!card_missing && eventEditor === null ? trigger => handleScheduleInterview(record, rowTitle, trigger) : undefined}
          onViewActivity={() => onViewApplicationActivity({
            kind: 'application', cardKey: record.card_key, title, missing: card_missing,
            returnTo: {
              applicationId: record.application_id, versionFilter: applicationVersionFilter,
              dateRange: applicationDateRange, statusFilter: applicationStatusFilter,
              ...(workspaceFile && { workspaceFile, expectedCardKey: record.card_key }),
            },
          })} />
      })}</ul></details>}
      </div></div>
    </section>
    {!showBrief && recentSection()}
    {openedJob && <PostingCardDetails card={openedJob.card} isReadOnly
      onUpdate={async () => { throw new Error('Edit this job in Card library.') }} onClose={handleCloseOpenedCard}
      onOpenMarketObservation={openedJob.opener.sourceKey?.startsWith('today:') || openedJob.opener.sourceKey?.startsWith('upcoming:')
        ? onOpenMarketObservation : undefined}
      onPlanFollowUp={canPlanApplicationFollowUp ? handlePlanApplicationFollowUp : undefined} />}
  </>
}
