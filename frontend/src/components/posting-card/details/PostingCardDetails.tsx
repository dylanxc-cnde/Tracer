import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import './PostingCardDetails.css'
import { formatDateTime } from '../../../presentation'
import type {
  PostingCard,
  PostingSourceObservation,
  PostingCardUpdate,
} from '../../../postings/types/postingCard'
import type { PostingDetails } from '../../../postings/types/postingDetails'
import { getOriginalPostingCard } from '../../../postings/api/postings'
import { postingCardEditWorkspace } from '../../../postings/cardEditWorkspace'
import type { MarketCardOrigin } from '../../../market/observationCardOrigin'
import {
  PostingCardUserArea,
} from './components/PostingCardUserArea'
import {
  PostingCardQuickFacts,
} from './components/PostingCardQuickFacts'
import { PostingCardDetailsTopbar } from './components/PostingCardDetailsTopbar'
import { usePostingCardEditor } from './editor/usePostingCardEditor'
import { PostingCardPostingInfo } from './components/PostingCardPostingInfo'
import { PostingCardRoleSummary } from './components/PostingCardRoleSummary'
import { PostingCardResponsibilities } from './components/PostingCardResponsibilities'
import { PostingCardRoleDomains } from './components/PostingCardRoleDomains'
import { PostingCardRequirementSections, PostingCardRequirementAdd } from './components/PostingCardRequirementSections'
import { PostingCardJobDetails } from './components/PostingCardJobDetails'
import {
  PostingCardWorkConditions,
  PostingCardWorkConditionAdd,
} from './components/PostingCardWorkConditions'
import {
  PostingCardCompensation,
  PostingCardCompensationAdd,
} from './components/PostingCardCompensation'
import { PostingCardBenefits } from './components/PostingCardBenefits'
import { PostingCardVacation } from './components/PostingCardVacation'
import { PostingCardApplicationFacts } from './components/PostingCardApplicationFacts'
import { PostingCardRequiredDocuments } from './components/PostingCardRequiredDocuments'
import { PostingCardSpecialInstructions } from './components/PostingCardSpecialInstructions'
import { PostingCardContact } from './components/PostingCardContact'
import { PostingCardAboutCompany } from './components/PostingCardAboutCompany'
import { PostingCardSourceEvidence } from './components/PostingCardSourceEvidence'
import { PostingCardImportSource } from './components/PostingCardImportSource'
import { PostingCardSaveError } from './components/PostingCardSaveError'
import { PostingCardSaveRecovery } from './components/PostingCardSaveRecovery'
import { PostingCardMatch } from './components/PostingCardMatch'
import { PostingCardMarketOriginAction } from './components/PostingCardMarketOriginAction'
import { useModalSurface } from '../../motion/useModalSurface'
import { useCardDetailCopy } from './cardDetailCopy'

type PostingCardDetailsProps = {
  card: PostingCard
  isReadOnly?: boolean
  isOriginalSnapshot?: boolean
  showSavedMatch?: boolean
  showMatchHistory?: boolean
  openMatchInitially?: boolean
  focusEditOnOpen?: boolean
  onMatchCardMissing?: (cardKey: string) => void
  onOpenMatchInLibrary?: (cardKey: string, workspaceFile?: string) => void
  onClose: () => void
  onUpdate: PostingCardUpdate
  onSavedVersion?: (card: PostingCard) => void
  onSourceCheckObserved?: (observation: PostingSourceObservation) => void
  onPlanFollowUp?: (card: PostingCard) => void
  onRecordApplication?: (card: PostingCard) => void
  onCompareSavedJob?: (card: PostingCard) => void
  onViewActivity?: (card: PostingCard) => void
  onOpenMarketObservation?: (origin: MarketCardOrigin) => void
  expectedMarketWorkspaceFile?: string
  expectedMatchWorkspaceFile?: string
}

type SourceInspection = { cardKey: string }
type CardAction = 'planFollowUp' | 'recordApplication' | 'compareSavedJob' | 'viewActivity' | 'openMatchInLibrary'

export function PostingCardDetails({
  card,
  isReadOnly: readOnly = false,
  isOriginalSnapshot = false,
  showSavedMatch = false,
  showMatchHistory = false,
  openMatchInitially = false,
  focusEditOnOpen = false,
  onMatchCardMissing,
  onOpenMatchInLibrary,
  onClose,
  onUpdate,
  onSavedVersion,
  onSourceCheckObserved,
  onPlanFollowUp,
  onRecordApplication,
  onCompareSavedJob,
  onViewActivity,
  onOpenMarketObservation,
  expectedMarketWorkspaceFile,
  expectedMatchWorkspaceFile,
}: PostingCardDetailsProps) {
  const { language, t, copy } = useCardDetailCopy()
  const initialEditButton = useRef<HTMLButtonElement>(null)
  const { dialog: dialogRef, close: closeDialog } = useModalSurface(focusEditOnOpen ? initialEditButton : 'dialog')
  const liveCardActions = useRef<{
    card: PostingCard; onClose: () => void; onOpenMarketObservation?: (origin: MarketCardOrigin) => void
    actions: Partial<Record<CardAction, (card: PostingCard) => void>>
  }>(null)
  const marketOriginRequest = useRef<AbortController>(null)
  // Keep focus in the dialog if a refresh removes its focused action.
  const bindLiveActionButton = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return
    return () => {
      const dialog = dialogRef.current
      if (dialog?.open && document.activeElement === button) dialog.focus({ preventScroll: true })
    }
  }, [dialogRef])
  const bindEditButton = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return
    initialEditButton.current = button
    const unbind = bindLiveActionButton(button)
    return () => {
      if (initialEditButton.current === button) initialEditButton.current = null
      unbind?.()
    }
  }, [bindLiveActionButton])
  const saveButton = useRef<HTMLButtonElement>(null)
  const [openMatchOnMount, setOpenMatchOnMount] = useState(openMatchInitially)
  const [sourceInspection, setSourceInspection] = useState<SourceInspection | null>(null)
  const [postingInfo, setPostingInfo] = useState<'unopened' | 'open' | 'closed'>('unopened')
  const isPostingInfoOpen = postingInfo === 'open'
  const [sourceComparison, setSourceComparison] = useState<{
    inspection: SourceInspection
    originalPosting: PostingDetails | null
  } | null>(null)
  const areSourcesVisible = sourceInspection?.cardKey === card.card_key
  const comparison = !isOriginalSnapshot && sourceComparison?.inspection === sourceInspection
    ? sourceComparison
    : null
  const originalPosting = comparison?.originalPosting ?? null
  const isReadOnly = readOnly || isOriginalSnapshot
  const editor = usePostingCardEditor(card, onUpdate, isReadOnly, onSavedVersion)
  const displayedTitle = editor.displayedTitle ?? copy('unknownPosition')
  const posting = card.posting
  // Job details draws facts from Identity, Classification and Work Conditions.
  const jobDetailsSources = [
    posting.identity.source,
    posting.classification.source,
    posting.work_conditions.source,
  ]
  const jobDetailsSource = {
    excerpts: [...new Set(jobDetailsSources.flatMap((source) => source.excerpts))],
    source_urls: [...new Set(jobDetailsSources.flatMap((source) => source.source_urls))],
  }

  useLayoutEffect(() => {
    liveCardActions.current = {
      card,
      onClose,
      onOpenMarketObservation,
      actions: {
        planFollowUp: onPlanFollowUp,
        recordApplication: onRecordApplication,
        compareSavedJob: onCompareSavedJob,
        viewActivity: onViewActivity,
        openMatchInLibrary: onOpenMatchInLibrary && (job => onOpenMatchInLibrary(
          job.card_key, postingCardEditWorkspace(job) ?? undefined,
        )),
      },
    }
  }, [card, onClose, onOpenMatchInLibrary, onPlanFollowUp, onRecordApplication, onCompareSavedJob, onViewActivity, onOpenMarketObservation])

  useEffect(() => {
    if (sourceInspection?.cardKey !== card.card_key || isOriginalSnapshot) {
      return
    }

    // Read the saved baseline only for source inspection; never replace the card or draft.
    const inspection = sourceInspection
    const controller = new AbortController()
    function finishComparison(originalCard: PostingCard | null) {
      if (!controller.signal.aborted) {
        setSourceComparison({ inspection, originalPosting: originalCard?.posting ?? null })
      }
    }

    getOriginalPostingCard(inspection.cardKey, controller.signal, expectedMatchWorkspaceFile).then(
      finishComparison,
      () => finishComparison(null),
    )

    return () => controller.abort()
  }, [card.card_key, expectedMatchWorkspaceFile, isOriginalSnapshot, sourceInspection])

  function handleDismissSaveError() {
    editor.dismissSaveError()
    dialogRef.current?.focus({ preventScroll: true })
  }

  function handleClose() {
    closeDialog(onClose, () => {
      editor.abortReadSavedCard()
      abortMarketOriginRead()
    })
  }

  function abortMarketOriginRead() {
    marketOriginRequest.current?.abort()
    marketOriginRequest.current = null
  }

  function handleOpenMarketObservation(origin: MarketCardOrigin, trigger: HTMLButtonElement) {
    closeDialog(() => {
      const current = liveCardActions.current
      if (!current) return
      const canFollow = current.card.card_key === origin.cardKey && trigger.isConnected && trigger.closest('dialog') === dialogRef.current
      current.onClose()
      if (canFollow) current.onOpenMarketObservation?.(origin)
    }, abortMarketOriginRead)
  }

  function handleCardAction(action: CardAction, trigger: HTMLButtonElement) {
    const cardKey = card.card_key
    closeDialog(() => {
      const current = liveCardActions.current
      if (!current) return
      const canFollow = current.card.card_key === cardKey && trigger.isConnected && trigger.closest('dialog') === dialogRef.current &&
        !trigger.disabled && trigger.getAttribute('aria-disabled') !== 'true'
      current.onClose()
      if (canFollow) current.actions[action]?.(current.card)
    }, abortMarketOriginRead)
  }

  function handleEdit() {
    setOpenMatchOnMount(false)
    editor.startEditing()
  }

  function handleDiscardRecovery() {
    // Keep the verified server version when dropping the draft.
    editor.useSavedVersion()
    handleClose()
  }

  function isSectionModified(section: keyof PostingDetails): boolean {
    if (originalPosting === null) return false

    // Compare whole saved sections so removal and empty values count as changes too.
    return JSON.stringify(posting[section]) !==
      JSON.stringify(originalPosting[section])
  }

  function isJobDetailsModified(): boolean {
    if (originalPosting === null) return false

    // Compare only the Identity fields shown here, not the separate Posting info fields.
    return (
      JSON.stringify(posting.identity.position_title) !==
        JSON.stringify(originalPosting.identity.position_title) ||
      JSON.stringify(posting.identity.company_name) !==
        JSON.stringify(originalPosting.identity.company_name) ||
      JSON.stringify(posting.identity.department_name) !==
        JSON.stringify(originalPosting.identity.department_name) ||
      JSON.stringify(posting.identity.external_job_id) !==
        JSON.stringify(originalPosting.identity.external_job_id) ||
      isSectionModified('classification') ||
      JSON.stringify(posting.work_conditions.primary_address) !==
        JSON.stringify(originalPosting.work_conditions.primary_address) ||
      JSON.stringify(posting.work_conditions.address_candidates) !==
        JSON.stringify(originalPosting.work_conditions.address_candidates) ||
      JSON.stringify(posting.work_conditions.work_modes) !==
        JSON.stringify(originalPosting.work_conditions.work_modes)
    )
  }

  return (
    <dialog
      ref={dialogRef}
      className="posting-card-details app-modal"
      aria-label={displayedTitle}
      tabIndex={-1}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        if (editor.saveError !== null) {
          handleDismissSaveError()
        } else if (editor.isEditing) {
          editor.cancelEditing()
        } else {
          handleClose()
        }
      }}
    >
      <PostingCardDetailsTopbar
        displayedTitle={displayedTitle}
        positionTitle={editor.positionTitle}
        isPositionTitleVisible={editor.isPositionTitleVisible}
        isEditing={editor.isEditing}
        isSavingCardChanges={editor.isSaving}
        isRecoveryLocked={editor.isRecoveryLocked}
        editButton={bindEditButton}
        saveButton={saveButton}
        hasChanges={editor.hasChanges}
        onCancel={editor.cancelEditing}
        onClose={handleClose}
        onEdit={handleEdit}
        onSave={editor.saveCardChanges}
        isReadOnly={isReadOnly}
      />

      {editor.saveError !== null && (
        <PostingCardSaveError
          message={editor.saveError}
          onDismiss={handleDismissSaveError}
        />
      )}
      {editor.recovery !== null && <PostingCardSaveRecovery
        recovery={editor.recovery}
        isReading={editor.isReadingSavedCard}
        saveButton={saveButton}
        onRead={editor.readSavedCard}
        onReviewChanges={editor.reviewSavedVersion}
        onApplyChoices={editor.applyConflictChoices}
        onUseSavedVersion={() => {
          editor.useSavedVersion()
          dialogRef.current?.focus({ preventScroll: true })
        }}
        onDiscard={handleDiscardRecovery}
      />}

      <header className="posting-card-details__header">
        <div className="posting-card-details__metadata-row">
          <p className="posting-card-details__company">
            {posting.identity.company_name?.value ?? copy('unknownCompany')}
            {posting.identity.department_name !== null && (
              <span> · {posting.identity.department_name.value}</span>
            )}
            {posting.identity.external_job_id !== null && (
              <span> · {copy('jobId')}: {posting.identity.external_job_id.value}</span>
            )}
          </p>

          <button
            className="posting-card-details__posting-info-toggle"
            type="button"
            aria-expanded={isPostingInfoOpen}
            aria-controls="posting-card-details-posting-info"
            onClick={() => setPostingInfo(current => current === 'open' ? 'closed' : 'open')}
          >
            {copy('postingInfo')}
            <span aria-hidden="true">▾</span>
          </button>
        </div>

        {!isOriginalSnapshot && !editor.isEditing && (onPlanFollowUp || onRecordApplication || onCompareSavedJob || onViewActivity || onOpenMarketObservation) && (
          <div className="posting-card-details__job-actions">
            {onCompareSavedJob && (
              <button ref={bindLiveActionButton} type="button" onClick={event => handleCardAction('compareSavedJob', event.currentTarget)}>
                {copy('compareSavedJob')}
              </button>
            )}
            {onPlanFollowUp && (
              <button ref={bindLiveActionButton} type="button" onClick={event => handleCardAction('planFollowUp', event.currentTarget)}>
                {copy('planFollowUp')}
              </button>
            )}
            {onRecordApplication && (
              <button ref={bindLiveActionButton} type="button" onClick={event => handleCardAction('recordApplication', event.currentTarget)}>
                {copy('recordApplication')}
              </button>
            )}
            {onViewActivity && (
              <button ref={bindLiveActionButton} type="button" onClick={event => handleCardAction('viewActivity', event.currentTarget)}>
                {copy('viewActivity')}
              </button>
            )}
            {onOpenMarketObservation && <PostingCardMarketOriginAction key={card.card_key} cardKey={card.card_key}
              expectedWorkspaceFile={expectedMarketWorkspaceFile ?? postingCardEditWorkspace(card) ?? undefined}
              request={marketOriginRequest} onOpen={handleOpenMarketObservation} />}
          </div>
        )}

        <div className={`posting-card-details__quick-facts${editor.isEditing ? ' posting-card-details__quick-facts--editing' : ''}`}>
          <PostingCardQuickFacts posting={posting} />
        </div>

        <div id="posting-card-details-posting-info" className="information-disclosure" inert={!isPostingInfoOpen}>
          <div>{postingInfo !== 'unopened' && <PostingCardPostingInfo
            identity={posting.identity}
            draft={editor.draft.postingInfo}
            isEditing={editor.isEditing}
            isSavingCardChanges={editor.isSavingCardChanges}
            onTextChange={editor.updateDraftPostingInfo}
          />}</div>
        </div>

        <PostingCardImportSource key={`${card.card_key}:${postingCardEditWorkspace(card) ?? ''}`}
          cardKey={card.card_key} importKey={card.import_key}
          workspaceFile={postingCardEditWorkspace(card) ?? undefined} isReadOnly={isReadOnly}
          onSourceCheckObserved={onSourceCheckObserved && ((observation) => {
            if (dialogRef.current?.open) onSourceCheckObserved(observation)
          })}
        />

        <PostingCardSourceEvidence
          source={posting.identity.source}
          areSourcesVisible={areSourcesVisible}
          isModified={isSectionModified('identity')}
        />

        <label className="posting-card-details__source-toggle">
          <input
            type="checkbox"
            checked={areSourcesVisible}
            onChange={(event) => setSourceInspection(event.target.checked ? { cardKey: card.card_key } : null)}
          />
          <span>{copy('showSources')}</span>
        </label>

        {areSourcesVisible && !isOriginalSnapshot && (
          comparison === null ? (
            <p className="posting-card-details__source-comparison-notice" role="status">
              {copy('comparing')}
            </p>
          ) : originalPosting === null ? (
            <p className="posting-card-details__source-comparison-notice" role="status">
              {copy('compareFailed')}
            </p>
          ) : null
        )}
      </header>

      <div className="posting-card-details__content">
        {!isOriginalSnapshot && (!isReadOnly || showSavedMatch) && !editor.isEditing && (
          <PostingCardMatch key={`${card.card_key}:${expectedMatchWorkspaceFile ?? ''}:${JSON.stringify(card.posting)}`}
            cardKey={card.card_key} workspaceFile={expectedMatchWorkspaceFile} isReadOnly={isReadOnly}
            initiallyOpen={openMatchOnMount} showHistory={showMatchHistory} onCardMissing={onMatchCardMissing}
            onOpenInLibrary={onOpenMatchInLibrary ? trigger => handleCardAction('openMatchInLibrary', trigger) : undefined} />
        )}
        <section className="posting-card-details__section">
          <h3>{copy('role')}</h3>

          <div className="posting-card-details__field">
            <h4>{copy('roleSummary')}</h4>

            <PostingCardRoleSummary
              summary={posting.role_content.role_summary}
              draft={editor.draft.roleSummary}
              isEditing={editor.isEditing}
              isSavingCardChanges={editor.isSavingCardChanges}
              onSummaryChange={editor.updateDraftRoleSummary}
            />
          </div>

          <div className="posting-card-details__field">
            <div className="posting-card-details__field-heading">
              <h4>{copy('responsibilities')}</h4>

              {editor.isEditing && (
                <button
                  className="posting-card-details__add-responsibility button--primary"
                  type="button"
                  aria-label={copy('addResponsibility')}
                  title={copy('addResponsibility')}
                  disabled={editor.isSavingCardChanges}
                  onClick={editor.addDraftResponsibility}
                >
                  +
                </button>
              )}
            </div>

            <PostingCardResponsibilities
              responsibilities={posting.role_content.responsibilities}
              draft={editor.draft.responsibilities}
              isEditing={editor.isEditing}
              isSavingCardChanges={editor.isSavingCardChanges}
              onResponsibilityChange={editor.updateDraftResponsibility}
              onResponsibilityDelete={editor.deleteDraftResponsibility}
            />
          </div>

          <div className="posting-card-details__field">
            <div className="posting-card-details__field-heading">
              <h4>{copy('roleDomains')}</h4>

              {editor.isEditing && (
                <button
                  className="posting-card-details__add-role-domain button--primary"
                  type="button"
                  aria-label={copy('addRoleDomain')}
                  title={copy('addRoleDomain')}
                  disabled={editor.isSavingCardChanges}
                  onClick={editor.addDraftRoleDomain}
                >
                  +
                </button>
              )}
            </div>

            <PostingCardRoleDomains
              domains={posting.role_content.domains}
              draft={editor.draft.roleDomains}
              isEditing={editor.isEditing}
              isSavingCardChanges={editor.isSavingCardChanges}
              onDomainChange={editor.updateDraftRoleDomain}
              onDomainDelete={editor.deleteDraftRoleDomain}
            />
          </div>

          <PostingCardSourceEvidence
            source={posting.role_content.source}
            areSourcesVisible={areSourcesVisible}
            isModified={isSectionModified('role_content')}
          />
        </section>

        {(editor.isEditing || posting.requirements.groups.length > 0) && (
          <section className="posting-card-details__section">
            <div className="posting-card-requirements__heading">
              <h3>{copy('lookingFor')}</h3>
              {editor.isEditing && (
                <PostingCardRequirementAdd
                  draft={editor.draft.requirements}
                  isSavingCardChanges={editor.isSavingCardChanges}
                  onAdd={editor.addDraftRequirementSection}
                />
              )}
            </div>

            <PostingCardRequirementSections
              key={editor.isEditing ? 'editing' : 'reading'}
              groups={posting.requirements.groups}
              draft={editor.draft.requirements}
              isEditing={editor.isEditing}
              isSavingCardChanges={editor.isSavingCardChanges}
              onGroupAdd={editor.addDraftRequirementGroup}
              onSectionDelete={editor.deleteDraftRequirementSection}
              onItemAdd={editor.addDraftRequirementItem}
              onItemChange={editor.updateDraftRequirementItem}
              onItemExampleToggle={editor.toggleDraftRequirementItemExample}
              onItemDelete={editor.deleteDraftRequirementItem}
            />

            <PostingCardSourceEvidence
              source={posting.requirements.source}
              areSourcesVisible={areSourcesVisible}
              isModified={isSectionModified('requirements')}
            />
          </section>
        )}

        <section className="posting-card-details__section">
          <h3>{copy('jobDetails')}</h3>

          <PostingCardJobDetails
            posting={posting}
            draft={editor.draft.jobDetails}
            isEditing={editor.isEditing}
            isSavingCardChanges={editor.isSavingCardChanges}
            onChange={editor.updateDraftJobDetails}
            onAddressCandidateAdd={editor.addDraftAddressCandidate}
            onAddressCandidateChange={editor.updateDraftAddressCandidate}
            onAddressCandidateDelete={editor.deleteDraftAddressCandidate}
          />

          <PostingCardSourceEvidence
            source={jobDetailsSource}
            areSourcesVisible={areSourcesVisible}
            isModified={isJobDetailsModified()}
          />
        </section>

        <section className="posting-card-details__section">
          <div className="posting-card-work-conditions__heading">
            <h3>{copy('workConditions')}</h3>
            {editor.isEditing && (
              <PostingCardWorkConditionAdd
                draft={editor.draft.workConditions}
                isSavingCardChanges={editor.isSavingCardChanges}
                onAdd={editor.addDraftWorkCondition}
              />
            )}
          </div>

          <PostingCardWorkConditions
            key={editor.isEditing ? 'editing' : 'reading'}
            workConditions={posting.work_conditions}
            draft={editor.draft.workConditions}
            isEditing={editor.isEditing}
            isSavingCardChanges={editor.isSavingCardChanges}
            onTextChange={editor.updateDraftWorkConditionText}
            onWeeklyHoursChange={editor.updateDraftWeeklyHours}
            onDelete={editor.deleteDraftWorkCondition}
          />

          <PostingCardSourceEvidence
            source={posting.work_conditions.source}
            areSourcesVisible={areSourcesVisible}
            isModified={isSectionModified('work_conditions')}
          />
        </section>

        <section className="posting-card-details__section">
          <h3>{copy('salaryAndBenefits')}</h3>

          <div className="posting-card-details__field">
            <div className="posting-card-compensation__heading">
              <h4>{copy('salary')}</h4>
              {editor.isEditing && (
                <PostingCardCompensationAdd
                  isSavingCardChanges={editor.isSavingCardChanges}
                  onAdd={editor.addDraftCompensationEntry}
                />
              )}
            </div>

            <PostingCardCompensation
              key={editor.isEditing ? 'editing' : 'reading'}
              entries={posting.compensation.entries}
              draft={editor.draft.compensationEntries}
              isEditing={editor.isEditing}
              isSavingCardChanges={editor.isSavingCardChanges}
              onEntryChange={editor.updateDraftCompensationEntry}
              onEntryDelete={editor.deleteDraftCompensationEntry}
            />
          </div>

          <div className="posting-card-details__benefits">
            <div className="posting-card-details__field-heading">
              <h4>{copy('benefits')}</h4>

              {editor.isEditing && (
                <button
                  className="posting-card-details__add-benefit button--primary"
                  type="button"
                  aria-label={copy('addBenefit')}
                  title={copy('addBenefit')}
                  disabled={editor.isSavingCardChanges}
                  onClick={editor.addDraftBenefit}
                >
                  +
                </button>
              )}
            </div>

            <PostingCardBenefits
              benefits={posting.compensation.benefits}
              draft={editor.draft.benefits}
              isEditing={editor.isEditing}
              isSavingCardChanges={editor.isSavingCardChanges}
              onBenefitChange={editor.updateDraftBenefit}
              onBenefitDelete={editor.deleteDraftBenefit}
            />
          </div>

          <div className="posting-card-details__field">
            <h4>{copy('vacation')}</h4>

            <PostingCardVacation
              vacationDays={posting.compensation.vacation_days}
              draft={editor.draft.vacationDays}
              isEditing={editor.isEditing}
              isSavingCardChanges={editor.isSavingCardChanges}
              onVacationDaysChange={editor.updateDraftVacationDays}
            />
          </div>

          <PostingCardSourceEvidence
            source={posting.compensation.source}
            areSourcesVisible={areSourcesVisible}
            isModified={isSectionModified('compensation')}
          />
        </section>

        <section className="posting-card-details__section">
          <h3>{copy('application')}</h3>

          <PostingCardApplicationFacts
            applicationInstructions={posting.application_instructions}
            draft={editor.draft.applicationFacts}
            isEditing={editor.isEditing}
            isSavingCardChanges={editor.isSavingCardChanges}
            onChannelChange={editor.updateDraftApplicationChannel}
            onTextChange={editor.updateDraftApplicationText}
          />

          <div className="posting-card-details__application-field">
            <div className="posting-card-details__field-heading">
              <h4>{copy('documents')}</h4>

              {editor.isEditing && (
                <button
                  className="posting-card-details__add-required-document button--primary"
                  type="button"
                  aria-label={copy('addDocument')}
                  title={copy('addDocument')}
                  disabled={editor.isSavingCardChanges}
                  onClick={editor.addDraftRequiredDocument}
                >
                  +
                </button>
              )}
            </div>

            <PostingCardRequiredDocuments
              requiredDocuments={
                posting.application_instructions.required_documents
              }
              draft={editor.draft.requiredDocuments}
              isEditing={editor.isEditing}
              isSavingCardChanges={editor.isSavingCardChanges}
              onRequiredDocumentChange={editor.updateDraftRequiredDocument}
              onRequiredDocumentDelete={editor.deleteDraftRequiredDocument}
            />
          </div>

          <div className="posting-card-details__application-field">
            <div className="posting-card-details__field-heading">
              <h4>{copy('instructions')}</h4>

              {editor.isEditing && (
                <button
                  className="posting-card-details__add-special-instruction button--primary"
                  type="button"
                  aria-label={copy('addInstruction')}
                  title={copy('addInstruction')}
                  disabled={editor.isSavingCardChanges}
                  onClick={editor.addDraftSpecialInstruction}
                >
                  +
                </button>
              )}
            </div>

            <PostingCardSpecialInstructions
              specialInstructions={
                posting.application_instructions.special_instructions
              }
              draft={editor.draft.specialInstructions}
              isEditing={editor.isEditing}
              isSavingCardChanges={editor.isSavingCardChanges}
              onSpecialInstructionChange={editor.updateDraftSpecialInstruction}
              onSpecialInstructionDelete={editor.deleteDraftSpecialInstruction}
            />
          </div>

          <PostingCardSourceEvidence
            source={posting.application_instructions.source}
            areSourcesVisible={areSourcesVisible}
            isModified={isSectionModified('application_instructions')}
          />
        </section>

        <details className="posting-card-details__disclosure" open>
          <summary>{copy('contact')}</summary>

          <div className="posting-card-details__disclosure-content">
            <PostingCardContact
              contact={posting.contact}
              nameDraft={editor.draft.contactName}
              roleDraft={editor.draft.contactRole}
              emailDraft={editor.draft.contactEmail}
              phoneDraft={editor.draft.contactPhone}
              isEditing={editor.isEditing}
              isSavingCardChanges={editor.isSavingCardChanges}
              onNameChange={editor.updateDraftContactName}
              onRoleChange={editor.updateDraftContactRole}
              onEmailChange={editor.updateDraftContactEmail}
              onPhoneChange={editor.updateDraftContactPhone}
            />

            {posting.contact !== null && (
              <PostingCardSourceEvidence
                source={posting.contact.source}
                areSourcesVisible={areSourcesVisible}
                isModified={isSectionModified('contact')}
              />
            )}
          </div>
        </details>

        <details className="posting-card-details__disclosure" open>
          <summary>{copy('aboutCompany')}</summary>

          <div className="posting-card-details__disclosure-content">
            <PostingCardAboutCompany
              company={posting.company}
              companySummaryDraft={editor.draft.companySummary}
              industryTagsDraft={editor.draft.industryTags}
              employeeRangeDraft={editor.draft.employeeRange}
              isEditing={editor.isEditing}
              isSavingCardChanges={editor.isSavingCardChanges}
              onCompanySummaryChange={editor.updateDraftCompanySummary}
              onIndustryAdd={editor.addDraftIndustry}
              onIndustryChange={editor.updateDraftIndustry}
              onIndustryDelete={editor.deleteDraftIndustry}
              onEmployeeRangeChange={editor.updateDraftEmployeeRange}
            />

            <PostingCardSourceEvidence
              source={posting.company.source}
              areSourcesVisible={areSourcesVisible}
              isModified={isSectionModified('company')}
            />
          </div>
        </details>

        <PostingCardUserArea
          draft={editor.draft}
          isEditing={editor.isEditing}
          isSavingCardChanges={editor.isSavingCardChanges}
          onAliasChange={editor.updateDraftAlias}
          onTagAdd={editor.addDraftTag}
          onTagChange={editor.updateDraftTag}
          onTagDelete={editor.deleteDraftTag}
          onNotesChange={editor.updateDraftNotes}
        />

        <p className="posting-card-details__created-at">
          {t('savedOn')} <time dateTime={card.created_at}>{formatDateTime(card.created_at, language)}</time>
        </p>
      </div>
    </dialog>
  )
}
