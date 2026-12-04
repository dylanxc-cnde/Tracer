import { useEffect, useRef, useState } from 'react'
import { useFirstVisitLanguage } from '../../../firstVisitLanguage'
import { IconDotsVertical, IconPlus, IconRefresh } from '@tabler/icons-react'
import { getSettings } from '../../../settings/api/settings'
import { providerBudgetFormatter } from '../../../settings/providerBudget'
import type { AIProviderSettings, AITaskSettings, AppSettings } from '../../../settings/types/appSettings'
import { CreateAIProviderDialog } from './CreateAIProviderDialog'
import { ManageAIProviderDialog } from './ManageAIProviderDialog'
import type { ProviderOperation } from './ManageAIProviderDialog'
import { PostingParseSettings } from './PostingParseSettings'
import './ApiSettings.css'

function providerActionsId(providerKey: string) {
  return `settings-provider-actions-${providerKey}`
}

// This menu belongs to one provider row; it does not own settings or writes.
function ProviderActions({ provider, disabled, onManage }: {
  provider: AIProviderSettings
  disabled: boolean
  onManage: (provider: AIProviderSettings, mode: ProviderOperation) => void
}) {
  const { t } = useFirstVisitLanguage()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const openAtEnd = useRef(false)
  const triggerId = providerActionsId(provider.provider_key)
  const menuId = `${triggerId}-menu`
  const actionLabels = { edit: t('editProvider'), key: t('replaceProviderKey'), delete: t('deleteProvider') }

  useEffect(() => {
    if (!open) return
    const items = rootRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    if (items?.length) items[openAtEnd.current ? items.length - 1 : 0].focus()
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismissOutside)
    return () => document.removeEventListener('pointerdown', dismissOutside)
  }, [open])

  return (
    <div ref={rootRef} className="api-settings__provider-actions"
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}
      onKeyDown={(event) => {
        if (!open) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          setOpen(false)
          triggerRef.current?.focus()
        } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault()
          const items = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])
          const index = items.findIndex((item) => item === document.activeElement)
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
            : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
          items[next]?.focus()
        }
      }}>
      <button ref={triggerRef} id={triggerId} type="button" className="api-settings__menu-trigger"
        aria-label={t('providerActionsFor').replace('{name}', () => provider.display_name)} aria-haspopup="menu"
        aria-expanded={open} aria-controls={open ? menuId : undefined} disabled={disabled}
        onClick={() => { openAtEnd.current = false; setOpen((current) => !current) }}
        onKeyDown={(event) => {
          if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            openAtEnd.current = event.key === 'ArrowUp'
            setOpen(true)
          }
        }}>
        <IconDotsVertical size={20} aria-hidden="true" />
      </button>
      {open && <div id={menuId} className="api-settings__menu" role="menu" aria-labelledby={triggerId}>
        {(['edit', 'key', 'delete'] as const).map((mode) => <button key={mode} type="button" role="menuitem"
          tabIndex={-1} className={mode === 'delete' ? 'api-settings__menu-delete' : undefined}
          onClick={() => { setOpen(false); onManage(provider, mode) }}>
          {actionLabels[mode]}
        </button>)}
      </div>}
    </div>
  )
}

export function ApiSettings() {
  const { language, t } = useFirstVisitLanguage()
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [notice, setNotice] = useState<'providerAdded' | 'providerUpdated' | 'providerDeleted' | 'providerKeyReplaced' | null>(null)
  const [modal, setModal] = useState<{ kind: 'create' } | { kind: 'manage'; provider: AIProviderSettings; mode: ProviderOperation } | null>(null)
  const [isTaskSaving, setIsTaskSaving] = useState(false)
  const [loadedVersion, setLoadedVersion] = useState(0)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const settingsRequest = useRef<Promise<AppSettings> | null>(null)
  // Coordinate local writers synchronously, including the render before disabled
  // controls appear. The backend remains authoritative across app instances.
  const activity = useRef<'refresh' | 'create' | 'manage' | 'task' | null>('refresh')
  const providers = settings?.ai.providers ?? null
  const isCreateOpen = modal?.kind === 'create'
  const busy = isLoading || modal !== null || isTaskSaving
  const isRefreshing = isLoading && loadAttempt > 0
  const budgetFormat = providerBudgetFormatter(language)

  useEffect(() => {
    let isActive = true
    const request = settingsRequest.current ??= getSettings()
    async function loadProviders() {
      try {
        const loaded = await request
        if (isActive) {
          setSettings(loaded)
          setLoadedVersion((version) => version + 1)
        }
      } catch {
        if (isActive) setLoadFailed(true)
      } finally {
        if (isActive) {
          activity.current = null
          setIsLoading(false)
        }
      }
    }
    void loadProviders()
    return () => { isActive = false }
  }, [loadAttempt])

  function handleRefresh() {
    if (activity.current !== null) return
    activity.current = 'refresh'
    setIsLoading(true)
    setLoadFailed(false)
    setNotice(null)
    settingsRequest.current = null
    setLoadAttempt((attempt) => attempt + 1)
  }

  function handleCreated(provider: AIProviderSettings) {
    setSettings((current) => current === null ? current : {
      ...current, ai: { ...current.ai, providers: [...current.ai.providers, provider] },
    })
    closeModal()
    setNotice('providerAdded')
  }

  async function readSavedSettings() {
    const loaded = await getSettings({ fresh: true })
    setSettings(loaded)
    return loaded.ai
  }

  function closeModal() {
    activity.current = null
    setModal(null)
  }

  function openManage(provider: AIProviderSettings, mode: ProviderOperation) {
    if (activity.current !== null || loadFailed || settings === null) return
    activity.current = 'manage'
    setNotice(null)
    setModal({ kind: 'manage', provider, mode })
  }

  function handleUpdated(provider: AIProviderSettings) {
    setSettings((current) => current === null ? current : {
      ...current, ai: { ...current.ai, providers: current.ai.providers.map((item) => item.provider_key === provider.provider_key ? provider : item) },
    })
    closeModal()
    setNotice('providerUpdated')
  }

  function handleDeleted(providerKey: string) {
    setSettings((current) => current === null ? current : {
      ...current, ai: { ...current.ai, providers: current.ai.providers.filter((item) => item.provider_key !== providerKey) },
    })
    closeModal()
    setNotice('providerDeleted')
  }

  function beginParsingRequest() {
    if (activity.current !== null || loadFailed || settings === null) return false
    activity.current = 'task'
    setIsTaskSaving(true)
    setNotice(null)
    return true
  }

  function handleTaskSaved(selection: AITaskSettings | null) {
    setSettings((current) => {
      if (current === null) return current
      let tasks = selection === null
        ? current.ai.tasks.filter((task) => task.task !== 'posting_parse')
        : current.ai.tasks
      if (selection !== null) {
        tasks = tasks.some((task) => task.task === 'posting_parse')
          ? tasks.map((task) => task.task === 'posting_parse' ? selection : task)
          : [...tasks, selection]
      }
      return { ...current, ai: { ...current.ai, tasks } }
    })
  }

  return (
    <section className="api-settings" aria-labelledby="settings-providers-title">
      <header className="api-settings__header">
        <h2 id="settings-providers-title" className="api-settings__section-title">{t('providers')}</h2>
        <div className="api-settings__actions">
          <button id="settings-refresh-providers" type="button" className="api-settings__refresh" aria-label={t('refreshProviders')}
            aria-describedby={loadFailed ? 'settings-provider-load-error' : undefined} aria-disabled={isRefreshing || undefined}
            title={t('refreshApi')} disabled={busy && !isRefreshing} onClick={handleRefresh}>
            <IconRefresh size={20} aria-hidden="true" />
            {loadFailed && <span>{t('refreshProviders')}</span>}
          </button>
          {/* Keep the modal's opener focusable for restoration. Native modality
              and the synchronous activity guard still block background writes. */}
          <button type="button" className="button--primary api-settings__add"
            disabled={isLoading || isTaskSaving || (modal !== null && !isCreateOpen) || loadFailed || providers === null}
            onClick={() => {
              if (activity.current !== null) return
              activity.current = 'create'
              setNotice(null)
              setModal({ kind: 'create' })
            }}>
            <IconPlus size={18} aria-hidden="true" /> {t('addProvider')}
          </button>
        </div>
      </header>
      {loadFailed && <p id="settings-provider-load-error" className="api-settings__error" role="alert">
        {t(providers === null ? 'providerCheckFailed' : 'providerListStale')}
      </p>}
      {notice && <p className="api-settings__notice" role="status">{t(notice)}</p>}
      {isLoading && <p className="api-settings__notice" role="status">{t('loadProviders')}</p>}
      <div className="api-settings__group" aria-busy={isLoading}>
        {providers?.length === 0 && !isLoading && (
          <p className="api-settings__empty">{t('noProviders')}</p>
        )}
        {providers !== null && providers.length > 0 && (
          <ul className="api-settings__list" aria-label={t('savedProviders')}>
            {providers.map((provider) => (
              <li key={provider.provider_key} className="api-settings__row">
                <div className="api-settings__identity">
                  <h3>{provider.display_name}</h3>
                  <p>{provider.provider === 'openai' ? 'OpenAI' : 'DeepSeek'}</p>
                </div>
                <div className="api-settings__budget">
                  <span>{t('monthlyBudgetUsd')}</span>
                  <p>{provider.monthly_budget_usd === null ? t('providerBudgetUnset') : budgetFormat.format(provider.monthly_budget_usd)}</p>
                </div>
                <ProviderActions provider={provider} onManage={openManage}
                  disabled={isLoading || isTaskSaving || loadFailed || (modal !== null && !(modal.kind === 'manage' && modal.provider.provider_key === provider.provider_key))} />
              </li>
            ))}
          </ul>
        )}
      </div>
      {isCreateOpen && <CreateAIProviderDialog onCreated={handleCreated}
        onCheckProviders={async () => (await readSavedSettings()).providers} onClose={closeModal} />}
      {modal?.kind === 'manage' && <ManageAIProviderDialog provider={modal.provider} mode={modal.mode}
        returnFocusId={providerActionsId(modal.provider.provider_key)}
        references={settings?.ai.tasks.filter((task) => task.provider_key === modal.provider.provider_key) ?? []}
        onUpdated={handleUpdated} onDeleted={handleDeleted} onCheckProviders={async () => (await readSavedSettings()).providers} onClose={closeModal}
        onRefreshProviders={() => { closeModal(); handleRefresh() }}
        onKeyReplaced={() => { closeModal(); setNotice('providerKeyReplaced') }} />}
      {settings !== null && <PostingParseSettings key={loadedVersion} providers={settings.ai.providers} tasks={settings.ai.tasks}
        disabled={busy || loadFailed} onBegin={beginParsingRequest} onSaved={handleTaskSaved}
        onReadSaved={async () => (await readSavedSettings()).tasks.find((task) => task.task === 'posting_parse') ?? null}
        onEnd={() => { activity.current = null; setIsTaskSaving(false) }} />}
    </section>
  )
}
