import { useState } from 'react'
import {
  assessmentFitsApplicationDate, assessmentSavedAt, assessmentTimeZone, getApplicationAssessment,
  isApplicationAssessment, isApplicationDate, sameApplicationAssessment,
} from '../../home/api/applicationAssessment'
import type { ApplicationAssessment } from '../../home/types/home'
import { getPostingMatchHistory } from '../../profile/api/profileMatch'
import type { MatchRecord } from '../../profile/types/profileMatch'
import { visiblePostingText } from '../posting-card/details/PostingCardFormatters'
import { PostingCardMatchEvidence } from '../posting-card/details/components/PostingCardMatchEvidence'
import '../posting-card/details/components/PostingCardMatch.css'
import './HomeApplicationAssessment.css'
import { useHomeRecordRead } from './useHomeRecordRead'
import { useHomeRecordsCopy } from './homeRecordsCopy'

export type ChosenAssessment = Pick<MatchRecord, 'match_id' | 'revision' | 'version' | 'created_at' | 'updated_at'>
const savedDate = new Intl.DateTimeFormat(undefined, {
  timeZone: assessmentTimeZone, dateStyle: 'medium', timeStyle: 'short',
})
const revisionDate = new Intl.DateTimeFormat(undefined, {
  timeZone: assessmentTimeZone, dateStyle: 'medium', timeStyle: 'medium',
})
const applicationDate = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', dateStyle: 'medium' })
const savedAt = (match: ChosenAssessment) => new Date(assessmentSavedAt(match))
const savedDateTime = (match: ChosenAssessment) => savedAt(match).toISOString()
const versionLabel = (match: ChosenAssessment) => `Review ${match.version}, saved revision ${match.revision}`
const optionValue = (match: ChosenAssessment) => `${match.match_id}:${match.revision}`

function AssessmentFacts({ match }: { match: MatchRecord }) {
  const coverage = match.summary.evidence_coverage
  const timeKnown = Number.isFinite(assessmentSavedAt(match))
  return <>
    <p className="posting-match__versions">{versionLabel(match)} · {timeKnown
      ? <>Assessment saved: <time dateTime={savedDateTime(match)}>{revisionDate.format(savedAt(match))}</time> (Berlin time)</>
      : 'Saved time unavailable'}</p>
    <p>Profile {match.inputs.profile_revision} · Goal {match.inputs.goal_revision} · Rules {match.inputs.rule_revision}</p>
    <p>{coverage.unknown} unknown {coverage.unknown === 1 ? 'judgment' : 'judgments'} · {coverage.linked} of {coverage.total} items linked to confirmed evidence</p>
  </>
}

export function ApplicationAssessmentChoice({ cardKey, appliedOn, chosen, rejected, disabled, onChoose, workspaceFile }: {
  cardKey: string; appliedOn: string; chosen: ChosenAssessment | null; rejected: ApplicationAssessment | null
  disabled: boolean; onChoose: (match: ChosenAssessment | null) => void
  workspaceFile?: string
}) {
  const { copy } = useHomeRecordsCopy()
  const [selected, setSelected] = useState('')
  const reader = useHomeRecordRead(async signal => {
    const history = await getPostingMatchHistory(cardKey, signal, { includeRevisions: true, workspaceFile })
    if (history.records.some(match => !isApplicationAssessment(match))) {
      throw new Error('Could not verify the saved assessments. Try again.')
    }
    return history
  }, 'Could not load saved assessments. Try again.')
  const history = reader.state.kind === 'ready' ? reader.state.value : null
  const eligible = history?.records.filter(record =>
    assessmentFitsApplicationDate(record, appliedOn) && !sameApplicationAssessment(record, rejected)) ?? []
  const hasUnverifiedTime = history?.records.some(record => !Number.isFinite(assessmentSavedAt(record))) ?? false
  const match = eligible.find(record => optionValue(record) === selected)
  function toggleChooser() {
    if (reader.open) { reader.close(); return }
    setSelected(chosen ? optionValue(chosen) : '')
    void reader.load()
  }
  function attach() {
    if (!match || !history || history.cardMissing || disabled) return
    const { match_id, revision, version, created_at, updated_at } = match
    onChoose({ match_id, revision, version, created_at, updated_at })
    reader.close()
  }

  return <div className="home-application-assessment">
    {chosen && <p role="status">Assessment attached to this draft · {versionLabel(chosen)} · <time dateTime={savedDateTime(chosen)}>{savedDate.format(savedAt(chosen))}</time></p>}
    <div className="home-page__record-actions">
      <button ref={reader.opener} type="button" className="home-page__record-action" disabled={disabled} aria-expanded={reader.open}
        aria-controls={reader.open ? reader.panelId : undefined} onClick={toggleChooser}>
        {copy(chosen ? 'changeSavedAssessment' : 'chooseSavedAssessment')}
      </button>
      {chosen && <button type="button" className="home-page__record-action" disabled={disabled}
        onClick={() => { onChoose(null); reader.opener.current?.focus() }}>{copy('removeAssessment')}</button>}
    </div>
    {reader.open && <section id={reader.panelId} className="posting-match posting-match__panel home-application-assessment__panel"
      aria-labelledby={`${reader.panelId}-title`} onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && !disabled) { event.stopPropagation(); reader.close() }
      }}>
      <div className="posting-match__heading">
        <h3 id={`${reader.panelId}-title`} ref={reader.heading} tabIndex={-1}>Saved assessments</h3>
        <button type="button" disabled={disabled} onClick={reader.close}>Close assessment chooser</button>
      </div>
      {reader.state.kind === 'loading' && <p role="status">Loading saved assessments…</p>}
      {reader.state.kind === 'error' && <>
        <p role="alert" className="posting-match__error">{reader.state.message}</p>
        <button type="button" disabled={disabled} onClick={() => void reader.load()}>Retry saved assessments</button>
      </>}
      {history && (history.cardMissing ? <p role="status">This job is no longer available.</p> : history.records.length === 0
        ? <p>No saved assessments for this job. You can record the application without one.</p>
        : eligible.length === 0
          ? <p>No saved assessments are available for this application date. You can record the application without one.</p>
          : <>
          <p>Choose the saved review you used. Assessments saved on or before the application date are eligible in the Berlin calendar.</p>
          {eligible.length < history.records.length && <p role="status">{hasUnverifiedTime
            ? 'Some reviews have no verified save date.'
            : 'Later assessments are unavailable for this application date.'}</p>}
          <label>Saved assessment version<select value={match ? selected : ''} disabled={disabled} onChange={event => setSelected(event.target.value)}>
            <option value="">Choose a saved version</option>
            {eligible.map(record => <option key={optionValue(record)} value={optionValue(record)}>
              {versionLabel(record)} · {savedDate.format(savedAt(record))}{history.earlierInputs.has(record.match_id) ? ' · Earlier inputs' : ''}
            </option>)}
          </select></label>
          {match && <>
            {history.earlierInputs.has(match.match_id) && <p className="posting-match__stale">This saved review uses earlier inputs.</p>}
            <AssessmentFacts match={match} />
          </>}
          <button type="button" className="button--primary" disabled={!match || disabled} onClick={attach}>Attach selected assessment</button>
        </>)}
    </section>}
  </div>
}

export function RecordedApplicationAssessment({ applicationId, cardKey, appliedOn, assessment, titleId, onOpenApplication, workspaceFile }: {
  applicationId: string; cardKey: string; appliedOn?: string; assessment: ApplicationAssessment; titleId: string
  onOpenApplication?: () => void
  workspaceFile?: string
}) {
  const reader = useHomeRecordRead(signal => getApplicationAssessment(applicationId, cardKey, assessment, signal, workspaceFile),
    'Could not read the recorded assessment. Try again.')
  const match = reader.state.kind === 'ready' ? reader.state.value : null
  const reviewTitle = match ? visiblePostingText(match.posting_snapshot.identity?.position_title?.value) : null
  const day = isApplicationDate(appliedOn) ? appliedOn : null
  const savedAfterApplication = match && day && Number.isFinite(assessmentSavedAt(match))
    && !assessmentFitsApplicationDate(match, day)
  return <div className="home-application-assessment">
    <button ref={reader.opener} type="button" className="home-page__record-action" aria-describedby={titleId} aria-expanded={reader.open}
      aria-controls={reader.open ? reader.panelId : undefined} onClick={() => reader.open ? reader.close() : void reader.load()}>View attached assessment</button>
    {reader.open && <section id={reader.panelId} className="posting-match posting-match__panel home-application-assessment__panel"
      aria-labelledby={`${reader.panelId}-title`} onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.stopPropagation(); reader.close() }
      }}>
      <div className="posting-match__heading">
        <h3 id={`${reader.panelId}-title`} ref={reader.heading} tabIndex={-1}>Assessment attached to this application</h3>
        <button type="button" onClick={reader.close}>Close recorded assessment</button>
      </div>
      {reader.state.kind === 'loading' && <p role="status">Reading the recorded assessment…</p>}
      {reader.state.kind === 'error' && <>
        <p role="alert" className="posting-match__error">{reader.state.message}</p>
        <button type="button" onClick={() => void reader.load()}>Retry recorded assessment</button>
      </>}
      {match && <>
        {reviewTitle && <p>Saved posting · {reviewTitle}</p>}
        <p>Application date: {day ? <time dateTime={day}>{applicationDate.format(new Date(day))}</time> : 'Unavailable'}</p>
        <AssessmentFacts match={match} />
        {savedAfterApplication
          ? <p className="posting-match__notice">This revision was saved after the application date. It is kept as the assessment attached to this historical application.</p>
          : <p>This snapshot preserves the review attached to the application.</p>}
        <details><summary>Review saved evidence</summary><PostingCardMatchEvidence match={match} /></details>
        {onOpenApplication && <button type="button" onClick={onOpenApplication}>Open original application</button>}
      </>}
    </section>}
  </div>
}
