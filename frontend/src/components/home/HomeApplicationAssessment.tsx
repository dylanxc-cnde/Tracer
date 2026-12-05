import { useState } from 'react'
import {
  ApplicationAssessmentUnavailableError, assessmentFitsApplicationDate, assessmentSavedAt, assessmentTimeZone, getApplicationAssessment,
  isApplicationAssessment, isApplicationDate, sameApplicationAssessment,
} from '../../home/api/applicationAssessment'
import type { ApplicationAssessment } from '../../home/types/home'
import { getPostingMatchHistory } from '../../profile/api/profileMatch'
import type { MatchRecord } from '../../profile/types/profileMatch'
import { visiblePostingText } from '../posting-card/details/PostingCardFormatters'
import { PostingCardMatchEvidence } from '../posting-card/details/components/PostingCardMatchEvidence'
import { PostingCardEditWorkspaceError } from '../../postings/cardEditWorkspace'
import { dateDisplayOptions, formatDate } from '../../presentation'
import '../posting-card/details/components/PostingCardMatch.css'
import './HomeApplicationAssessment.css'
import { useHomeRecordRead } from './useHomeRecordRead'
import { useHomeRecordsCopy } from './homeRecordsCopy'

export type ChosenAssessment = Pick<MatchRecord, 'match_id' | 'revision' | 'version' | 'created_at' | 'updated_at'>
const savedAt = (match: ChosenAssessment) => new Date(assessmentSavedAt(match))
const savedDateTime = (match: ChosenAssessment) => savedAt(match).toISOString()
const optionValue = (match: ChosenAssessment) => `${match.match_id}:${match.revision}`

function useAssessmentCopy() {
  const { copy, language } = useHomeRecordsCopy()
  const count = new Intl.NumberFormat(language)
  const savedDate = new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : language, {
    ...dateDisplayOptions, timeZone: assessmentTimeZone, hour: '2-digit', minute: '2-digit',
  })
  const versionLabel = (match: ChosenAssessment) => copy('assessmentVersion', count.format(match.version))
    .replace('{revision}', count.format(match.revision))
  return { copy, language, count, savedDate, versionLabel }
}

function AssessmentFacts({ match }: { match: MatchRecord }) {
  const { copy, language, count, savedDate, versionLabel } = useAssessmentCopy()
  const coverage = match.summary.evidence_coverage
  const timeKnown = Number.isFinite(assessmentSavedAt(match))
  const plurals = new Intl.PluralRules(language)
  const unknownLabel = plurals.select(coverage.unknown) === 'one' ? 'assessmentUnknownOne' : 'assessmentUnknownMany'
  const linkedLabel = plurals.select(coverage.linked) === 'one' ? 'assessmentLinkedOne' : 'assessmentLinkedMany'
  const linkedCoverage = copy(linkedLabel, count.format(coverage.linked)).replace('{total}', count.format(coverage.total))
  return <>
    <p className="posting-match__versions">{versionLabel(match)} · {timeKnown
      ? <>{copy('assessmentSaved')} · <time dateTime={savedDateTime(match)}>{savedDate.format(savedAt(match))}</time> ({copy('berlinTime')})</>
      : copy('assessmentTimeUnavailable')}</p>
    <p>{copy(unknownLabel, count.format(coverage.unknown))} · {linkedCoverage}</p>
  </>
}

export function ApplicationAssessmentChoice({ cardKey, appliedOn, chosen, rejected, disabled, onChoose, workspaceFile }: {
  cardKey: string; appliedOn: string; chosen: ChosenAssessment | null; rejected: ApplicationAssessment | null
  disabled: boolean; onChoose: (match: ChosenAssessment | null) => void
  workspaceFile?: string
}) {
  const { copy, savedDate, versionLabel } = useAssessmentCopy()
  const [selected, setSelected] = useState('')
  const reader = useHomeRecordRead(async signal => {
    const history = await getPostingMatchHistory(cardKey, signal, { includeRevisions: true, workspaceFile })
    if (history.records.some(match => !isApplicationAssessment(match))) {
      throw new Error(copy('assessmentLoadFailed'))
    }
    return history
  }, copy('assessmentLoadFailed'))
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
    {chosen && <p role="status">{copy('assessmentAttached')} · {versionLabel(chosen)} · <time dateTime={savedDateTime(chosen)}>{savedDate.format(savedAt(chosen))}</time></p>}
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
        <h3 id={`${reader.panelId}-title`} ref={reader.heading} tabIndex={-1}>{copy('savedAssessments')}</h3>
        <button type="button" disabled={disabled} onClick={reader.close}>{copy('closeAssessmentChooser')}</button>
      </div>
      {reader.state.kind === 'loading' && <p role="status">{copy('loadingAssessments')}</p>}
      {reader.state.kind === 'error' && <>
        <p role="alert" className="posting-match__error">{copy(reader.state.cause instanceof PostingCardEditWorkspaceError ? 'originalMaterials' : 'assessmentLoadFailed')}</p>
        <button type="button" disabled={disabled} onClick={() => void reader.load()}>{copy('retryAssessments')}</button>
      </>}
      {history && (history.cardMissing ? <p role="status">{copy('assessmentJobUnavailable')}</p> : history.records.length === 0
        ? <p>{copy('noAssessments')}</p>
        : eligible.length === 0
          ? <p>{copy('noAssessmentsOnDate')}</p>
          : <>
          <p>{copy('assessmentDateHelp')}</p>
          {eligible.length < history.records.length && <p role="status">{hasUnverifiedTime
            ? copy('assessmentsMissingDate') : copy('assessmentsLater')}</p>}
          <label>{copy('assessmentVersionLabel')}<select value={match ? selected : ''} disabled={disabled} onChange={event => setSelected(event.target.value)}>
            <option value="">{copy('chooseSavedVersion')}</option>
            {eligible.map(record => <option key={optionValue(record)} value={optionValue(record)}>
              {versionLabel(record)} · {savedDate.format(savedAt(record))}{history.earlierInputs.has(record.match_id) ? ` · ${copy('assessmentEarlierInputs')}` : ''}
            </option>)}
          </select></label>
          {match && <>
            {history.earlierInputs.has(match.match_id) && <p className="posting-match__stale">{copy('assessmentEarlierNotice')}</p>}
            <AssessmentFacts match={match} />
          </>}
          <button type="button" className="button--primary" disabled={!match || disabled} onClick={attach}>{copy('attachAssessment')}</button>
        </>)}
    </section>}
  </div>
}

export function RecordedApplicationAssessment({ applicationId, cardKey, appliedOn, assessment, titleId, onOpenApplication, workspaceFile }: {
  applicationId: string; cardKey: string; appliedOn?: string; assessment: ApplicationAssessment; titleId: string
  onOpenApplication?: () => void
  workspaceFile?: string
}) {
  const { copy, language } = useHomeRecordsCopy()
  const reader = useHomeRecordRead(signal => getApplicationAssessment(applicationId, cardKey, assessment, signal, workspaceFile),
    copy('attachedAssessmentFailed'))
  const match = reader.state.kind === 'ready' ? reader.state.value : null
  const reviewTitle = match ? visiblePostingText(match.posting_snapshot.identity?.position_title?.value) : null
  const day = isApplicationDate(appliedOn) ? appliedOn : null
  const savedAfterApplication = match && day && Number.isFinite(assessmentSavedAt(match))
    && !assessmentFitsApplicationDate(match, day)
  return <div className="home-application-assessment">
    <button ref={reader.opener} type="button" className="home-page__record-action" aria-describedby={titleId} aria-expanded={reader.open}
      aria-controls={reader.open ? reader.panelId : undefined} onClick={() => reader.open ? reader.close() : void reader.load()}>{copy('viewAttachedAssessment')}</button>
    {reader.open && <section id={reader.panelId} className="posting-match posting-match__panel home-application-assessment__panel"
      aria-labelledby={`${reader.panelId}-title`} onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.stopPropagation(); reader.close() }
      }}>
      <div className="posting-match__heading">
        <h3 id={`${reader.panelId}-title`} ref={reader.heading} tabIndex={-1}>{copy('attachedAssessment')}</h3>
        <button type="button" onClick={reader.close}>{copy('closeAttachedAssessment')}</button>
      </div>
      {reader.state.kind === 'loading' && <p role="status">{copy('loadingAttachedAssessment')}</p>}
      {reader.state.kind === 'error' && <>
        <p role="alert" className="posting-match__error">{copy(reader.state.cause instanceof PostingCardEditWorkspaceError
          ? 'originalMaterials' : reader.state.cause instanceof ApplicationAssessmentUnavailableError ? 'attachedAssessmentUnavailable' : 'attachedAssessmentFailed')}</p>
        <button type="button" onClick={() => void reader.load()}>{copy('retryAttachedAssessment')}</button>
      </>}
      {match && <>
        {reviewTitle && <p>{copy('assessmentPosting')} · {reviewTitle}</p>}
        <p>{copy('applicationDate')}: {day ? <time dateTime={day}>{formatDate(day, language)}</time> : copy('dateUnavailable')}</p>
        <AssessmentFacts match={match} />
        {savedAfterApplication && <p className="posting-match__notice">{copy('assessmentSavedAfter')}</p>}
        <details><summary>{copy('assessmentEvidence')}</summary><PostingCardMatchEvidence match={match} /></details>
        {onOpenApplication && <button type="button" onClick={onOpenApplication}>{copy('originalApplication')}</button>}
      </>}
    </section>}
  </div>
}
