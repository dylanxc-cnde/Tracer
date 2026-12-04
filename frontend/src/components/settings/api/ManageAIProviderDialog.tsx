import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { IconX } from '@tabler/icons-react'
import { useFirstVisitLanguage } from '../../../firstVisitLanguage'
import { AISettingsWriteError, deleteAIProvider, replaceAIProviderKey, updateAIProvider } from '../../../settings/api/settings'
import { parseProviderBudget, providerBudgetInput } from '../../../settings/providerBudget'
import type { AIProviderSettings, AITaskSettings } from '../../../settings/types/appSettings'
import './ManageAIProviderDialog.css'

export type ProviderOperation = 'edit' | 'key' | 'delete'

type Props = {
  provider: AIProviderSettings
  mode: ProviderOperation
  returnFocusId: string
  references: AITaskSettings[]
  onUpdated: (provider: AIProviderSettings) => void
  onDeleted: (providerKey: string) => void
  onKeyReplaced: () => void
  onCheckProviders: () => Promise<AIProviderSettings[]>
  onRefreshProviders: () => void
  onClose: () => void
}

export function ManageAIProviderDialog({ provider, mode, returnFocusId, references, onUpdated, onDeleted, onKeyReplaced, onCheckProviders, onRefreshProviders, onClose }: Props) {
  const { language, t } = useFirstVisitLanguage()
  const [displayName, setDisplayName] = useState(provider.display_name)
  const [budget, setBudget] = useState(() => providerBudgetInput(provider.monthly_budget_usd, language))
  const [apiKey, setApiKey] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isChecking, setIsChecking] = useState(false)
  const [error, setError] = useState<{ message: string; action?: 'retry' | 'refresh' | 'correct' } | null>(null)
  const [editCheck, setEditCheck] = useState<'needed' | 'failed' | 'missing' | AIProviderSettings | null>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const dismissFocusId = useRef<string | null>(null)
  const isMounted = useRef(false)
  const isSubmitting = useRef(false)
  const editing = mode === 'edit'
  const replacingKey = mode === 'key'
  const deleting = mode === 'delete'
  const title = t(editing ? 'editProvider' : replacingKey ? 'replaceProviderKey' : 'deleteProvider')
  const closeLabel = t(editing ? 'closeEditProvider' : replacingKey ? 'closeReplaceProviderKey' : 'closeDeleteProvider')
  const errorAction = error?.action
  const refreshRequired = errorAction === 'refresh'
  const deleteBlocked = deleting && references.length > 0
  const usedForParsing = references.some((selection) => selection.task === 'posting_parse')
  const busy = isSaving || isChecking
  const needsCheck = editCheck === 'needed' || editCheck === 'failed'
  const editBlocked = needsCheck || editCheck === 'missing'
  const monthlyBudget = parseProviderBudget(budget, language)

  useEffect(() => {
    isMounted.current = true
    const dialog = dialogRef.current
    dialog?.showModal()
    dialog?.querySelector<HTMLElement>('input:not(:disabled), #manage-provider-open-parsing')?.focus()
    return () => {
      isMounted.current = false
      dialog?.close()
      const trigger = document.getElementById(dismissFocusId.current ?? returnFocusId)
      const target = trigger && !trigger.matches(':disabled') ? trigger : document.getElementById('settings-refresh-providers')
      target?.focus()
    }
  }, [returnFocusId])

  useEffect(() => {
    if (busy || (editCheck === null && !errorAction)) return
    const nextControl = needsCheck ? '#manage-provider-check'
      : editCheck === 'missing' ? '#manage-provider-cancel'
      : errorAction === 'correct' ? '#manage-provider-key' : '#manage-provider-submit'
    dialogRef.current?.querySelector<HTMLElement>(nextControl)?.focus()
  }, [busy, editCheck, errorAction, needsCheck])

  function handleClose() {
    if (!isSubmitting.current) onClose()
  }

  function goToParsingSettings() {
    dismissFocusId.current = document.getElementById('posting-parse-draft') ? 'posting-parse-draft' : 'posting-parse-edit'
    handleClose()
  }

  async function handleCheck() {
    if (isSubmitting.current) return
    isSubmitting.current = true
    setIsChecking(true)
    try {
      const providers = await onCheckProviders()
      if (!isMounted.current) return
      const saved = providers.find((item) => item.provider_key === provider.provider_key)
      if (saved?.provider === provider.provider && saved.display_name === displayName.trim()
        && saved.monthly_budget_usd === monthlyBudget) {
        onUpdated(saved)
      } else {
        setEditCheck(saved?.provider === provider.provider ? saved : 'missing')
      }
    } catch {
      if (isMounted.current) setEditCheck('failed')
    } finally {
      isSubmitting.current = false
      if (isMounted.current) setIsChecking(false)
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isSubmitting.current || editBlocked || deleteBlocked || refreshRequired) return
    setError(null)
    setEditCheck(null)
    let invalidField: string | null = null
    let message: string | null = null
    if (editing && !displayName.trim()) {
      invalidField = 'manage-provider-name'
      message = t('providerNameRequired')
    } else if (editing && monthlyBudget !== null && (!Number.isFinite(monthlyBudget) || monthlyBudget < 0)) {
      invalidField = 'manage-provider-budget'
      message = t('providerBudgetInvalid')
    } else if (replacingKey && !apiKey.trim()) {
      invalidField = 'manage-provider-key'
      message = t('providerKeyRequired')
    } else if (deleting && !confirmed) {
      invalidField = 'manage-provider-confirm-delete'
      message = t('deleteProviderRequired')
    }
    if (message) {
      setError({ message })
      dialogRef.current?.querySelector<HTMLElement>(`#${invalidField}`)?.focus()
      return
    }

    // This synchronous guard covers repeated events before disabled controls render.
    isSubmitting.current = true
    setIsSaving(true)
    try {
      if (editing) {
        const updated = await updateAIProvider(provider.provider_key, {
          display_name: displayName.trim(), monthly_budget_usd: monthlyBudget,
        })
        if (updated.provider !== provider.provider) {
          throw new Error('Could not confirm the settings change. Refresh Settings before trying again.')
        }
        if (isMounted.current) onUpdated(updated)
      } else if (replacingKey) {
        await replaceAIProviderKey(provider.provider_key, { api_key: apiKey })
        if (isMounted.current) onKeyReplaced()
      } else {
        await deleteAIProvider(provider.provider_key)
        if (isMounted.current) onDeleted(provider.provider_key)
      }
    } catch (caught) {
      if (isMounted.current) {
        const status = caught instanceof AISettingsWriteError ? caught.status : undefined
        if (editing) setEditCheck('needed')
        else if (replacingKey) {
          if (status === 404) setError({ message: t('providerMissing'), action: 'refresh' })
          else if (status === 422) setError({ message: t('providerKeyInvalid'), action: 'correct' })
          else setError({ message: t('providerKeyUncertain'), action: 'retry' })
        } else setError({
          message: t(status === 404 ? 'providerMissing' : status === 409 ? 'providerInUse' : 'providerDeleteUncertain'),
          action: 'refresh',
        })
      }
    } finally {
      isSubmitting.current = false
      if (isMounted.current) setIsSaving(false)
    }
  }

  const actionLabel = editing ? t('saveProviderChanges')
    : refreshRequired ? t('refreshProviders') : errorAction === 'retry' ? t('retry') : title

  return (
    <dialog ref={dialogRef} className="manage-provider-dialog" aria-labelledby="manage-provider-title"
      aria-describedby="manage-provider-description" onCancel={(event) => { event.preventDefault(); handleClose() }}>
      <header className="manage-provider-dialog__header">
        <h2 id="manage-provider-title">{title}</h2>
        <button type="button" className="manage-provider-dialog__close" aria-label={closeLabel}
          disabled={busy} onClick={handleClose}><IconX size={20} aria-hidden="true" /></button>
      </header>
      <form noValidate aria-busy={busy} onSubmit={handleSubmit}>
        <div className="manage-provider-dialog__fields">
          <p id="manage-provider-description">{provider.display_name} · {provider.provider === 'openai' ? 'OpenAI' : 'DeepSeek'}</p>
          {editing && <>
            <label htmlFor="manage-provider-name">{t('display_name')}
              <input id="manage-provider-name" value={displayName} disabled={busy || editBlocked} required
                autoComplete="off" onChange={(event) => setDisplayName(event.target.value)} />
            </label>
            <label htmlFor="manage-provider-budget">{t('providerBudget')}
              <input id="manage-provider-budget" type="text" inputMode="decimal" lang={language}
                aria-describedby="manage-provider-budget-help" value={budget} disabled={busy || editBlocked}
                onChange={(event) => setBudget(event.target.value)} />
            </label>
            <p id="manage-provider-budget-help">{t('providerBudgetHelp')}</p>
          </>}
          {replacingKey && <>
            <label htmlFor="manage-provider-key">{t('newProviderKey')}
              <input id="manage-provider-key" type="password" value={apiKey} disabled={busy || refreshRequired} required
                aria-describedby={errorAction === 'correct' ? 'manage-provider-key-help manage-provider-error' : 'manage-provider-key-help'}
                autoComplete="new-password" spellCheck={false} autoCapitalize="none"
                onChange={(event) => setApiKey(event.target.value)} />
            </label>
            <p id="manage-provider-key-help">{t('replaceProviderKeyHelp')}</p>
          </>}
          {deleteBlocked && <p id="manage-provider-in-use" role="alert">
            {t(references.every((selection) => selection.task === 'posting_parse') ? 'providerUsedForParsing' : 'providerInUse')}
          </p>}
          {deleting && !deleteBlocked && <>
            <p id="manage-provider-delete-help">{t('deleteProviderHelp')}</p>
            <label className="manage-provider-dialog__confirmation" htmlFor="manage-provider-confirm-delete">
              <input id="manage-provider-confirm-delete" type="checkbox" checked={confirmed} disabled={busy || refreshRequired}
                aria-describedby="manage-provider-delete-help" onChange={(event) => setConfirmed(event.target.checked)} />
              {t('deleteProviderConfirmation')}
            </label>
          </>}
          {error && <div id="manage-provider-error" className="manage-provider-dialog__error" role="alert"><p>{error.message}</p></div>}
          {needsCheck && <div className="manage-provider-dialog__error">
            <p role="alert">{t(editCheck === 'failed' ? 'providerCheckFailed' : 'providerEditUncertain')}</p>
            <button id="manage-provider-check" type="button" disabled={busy} onClick={() => void handleCheck()}>{t('providerCheck')}</button>
          </div>}
          {editCheck === 'missing' && <p role="alert">{t('providerMissing')}</p>}
          {editCheck && typeof editCheck === 'object' && <div role="status">
            <strong>{t('savedProvider')}</strong>
            <p>{editCheck.display_name}</p>
            <p>{editCheck.monthly_budget_usd === null ? t('providerBudgetUnset')
              : `${providerBudgetInput(editCheck.monthly_budget_usd, language)} USD`}</p>
          </div>}
          {isChecking && <p role="status">{t('providerReading')}</p>}
          {isSaving && <p role="status">{t(deleting ? 'deletingProvider' : replacingKey ? 'providerKeySaving' : 'providerSaving')}</p>}
        </div>
        <footer className="manage-provider-dialog__footer">
          <button id="manage-provider-cancel" type="button" disabled={busy} onClick={handleClose}>{t('cancelProvider')}</button>
          {deleteBlocked && usedForParsing && <button id="manage-provider-open-parsing" type="button" className="button--primary"
            aria-describedby="manage-provider-in-use" onClick={goToParsingSettings}>{t('goToParsing')}</button>}
          {!deleteBlocked && <button id="manage-provider-submit" type={refreshRequired ? 'button' : 'submit'}
            className={deleting && !refreshRequired ? 'manage-provider-dialog__delete' : 'button--primary'}
            aria-describedby={errorAction === 'retry' || refreshRequired ? 'manage-provider-error' : undefined}
            onClick={refreshRequired ? onRefreshProviders : undefined}
            disabled={busy || editBlocked || (deleting && !refreshRequired && !confirmed)}>
            {isSaving ? t('providerSavingButton') : actionLabel}
          </button>}
        </footer>
      </form>
    </dialog>
  )
}
