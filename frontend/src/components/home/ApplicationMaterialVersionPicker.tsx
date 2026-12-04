import { useState } from 'react'
import { hasVisibleApplicationMaterialText, materialVersion } from '../../home/applicationMaterials'
import type { ApplicationMaterialDraft } from '../../home/applicationMaterials'
import type { ApplicationRecord, HomeOverview } from '../../home/types/home'
import { visiblePostingText } from '../posting-card/details/PostingCardFormatters'
import { useApplicationMaterialRead } from './useApplicationMaterialRead'
import { useHomeRecordsCopy } from './homeRecordsCopy'
import { formatDate } from '../../presentation'

const kinds = [
  { label: 'CV', version: 'cv_version', text: 'cv_text', draftVersion: 'cvVersion', draftText: 'cvText' },
  { label: 'cover letter', version: 'cover_letter_version', text: 'cover_letter_text', draftVersion: 'coverLetterVersion', draftText: 'coverLetterText' },
] as const

type Choice = {
  id: string
  label: string
  labelKey: string
  sourceTitle: string
  appliedDate: string
  kind: typeof kinds[number]
  record: ApplicationRecord
}

function ReviewSavedMaterial({ choice, draft, onUse, workspaceFile }: {
  choice: Choice
  draft: ApplicationMaterialDraft
  onUse: (material: Partial<ApplicationMaterialDraft>, field: typeof kinds[number]['draftVersion']) => void
  workspaceFile?: string
}) {
  const { kind, record } = choice
  const unreadable = 'Could not verify this application’s material. Try again.'
  const reader = useApplicationMaterialRead(record, unreadable, workspaceFile)
  const material = reader.shown?.kind === 'ready' ? reader.shown.value : null
  const version = material?.[kind.version] ?? null
  const savedText = material?.[kind.text] ?? null
  const text = savedText !== null && hasVisibleApplicationMaterialText(savedText) ? savedText : null
  const hasDraft = Boolean(draft[kind.draftVersion] || draft[kind.draftText])
  const loading = reader.state.kind === 'loading'

  function applyVersion() {
    if (!reader.open || version === null) return
    reader.close()
    onUse({ [kind.draftVersion]: version, [kind.draftText]: text ?? '' }, kind.draftVersion)
  }

  return <div>
    <div className="home-page__record-actions">
      <button ref={reader.opener} className="home-page__record-action" type="button" aria-expanded={reader.open}
        aria-controls={reader.panelId} aria-disabled={loading}
        onClick={() => {
          if (!loading) void reader.load()
        }}>Read saved version</button>
    </div>
    <div ref={reader.frameRef} id={reader.panelId} className="home-application-materials__reveal">
      <div ref={reader.contentRef} inert={!reader.open}>
        {reader.shown && <section aria-labelledby={`${reader.panelId}-title`}
          className="posting-match posting-match__panel home-application-materials__panel home-application-materials__preview-panel"
          onKeyDown={event => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.stopPropagation(); reader.close() }
          }}>
          <div className="posting-match__heading">
            <h3 ref={reader.heading} id={`${reader.panelId}-title`} tabIndex={-1}>Saved material to reuse</h3>
            <button type="button" className="home-page__record-action" onClick={reader.close}>Close saved version</button>
          </div>
          {reader.shown.kind === 'loading' && <p role="status">Reading saved version…</p>}
          {reader.shown.kind === 'error' && <p role="alert" className="posting-match__error">{unreadable}</p>}
          {version !== null && <>
            <p><strong>{kind.label} · <bdi>{version}</bdi></strong></p>
            <p><bdi>{choice.sourceTitle}</bdi> · <time dateTime={record.applied_on}>{choice.appliedDate}</time>
              {' · '}<bdi>Application {record.application_id}</bdi></p>
            {text !== null
              ? <pre className="home-application-materials__text" role="region" aria-label={`Saved ${kind.label} text`} tabIndex={0}>{text}</pre>
              : <p>{savedText === null ? 'Only the version name will be copied.'
                : 'The saved text has no visible characters. Only the version name will be copied.'}</p>}
            <button className="home-page__record-action" type="button" onClick={applyVersion}>
              {hasDraft ? `Replace draft ${kind.label}` : `Use saved ${kind.label} version`}
            </button>
          </>}
        </section>}
      </div>
    </div>
  </div>
}

export function ApplicationMaterialVersionPicker({ sources, draft, onUse, workspaceFile }: {
  sources: HomeOverview['applications']
  draft: ApplicationMaterialDraft
  onUse: (material: Partial<ApplicationMaterialDraft>, field: typeof kinds[number]['draftVersion']) => void
  workspaceFile?: string
}) {
  const { language, copy } = useHomeRecordsCopy()
  const [selected, setSelected] = useState('')
  const choices = sources.flatMap(({ record, card_title, card_missing }) => kinds.flatMap(kind => {
    const version = materialVersion(record[kind.version] ?? '')
    if (version === null) return []
    const appliedDate = formatDate(record.applied_on, language) || copy('dateUnavailable')
    const sourceTitle = visiblePostingText(card_title) ?? copy(card_missing ? 'deletedJob' : 'savedApplication')
    const kindLabel = language === 'en' ? kind.label : copy(kind.draftVersion === 'cvVersion' ? 'cv' : 'coverLetter')
    const label = `${kindLabel} · ${version} · ${sourceTitle} · ${appliedDate}`
    return [{
      id: `${record.application_id}:${kind.version}`,
      label,
      labelKey: label.replace(/\p{Default_Ignorable_Code_Point}/gu, '').normalize('NFC').trim().replace(/[\s\p{White_Space}]+/gu, ' '),
      sourceTitle, appliedDate, kind, record,
    }]
  }))
  if (!choices.length) return null

  const duplicates = new Map<string, number>()
  for (const choice of choices) duplicates.set(choice.labelKey, (duplicates.get(choice.labelKey) ?? 0) + 1)
  const displayLabel = (item: Choice) => (duplicates.get(item.labelKey) ?? 0) > 1
    ? `Application ${item.record.application_id} · ${item.label}`
    : item.label
  const choice = choices.find(item => item.id === selected)

  return <div className="home-page__application-material-field home-page__material-selection">
    <label>{copy('savedMaterialVersion')}<select value={choice?.id ?? ''} onChange={event => setSelected(event.target.value)}>
      <option value="">{copy('chooseSavedVersion')}</option>
      {choices.map(item => <option key={item.id} value={item.id}>
        {displayLabel(item)}
      </option>)}
    </select></label>
    {choice && <ReviewSavedMaterial key={choice.id} choice={choice} draft={draft} onUse={onUse} workspaceFile={workspaceFile} />}
  </div>
}
