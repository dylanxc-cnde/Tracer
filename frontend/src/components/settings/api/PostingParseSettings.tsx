import { useFirstVisitLanguage } from '../../../firstVisitLanguage'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { clearPostingParseSettings, updatePostingParseSettings } from '../../../settings/api/settings'
import type { AIProviderSettings, AITaskSettings } from '../../../settings/types/appSettings'
import './PostingParseSettings.css'

type Props = {
  providers: AIProviderSettings[]
  tasks: AITaskSettings[]
  disabled: boolean
  onBegin: () => boolean
  onEnd: () => void
  onSaved: (selection: AITaskSettings | null) => void
  onReadSaved: () => Promise<AITaskSettings | null>
}

type ParseError = 'parseProviderRequired' | 'parseModelRequired' | 'parseSaveUncertain' | 'parseReadFailed'
type ParseNotice = 'parseSaved' | 'parseCleared' | 'parseDraftStillHere'

export function PostingParseSettings({ providers, tasks, disabled, onBegin, onEnd, onSaved, onReadSaved }: Props) {
  const { t } = useFirstVisitLanguage()
  const selection = tasks.find((task) => task.task === 'posting_parse') ?? null
  const supported = providers.filter((provider) => provider.provider === 'openai')
  const supportedSelection = supported.some((provider) => provider.provider_key === selection?.provider_key)
  const [providerKey, setProviderKey] = useState(supportedSelection ? selection?.provider_key ?? '' : '')
  const [model, setModel] = useState(selection?.model ?? '')
  const [isEditing, setIsEditing] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isReading, setIsReading] = useState(false)
  const [error, setError] = useState<ParseError | null>(null)
  const [notice, setNotice] = useState<ParseNotice | null>(null)
  const [unconfirmed, setUnconfirmed] = useState<{ selection: Pick<AITaskSettings, 'provider_key' | 'model'> | null } | null>(null)
  const isMounted = useRef(false)
  const isSubmitting = useRef(false)
  const formRef = useRef<HTMLFormElement>(null)
  const editRef = useRef<HTMLButtonElement>(null)
  const readRef = useRef<HTMLButtonElement>(null)
  const draftNoticeRef = useRef<HTMLParagraphElement>(null)
  const wasEditing = useRef(false)
  const changed = providerKey !== (selection?.provider_key ?? '') || model.trim() !== (selection?.model ?? '')
  const blocked = disabled || isSaving || isReading
  const controlsLocked = blocked || unconfirmed !== null

  useEffect(() => {
    isMounted.current = true
    return () => { isMounted.current = false }
  }, [])

  useEffect(() => {
    if (isEditing) {
      const target = formRef.current?.querySelector<HTMLElement>('#posting-parse-provider:not(:disabled)') ?? formRef.current
      target?.focus()
    } else if (wasEditing.current) editRef.current?.focus()
    wasEditing.current = isEditing
  }, [isEditing])

  useEffect(() => {
    if (blocked) return
    if (unconfirmed) readRef.current?.focus()
    else if (notice === 'parseDraftStillHere') draftNoticeRef.current?.focus()
  }, [blocked, notice, unconfirmed])

  function startDraft() {
    if (isSubmitting.current || disabled) return
    setProviderKey(supportedSelection ? selection?.provider_key ?? '' : '')
    setModel(selection?.model ?? '')
    setError(null)
    setNotice(null)
    setIsEditing(true)
  }

  function cancelDraft() {
    if (isSubmitting.current || disabled) return
    setProviderKey(supportedSelection ? selection?.provider_key ?? '' : '')
    setModel(selection?.model ?? '')
    setError(null)
    setNotice(null)
    setUnconfirmed(null)
    setIsEditing(false)
  }

  function showSavedSelection(saved: AITaskSettings | null) {
    setProviderKey(saved?.provider_key ?? '')
    setModel(saved?.model ?? '')
    setNotice(saved === null ? 'parseCleared' : 'parseSaved')
    setIsEditing(false)
  }

  async function saveSelection(clear: boolean) {
    if (isSubmitting.current || controlsLocked || !isEditing) return
    setError(null)
    setNotice(null)
    if (!clear && !supported.some((provider) => provider.provider_key === providerKey)) {
      setError('parseProviderRequired')
      formRef.current?.querySelector<HTMLElement>('#posting-parse-provider')?.focus()
      return
    }
    if (!clear && !model.trim()) {
      setError('parseModelRequired')
      formRef.current?.querySelector<HTMLElement>('#posting-parse-model')?.focus()
      return
    }
    if (clear && selection === null) return
    if (!onBegin()) return
    isSubmitting.current = true
    setIsSaving(true)
    const attempted = clear ? null : { provider_key: providerKey, model: model.trim() }
    try {
      let saved: AITaskSettings | null = null
      if (attempted === null) await clearPostingParseSettings()
      else saved = await updatePostingParseSettings(attempted)
      if (isMounted.current) {
        onSaved(saved)
        showSavedSelection(saved)
      }
    } catch {
      if (isMounted.current) {
        setUnconfirmed({ selection: attempted })
        setError('parseSaveUncertain')
      }
    } finally {
      isSubmitting.current = false
      if (isMounted.current) {
        setIsSaving(false)
        onEnd()
      }
    }
  }

  async function readSavedSelection() {
    if (isSubmitting.current || blocked || !unconfirmed || !onBegin()) return
    isSubmitting.current = true
    setIsReading(true)
    try {
      const saved = await onReadSaved()
      if (!isMounted.current) return
      const attempted = unconfirmed.selection
      const matches = attempted === null ? saved === null
        : saved?.provider_key === attempted.provider_key && saved.model === attempted.model
      setUnconfirmed(null)
      setError(null)
      if (matches) showSavedSelection(saved)
      else setNotice('parseDraftStillHere')
    } catch {
      if (isMounted.current) setError('parseReadFailed')
    } finally {
      isSubmitting.current = false
      if (isMounted.current) {
        setIsReading(false)
        onEnd()
      }
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void saveSelection(false)
  }

  return (
    <section className="posting-parse-settings" aria-labelledby="posting-parse-title">
      <div className="posting-parse-settings__header">
        <h2 id="posting-parse-title" className="api-settings__section-title">{t('parsing')}</h2>
        <button id="posting-parse-edit" ref={editRef} type="button" disabled={blocked || isEditing} onClick={startDraft}
          aria-expanded={isEditing} aria-controls={isEditing ? 'posting-parse-draft' : undefined}>{t('editParsing')}</button>
      </div>
      <div className="posting-parse-settings__summary">
        <p className="posting-parse-settings__label">{t('parseCurrent')}</p>
        <p className="posting-parse-settings__baseline">{selection === null
          ? t('parseDefaults')
          : providers.find((provider) => provider.provider_key === selection.provider_key)?.display_name ?? t('parseUnavailableProvider')}</p>
        {selection !== null && <p className="posting-parse-settings__model">{selection.model}</p>}
        <p>{t('parseSavedLocally')}</p>
        <p>{t('parseCharges')}</p>
        {selection !== null && !supportedSelection && <p role="alert" className="posting-parse-settings__error">{t('parseUnsupported')}</p>}
        {supported.length === 0 && <p>{t('noOpenAI')}</p>}
        {notice && notice !== 'parseDraftStillHere' && <p role="status">{t(notice)}</p>}
      </div>
      {isEditing && <form id="posting-parse-draft" ref={formRef} className="posting-parse-settings__form" noValidate
        tabIndex={-1} aria-labelledby="posting-parse-draft-title" onSubmit={handleSubmit} aria-busy={isSaving || isReading}>
        <h3 id="posting-parse-draft-title" className="posting-parse-settings__draft-title">{t('parseDraft')}</h3>
        <div className="posting-parse-settings__fields">
          <label htmlFor="posting-parse-provider">{t('parseProvider')}
            <select id="posting-parse-provider" value={providerKey} disabled={controlsLocked || supported.length === 0}
              aria-invalid={error === 'parseProviderRequired' || undefined}
              aria-describedby={error === 'parseProviderRequired' ? 'posting-parse-error' : undefined}
              onChange={(event) => { setProviderKey(event.target.value); setError(null); setNotice(null) }}>
              <option value="">{t('parseChooseProvider')}</option>
              {supported.map((provider) => <option key={provider.provider_key} value={provider.provider_key}>{provider.display_name}</option>)}
            </select>
          </label>
          <label htmlFor="posting-parse-model">{t('parseModel')}
            <input id="posting-parse-model" value={model} disabled={controlsLocked || supported.length === 0} required
              aria-invalid={error === 'parseModelRequired' || undefined}
              autoComplete="off" spellCheck={false}
              aria-describedby={error === 'parseModelRequired' ? 'posting-parse-model-help posting-parse-error' : 'posting-parse-model-help'}
              onChange={(event) => { setModel(event.target.value); setError(null); setNotice(null) }} />
          </label>
        </div>
        <p id="posting-parse-model-help">{t('parseModelHelp')}</p>
        <details className="posting-parse-settings__technical">
          <summary>{t('parseDetails')}</summary>
          <p>{t('parseAvailability')}</p>
          <p>{t('parseClearHelp')}</p>
        </details>
        {error && <p id="posting-parse-error" role="alert" className="posting-parse-settings__error">{t(error)}</p>}
        {isSaving && <p role="status">{t('parseSaving')}</p>}
        {isReading && <p role="status">{t('parseReading')}</p>}
        {notice === 'parseDraftStillHere' && <p ref={draftNoticeRef} role="status" tabIndex={-1}>{t(notice)}</p>}
        <div className="posting-parse-settings__actions">
          {unconfirmed && <button ref={readRef} type="button" className="button--primary" disabled={blocked}
            aria-describedby="posting-parse-error" onClick={() => void readSavedSelection()}>{t('parseRead')}</button>}
          <button type="submit" className="button--primary" disabled={controlsLocked || !changed || supported.length === 0}>{t('parseSave')}</button>
          <button type="button" disabled={blocked} onClick={cancelDraft}>{t('parseCancel')}</button>
          <button type="button" disabled={controlsLocked || selection === null} onClick={() => { void saveSelection(true) }}>{t('parseUseDefaults')}</button>
        </div>
      </form>}
    </section>
  )
}
