import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { IconX } from '@tabler/icons-react'
import { createAIProvider, ProviderCreationError } from '../../../settings/api/settings'
import { useFirstVisitLanguage } from '../../../firstVisitLanguage'
import type { AIProvider, AIProviderSettings } from '../../../settings/types/appSettings'
import './CreateAIProviderDialog.css'

type CreateAIProviderDialogProps = {
  onCreated: (provider: AIProviderSettings) => void
  onCheckProviders: () => Promise<AIProviderSettings[]>
  onClose: () => void
}

type FormError = 'providerNameRequired' | 'providerKeyRequired' | 'providerBudgetInvalid'
  | ProviderCreationError['kind'] | 'providerCheckFailed'

export function CreateAIProviderDialog({ onCreated, onCheckProviders, onClose }: CreateAIProviderDialogProps) {
  const { language, t } = useFirstVisitLanguage()
  const [provider, setProvider] = useState<AIProvider>('openai')
  const [displayName, setDisplayName] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [budget, setBudget] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [isChecking, setIsChecking] = useState(false)
  const [error, setError] = useState<FormError | null>(null)
  const [checkedProviders, setCheckedProviders] = useState<AIProviderSettings[] | null>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const checkButton = useRef<HTMLButtonElement>(null)
  const checkedList = useRef<HTMLDivElement>(null)
  const submitButton = useRef<HTMLButtonElement>(null)
  const isMounted = useRef(false)
  const isSubmitting = useRef(false)
  const needsCheck = error === 'providerUncertain' || error === 'providerCleanupFailed'
    || error === 'providerSettingsFailed' || error === 'providerCheckFailed'
  const busy = isSaving || isChecking

  useEffect(() => {
    isMounted.current = true
    const dialog = dialogRef.current
    const previousFocus = document.activeElement
    dialog?.showModal()
    dialog?.querySelector('select')?.focus()
    return () => {
      isMounted.current = false
      dialog?.close()
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus()
    }
  }, [])

  useEffect(() => {
    if (busy) return
    if (needsCheck) checkButton.current?.focus()
    else if (checkedProviders) checkedList.current?.focus()
    else if (error === 'providerInvalid' || error === 'providerSaveFailed') submitButton.current?.focus()
  }, [busy, error, needsCheck, checkedProviders])

  function handleClose() {
    if (!isSubmitting.current) onClose()
  }

  async function handleCheckProviders() {
    if (isSubmitting.current) return
    isSubmitting.current = true
    setIsChecking(true)
    try {
      const providers = await onCheckProviders()
      if (isMounted.current) {
        setCheckedProviders(providers)
        setError(null)
      }
    } catch {
      if (isMounted.current) setError('providerCheckFailed')
    } finally {
      isSubmitting.current = false
      if (isMounted.current) setIsChecking(false)
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isSubmitting.current || needsCheck) return
    setError(null)
    setCheckedProviders(null)
    const amount = budget.trim()
    const decimal = language === 'de' || language === 'fr' ? amount.replace(',', '.') : amount
    const monthlyBudget = decimal === '' ? null : Number(decimal)
    let invalidField: string | null = null
    let validationError: FormError | null = null
    if (!displayName.trim()) {
      invalidField = 'provider-display-name'
      validationError = 'providerNameRequired'
    } else if (!apiKey.trim()) {
      invalidField = 'provider-api-key'
      validationError = 'providerKeyRequired'
    } else if (monthlyBudget !== null && (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(decimal)
      || !Number.isFinite(monthlyBudget) || monthlyBudget < 0)) {
      invalidField = 'provider-budget'
      validationError = 'providerBudgetInvalid'
    }
    if (validationError) {
      setError(validationError)
      dialogRef.current?.querySelector<HTMLElement>(`#${invalidField}`)?.focus()
      return
    }

    // Block a second submit/close immediately, before React renders disabled controls.
    isSubmitting.current = true
    setIsSaving(true)
    try {
      const created = await createAIProvider({
        provider,
        display_name: displayName.trim(),
        api_key: apiKey,
        monthly_budget_usd: monthlyBudget,
      })
      if (isMounted.current) onCreated(created)
    } catch (caught) {
      if (isMounted.current) setError(caught instanceof ProviderCreationError ? caught.kind : 'providerUncertain')
    } finally {
      isSubmitting.current = false
      if (isMounted.current) setIsSaving(false)
    }
  }

  return (
    <dialog ref={dialogRef} className="create-provider-dialog"
      aria-labelledby="create-provider-title" aria-describedby="create-provider-description"
      onCancel={(event) => { event.preventDefault(); handleClose() }}>
      <header className="create-provider-dialog__header">
        <h2 id="create-provider-title">{t('addProvider')}</h2>
        <button type="button" className="create-provider-dialog__close" aria-label={t('closeAddProvider')}
          disabled={busy} onClick={handleClose}><IconX size={20} aria-hidden="true" /></button>
      </header>
      <form className="create-provider-dialog__form" noValidate aria-busy={busy} onSubmit={handleSubmit}>
        <div className="create-provider-dialog__fields">
          <p id="create-provider-description">{t('addProviderHelp')}</p>
          <label htmlFor="provider-platform">{t('providerPlatform')}
            <select id="provider-platform" value={provider} disabled={busy} onChange={(event) => {
              const value = event.target.value
              if (value === 'openai' || value === 'deepseek') setProvider(value)
            }}>
              <option value="openai">OpenAI</option>
              <option value="deepseek">DeepSeek</option>
            </select>
          </label>
          <label htmlFor="provider-display-name">{t('display_name')}
            <input id="provider-display-name" value={displayName} required disabled={busy}
              autoComplete="off" onChange={(event) => setDisplayName(event.target.value)} />
          </label>
          <label htmlFor="provider-api-key">{t('providerKey')}
            <input id="provider-api-key" type="password" value={apiKey} required disabled={busy}
              autoComplete="new-password" spellCheck={false} autoCapitalize="none"
              aria-describedby="provider-key-help" onChange={(event) => setApiKey(event.target.value)} />
          </label>
          <p id="provider-key-help" className="create-provider-dialog__help">{t('providerKeyHelp')}</p>
          <label htmlFor="provider-budget">{t('providerBudget')}
            <input id="provider-budget" type="text" inputMode="decimal" lang={language}
              value={budget} disabled={busy} aria-describedby="provider-budget-help"
              onChange={(event) => setBudget(event.target.value)} />
          </label>
          <p id="provider-budget-help" className="create-provider-dialog__help">{t('providerBudgetHelp')}</p>
          {error && <div className="create-provider-dialog__error">
            <p role="alert">{t(error)}</p>
            {needsCheck && <button ref={checkButton} type="button" disabled={isChecking} onClick={() => void handleCheckProviders()}>
              {t(isChecking ? 'loadProviders' : 'providerCheck')}
            </button>}
          </div>}
          {checkedProviders && <div className="create-provider-dialog__checked" ref={checkedList} role="region" tabIndex={-1} aria-labelledby="checked-providers-title">
            <strong id="checked-providers-title">{t('savedProviders')}</strong>
            {checkedProviders.length === 0 ? <p>{t('providersEmpty')}</p> : <ul>
              {checkedProviders.map((item) => <li key={item.provider_key}>
                <bdi>{item.display_name}</bdi> · {item.provider === 'openai' ? 'OpenAI' : 'DeepSeek'}
              </li>)}
            </ul>}
          </div>}
          {isSaving && <p role="status">{t('providerSaving')}</p>}
        </div>
        <footer className="create-provider-dialog__footer">
          <button type="button" disabled={busy} onClick={handleClose}>{t('cancelProvider')}</button>
          <button ref={submitButton} type="submit" className="button--primary" disabled={busy || needsCheck}>
            {t(isSaving ? 'providerSavingButton' : 'addProvider')}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
