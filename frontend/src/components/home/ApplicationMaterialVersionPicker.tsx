import { useState } from 'react'
import { applicationMaterialsMatchRecord, hasVisibleApplicationMaterialText, materialVersion } from '../../home/applicationMaterials'
import type { ApplicationMaterialDraft } from '../../home/applicationMaterials'
import { getApplicationMaterials } from '../../home/api/home'
import type { ApplicationRecord, HomeOverview } from '../../home/types/home'
import { useHomeRecordRead } from './useHomeRecordRead'

const kinds = [
  { label: 'CV', version: 'cv_version', text: 'cv_text', draftVersion: 'cvVersion', draftText: 'cvText' },
  { label: 'cover letter', version: 'cover_letter_version', text: 'cover_letter_text', draftVersion: 'coverLetterVersion', draftText: 'coverLetterText' },
] as const

type Choice = {
  id: string
  label: string
  labelKey: string
  kind: typeof kinds[number]
  record: ApplicationRecord
}

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })

function ReviewSavedMaterial({ choice, draft, onUse }: {
  choice: Choice
  draft: ApplicationMaterialDraft
  onUse: (material: Partial<ApplicationMaterialDraft>, field: typeof kinds[number]['draftVersion']) => void
}) {
  const { kind, record } = choice
  const unreadable = 'Could not verify this application’s material. Try again.'
  const reader = useHomeRecordRead(async signal => {
    const saved = await getApplicationMaterials(record.application_id, signal)
    if (!applicationMaterialsMatchRecord(saved, record)) throw new Error(unreadable)
    return saved
  }, unreadable)
  const material = reader.state.kind === 'ready' ? reader.state.value : null
  const version = material?.[kind.version] ?? null
  const savedText = material?.[kind.text] ?? null
  const text = savedText !== null && hasVisibleApplicationMaterialText(savedText) ? savedText : null
  const hasDraft = Boolean(draft[kind.draftVersion] || draft[kind.draftText])
  const loading = reader.state.kind === 'loading'

  function applyVersion() {
    if (version === null) return
    onUse({ [kind.draftVersion]: version, [kind.draftText]: text ?? '' }, kind.draftVersion)
  }

  return <>
    <div className="home-page__record-actions">
      <button ref={reader.opener} className="home-page__record-action" type="button" aria-expanded={reader.open}
        aria-controls={reader.open ? reader.panelId : undefined} aria-disabled={loading}
        onClick={() => {
          if (!loading) void reader.load()
        }}>Read saved version</button>
    </div>
    {reader.open && <section id={reader.panelId} aria-labelledby={`${reader.panelId}-title`}
      className="posting-match posting-match__panel" onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.stopPropagation(); reader.close() }
      }}>
      <div className="posting-match__heading">
        <h3 ref={reader.heading} id={`${reader.panelId}-title`} tabIndex={-1}>Saved material to reuse</h3>
        <button type="button" className="home-page__record-action" onClick={reader.close}>Close saved version</button>
      </div>
      {reader.state.kind === 'loading' && <p role="status">Reading saved version…</p>}
      {reader.state.kind === 'error' && <p role="alert" className="posting-match__error">{unreadable}</p>}
      {version !== null && <>
        <p>{choice.label}</p>
        <p>{text !== null ? 'The version name and saved text will be copied.' : savedText === null
          ? 'Only the version name will be copied.'
          : 'The saved text has no visible characters. Only the version name will be copied.'}</p>
        <button className="home-page__record-action" type="button" onClick={applyVersion}>
          {hasDraft ? `Replace draft ${kind.label}` : `Use saved ${kind.label} version`}
        </button>
      </>}
    </section>}
  </>
}

export function ApplicationMaterialVersionPicker({ sources, draft, onUse }: {
  sources: HomeOverview['applications']
  draft: ApplicationMaterialDraft
  onUse: (material: Partial<ApplicationMaterialDraft>, field: typeof kinds[number]['draftVersion']) => void
}) {
  const [selected, setSelected] = useState('')
  const choices = sources.flatMap(({ record, card_title }) => kinds.flatMap(kind => {
    const version = materialVersion(record[kind.version] ?? '')
    if (version === null) return []
    const applied = new Date(`${record.applied_on}T00:00:00Z`)
    const label = `${kind.label} · ${version} · ${card_title ?? 'Saved application'} · ${Number.isNaN(applied.getTime()) ? 'Date unavailable' : date.format(applied)}`
    return [{
      id: `${record.application_id}:${kind.version}`,
      label,
      labelKey: label.normalize('NFC').trim().replace(/\s+/g, ' '),
      kind, record,
    }]
  }))
  if (!choices.length) return null

  const duplicates = new Map<string, number>()
  for (const choice of choices) duplicates.set(choice.labelKey, (duplicates.get(choice.labelKey) ?? 0) + 1)
  const displayLabel = (item: Choice) => (duplicates.get(item.labelKey) ?? 0) > 1
    ? `${item.label} · Application ${item.record.application_id}`
    : item.label
  const choice = choices.find(item => item.id === selected)

  return <div className="home-page__application-material-field home-page__material-selection">
    <label>Saved material version (optional)<select value={choice?.id ?? ''} onChange={event => setSelected(event.target.value)}>
      <option value="">Choose a saved version</option>
      {choices.map(item => <option key={item.id} value={item.id}>
        {displayLabel(item)}
      </option>)}
    </select></label>
    {choice && <ReviewSavedMaterial key={choice.id} choice={{ ...choice, label: displayLabel(choice) }} draft={draft} onUse={(material, field) => {
      setSelected('')
      onUse(material, field)
    }} />}
  </div>
}
