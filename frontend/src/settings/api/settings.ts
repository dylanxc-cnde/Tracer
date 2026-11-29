import type {
  AIProviderSettings,
  AITaskSettings,
  AppSettings,
  CreateAIProviderRequest,
  ReplaceAIProviderKeyRequest,
  UpdateAIProviderRequest,
  UpdatePostingParseSettingsRequest,
  UpdateUserSettingsRequest,
  UserSettings,
} from '../types/appSettings'
import { firstVisibleGrapheme, isAvatarCharacter, normalizeVisibleText } from '../userAvatar.ts'

const API_BASE_URL = 'http://127.0.0.1:8000'
const profileRevisionHeader = 'X-Tracer-Profile-Revision'
const profileFields = ['display_name', 'surname', 'avatar_character'] as const

let initialSettings: { result: Promise<AppSettings>; claimed: boolean } | null = null
let nextAvatarObservation = 0
let acceptedAvatarObservation = 0
let acceptedProfileRevision: number | null = null
let userAvatar: string | null = null
const userAvatarListeners = new Set<() => void>()

export function readUserAvatar() {
  return userAvatar
}

export function subscribeUserAvatar(listener: () => void) {
  userAvatarListeners.add(listener)
  return () => { userAvatarListeners.delete(listener) }
}

function readProfileRevision(response: Response): number | null {
  const value = response.headers.get(profileRevisionHeader)
  if (value === null || !/^\d+$/.test(value)) return null
  const revision = Number(value)
  return Number.isSafeInteger(revision) ? revision : null
}

function publishUserAvatar(settings: AppSettings, observation: number, revision: number | null) {
  if (acceptedProfileRevision === null
    ? observation < acceptedAvatarObservation
    : revision === null || revision < acceptedProfileRevision) return false
  acceptedAvatarObservation = Math.max(observation, acceptedAvatarObservation)
  acceptedProfileRevision = revision
  const custom = normalizeVisibleText(settings.user.avatar_character)
  const avatar = custom && isAvatarCharacter(custom) ? custom : firstVisibleGrapheme(settings.user.surname)
  if (avatar !== userAvatar) {
    userAvatar = avatar
    userAvatarListeners.forEach(listener => listener())
  }
  return true
}

function isAppSettings(settings: unknown): settings is AppSettings {
  if (!isRecord(settings) || !isRecord(settings.user) || !isRecord(settings.ai)) return false
  const user = settings.user
  return (user.display_name === null || typeof user.display_name === 'string')
    && ['surname', 'avatar_character'].every(key => !(key in user) ||
      user[key] === null || typeof user[key] === 'string')
    && Array.isArray(settings.ai.providers) && settings.ai.providers.every(isProvider)
    && Array.isArray(settings.ai.tasks) && settings.ai.tasks.every(isTask)
}

function identityQuery(fields: readonly (keyof UserSettings)[]) {
  return fields.some(field => field === 'surname' || field === 'avatar_character')
    ? '?include_identity=true'
    : ''
}

async function loadSettings(query: string): Promise<{ settings: AppSettings; revision: number | null }> {
  try {
    const response = await fetch(`${API_BASE_URL}/settings${query}`, { method: 'GET', cache: 'no-store' })
    if (!response.ok) throw new Error('Settings unavailable')
    const settings: unknown = await response.json()
    if (!isAppSettings(settings)) throw new Error('Invalid settings response')
    return { settings, revision: readProfileRevision(response) }
  } catch {
    throw new Error('Could not load valid settings. Please try again.')
  }
}

function readSettings(requiredFields: readonly (keyof UserSettings)[] = []): Promise<AppSettings> {
  const observation = ++nextAvatarObservation
  return loadSettings(identityQuery(requiredFields)).then(({ settings, revision }) => {
    if (requiredFields.some(field => !Object.hasOwn(settings.user, field))) {
      throw new UserSettingsFieldsMissingError()
    }
    publishUserAvatar(settings, observation, revision)
    return settings
  })
}

export function getInitialSettings(): Promise<AppSettings> {
  if (initialSettings) return initialSettings.result
  const result = readSettings().finally(() => {
    if (initialSettings?.result === result) initialSettings = null
  })
  initialSettings = { result, claimed: false }
  return result
}

export function getSettings(): Promise<AppSettings> {
  // The first page can reuse a pending shell read. A different page can start its own read.
  if (initialSettings && !initialSettings.claimed) {
    initialSettings.claimed = true
    return initialSettings.result
  }
  return readSettings()
}

export function getSavedUserSettings(fields: readonly (keyof UserSettings)[]): Promise<AppSettings> {
  // Confirmation needs its own read and the server must return the fields being checked.
  return readSettings(fields)
}

export class UserSettingsFieldsMissingError extends Error {
  constructor() { super('The saved profile did not include every edited field. Your draft is still here.') }
}

export class UserSettingsConflictError extends Error {
  constructor() { super('The saved profile changed. Read the saved profile before saving your draft.') }
}

export class UserSettingsReceiptUncertainError extends Error {
  constructor() { super('Could not confirm your saved profile. Read the saved profile before trying again.') }
}

export async function updateUserSettings(
  request: UpdateUserSettingsRequest,
): Promise<AppSettings> {
  const observation = ++nextAvatarObservation
  const editedFields = profileFields.filter(field => request[field] !== undefined)
  let response: Response
  try {
    response = await fetch(`${API_BASE_URL}/settings/user${identityQuery(editedFields)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    })
  } catch {
    throw new UserSettingsReceiptUncertainError()
  }

  if (response.status === 422) {
    throw new Error('Your profile details are invalid. Please check your entries.')
  }

  if (response.status === 409) {
    const failure: unknown = await response.json().catch(() => null)
    if (isRecord(failure) && isRecord(failure.detail) &&
        ['settings.user_baseline_required', 'settings.user_revision_conflict'].includes(String(failure.detail.code))) {
      throw new UserSettingsConflictError()
    }
  }

  if (!response.ok) {
    if (response.status === 408 || response.status >= 500) throw new UserSettingsReceiptUncertainError()
    throw new Error(`Failed to save user settings (${response.status}). Please try again.`)
  }

  const settings: unknown = await response.json().catch(() => null)
  if (!isAppSettings(settings) || editedFields.some(field =>
    !Object.hasOwn(settings.user, field) || settings.user[field] !== request[field])) {
    throw new UserSettingsReceiptUncertainError()
  }
  if (publishUserAvatar(settings, observation, readProfileRevision(response))) initialSettings = null
  return settings
}

export async function createAIProvider(
  request: CreateAIProviderRequest,
): Promise<AIProviderSettings> {
  let response: Response
  try {
    response = await fetch(`${API_BASE_URL}/settings/ai/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    })
  } catch {
    // A lost response does not mean that the backend failed to save.
    throw new Error('Could not confirm provider creation. Check your providers before retrying.')
  }

  if (response.status === 422) {
    throw new Error('The provider settings are invalid. Please check your entries.')
  }

  if (!response.ok) {
    const error = await response.json().catch(() => null) as {
      detail?: { code?: unknown }
    } | null
    // Only interpret known codes; never display a raw secret-bearing response.
    switch (error?.detail?.code) {
      case 'settings.ai_provider_cleanup_error':
        throw new Error('Provider creation failed. An API key may remain in system credential storage; cleanup could not be confirmed.')
      case 'settings.ai_provider_creation_error':
        throw new Error('Could not save the provider. No new API key was retained.')
      case 'settings.ai_provider_settings_error':
        throw new Error('Could not read valid saved settings. No provider was created.')
      default:
        throw new Error(`Could not confirm provider creation (${response.status}). Check your providers before retrying.`)
    }
  }

  try {
    return (await response.json()) as AIProviderSettings
  } catch {
    throw new Error('Could not read the creation response. Check your providers before retrying.')
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isProvider(value: unknown): value is AIProviderSettings {
  return isRecord(value) && !('api_key' in value)
    && typeof value.provider_key === 'string' && value.provider_key.trim() !== ''
    && (value.provider === 'openai' || value.provider === 'deepseek')
    && typeof value.display_name === 'string' && value.display_name.trim() !== ''
    && (value.monthly_budget_usd === null || (typeof value.monthly_budget_usd === 'number'
      && Number.isFinite(value.monthly_budget_usd) && value.monthly_budget_usd >= 0))
}

function isTask(value: unknown): value is AITaskSettings {
  return isRecord(value) && !('api_key' in value)
    && typeof value.task === 'string' && value.task.trim() !== ''
    && typeof value.provider_key === 'string' && value.provider_key.trim() !== ''
    && typeof value.model === 'string' && value.model.trim() !== ''
}

const UNCONFIRMED_CHANGE = 'Could not confirm the settings change. Refresh Settings before trying again.'

async function writeAISettings(path: string, method: string, body?: object): Promise<Response> {
  let response: Response
  try {
    response = await fetch(`${API_BASE_URL}/settings/ai/${path}`, {
      method,
      ...(body === undefined ? {} : {
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }),
    })
  } catch {
    // Never retry a write whose response may simply have been lost.
    throw new Error(UNCONFIRMED_CHANGE)
  }
  if (response.ok) return response
  if (response.status === 404) throw new Error('This provider no longer exists. Refresh Settings before trying again.')
  if (response.status === 409) throw new Error('This provider is used by a task. Clear its selection before deleting it.')
  // Validation may be a fixed string or an application-owned detail object.
  if (response.status === 422) throw new Error('These AI settings are invalid or unsupported. Please check your entries.')
  const error: unknown = await response.json().catch(() => null)
  const code = isRecord(error) && isRecord(error.detail) ? error.detail.code : null
  switch (code) {
    case 'settings.ai_operation_failed':
      throw new Error('The operation failed. Review your settings before trying again.')
    case 'settings.ai_credential_state_uncertain':
      throw new Error('The operation failed and the API key state could not be confirmed. Review system credential storage and refresh Settings before retrying.')
    case 'settings.ai_settings_state_uncertain':
      throw new Error('The operation failed. Credentials were restored, but settings could not be verified. Refresh Settings before retrying.')
    default:
      throw new Error(UNCONFIRMED_CHANGE)
  }
}

export async function updateAIProvider(
  providerKey: string, request: UpdateAIProviderRequest,
): Promise<AIProviderSettings> {
  const response = await writeAISettings(`providers/${encodeURIComponent(providerKey)}`, 'PATCH', {
    display_name: request.display_name, monthly_budget_usd: request.monthly_budget_usd,
  })
  const provider: unknown = await response.json().catch(() => null)
  if (response.status !== 200 || !isProvider(provider) || provider.provider_key !== providerKey) {
    throw new Error(UNCONFIRMED_CHANGE)
  }
  return provider
}

export async function replaceAIProviderKey(
  providerKey: string, request: ReplaceAIProviderKeyRequest,
): Promise<void> {
  const response = await writeAISettings(`providers/${encodeURIComponent(providerKey)}/api-key`, 'PUT', {
    api_key: request.api_key,
  })
  if (response.status !== 204) throw new Error(UNCONFIRMED_CHANGE)
}

export async function deleteAIProvider(providerKey: string): Promise<void> {
  const response = await writeAISettings(`providers/${encodeURIComponent(providerKey)}`, 'DELETE')
  if (response.status !== 204) throw new Error(UNCONFIRMED_CHANGE)
}

export async function updatePostingParseSettings(
  request: UpdatePostingParseSettingsRequest,
): Promise<AITaskSettings> {
  const response = await writeAISettings('tasks/posting_parse', 'PUT', {
    provider_key: request.provider_key, model: request.model,
  })
  const selection: unknown = await response.json().catch(() => null)
  if (response.status !== 200 || !isTask(selection) || selection.task !== 'posting_parse'
    || selection.provider_key !== request.provider_key) throw new Error(UNCONFIRMED_CHANGE)
  return selection
}

export async function clearPostingParseSettings(): Promise<void> {
  const response = await writeAISettings('tasks/posting_parse', 'DELETE')
  if (response.status !== 204) throw new Error(UNCONFIRMED_CHANGE)
}
