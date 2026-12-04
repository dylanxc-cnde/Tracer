import { useRef, useState } from 'react'
import {
  getProfileAfterDiscard, getProfileEditingWorkspace, getSavedUserSettings, getSettings, sameProfileWorkspace, updateUserSettings,
  UserSettingsConflictError, UserSettingsFieldsMissingError, UserSettingsReceiptUncertainError, UserSettingsWorkspaceChangedError,
  UserSettingsValidationError,
} from './api/settings'
import type { ProfileWorkspace } from './api/settings'
import type { UserSettings } from './types/appSettings'
import { isAvatarCharacter, normalizeVisibleText } from './userAvatar'

const fields = ['display_name', 'surname', 'avatar_character'] as const
export type ProfileField = typeof fields[number]
type ProfileDraft = Record<ProfileField, string>
type ProfileValues = Record<ProfileField, string | null>
type ProfileEdits = Partial<ProfileValues>
type SaveAttempt = {
  edits: ProfileEdits
  expected: ProfileEdits
  reason: 'conflict' | 'uncertain'
}
type Feedback = 'saved' | 'matches' | 'review' | 'retry' | null
type Work = 'load' | 'save' | 'read' | null
type ProfileError = 'profileLoadError' | 'profileSurnameError' | 'profileAvatarError' | 'profileSaveUncertain'
  | 'profileSaveConflict' | 'profileSaveInvalid' | 'profileSaveError' | 'profileReadDifferent'
  | 'profileReadIncomplete' | 'profileReadError'

function userDraft(user: UserSettings | null = null): ProfileDraft {
  return { display_name: user?.display_name ?? '', surname: user?.surname ?? '', avatar_character: user?.avatar_character ?? '' }
}

// This also removes control separators and NEL, which Python strips from saved settings.
function trimIdentityText(value: string) {
  function isSpace(character: string) {
    const code = character.charCodeAt(0)
    return /\p{White_Space}/u.test(character) || code === 0xfeff || (code >= 0x1c && code <= 0x1f)
  }
  let start = 0
  let end = value.length
  while (start < end && isSpace(value.charAt(start))) start += 1
  while (end > start && isSpace(value.charAt(end - 1))) end -= 1
  return value.slice(start, end)
}

export function useProfileSettings() {
  const [user, setUser] = useState<UserSettings | null>(null)
  const [draft, setDraft] = useState(userDraft)
  const [work, setWork] = useState<Work>('load')
  const [attempt, setAttempt] = useState<SaveAttempt | null>(null)
  const [reviewedFields, setReviewedFields] = useState<ProfileField[]>([])
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [error, setError] = useState<ProfileError | null>(null)
  const active = useRef(false)
  const profileWorkspace = useRef<ProfileWorkspace>({ runtime: null, file: null })

  const normalized: ProfileValues = {
    display_name: trimIdentityText(draft.display_name) || null,
    surname: normalizeVisibleText(trimIdentityText(draft.surname)),
    avatar_character: normalizeVisibleText(trimIdentityText(draft.avatar_character)),
  }
  const hasChanges = user !== null && fields.some(field => normalized[field] !== (user[field] ?? null))

  async function load() {
    if (active.current) return
    active.current = true
    setWork('load')
    setError(null)
    setFeedback(null)
    try {
      const settings = await getSettings()
      profileWorkspace.current = getProfileEditingWorkspace(settings)
      setUser(settings.user)
      setDraft(userDraft(settings.user))
      setReviewedFields([])
    } catch {
      setUser(null)
      setError('profileLoadError')
    } finally {
      active.current = false
      setWork(null)
    }
  }

  async function save() {
    if (active.current || attempt || !user || !hasChanges) return

    const edits: ProfileEdits = {}
    const expected: ProfileEdits = {}
    for (const field of fields) {
      const before = user[field] ?? null
      if (normalized[field] === before) continue
      edits[field] = normalized[field]
      expected[field] = before
    }
    if (edits.surname && [...edits.surname].length > 100) {
      setError('profileSurnameError')
      return
    }
    if (edits.avatar_character && !isAvatarCharacter(edits.avatar_character)) {
      setError('profileAvatarError')
      return
    }

    active.current = true
    setWork('save')
    setError(null)
    setFeedback(null)
    try {
      const settings = await updateUserSettings({ ...edits, expected }, profileWorkspace.current)
      profileWorkspace.current = getProfileEditingWorkspace(settings)
      setUser(settings.user)
      setDraft(userDraft(settings.user))
      setFeedback('saved')
      setReviewedFields([])
    } catch (failure) {
      if (failure instanceof UserSettingsConflictError || failure instanceof UserSettingsReceiptUncertainError) {
        const reason = failure instanceof UserSettingsReceiptUncertainError ? 'uncertain' : 'conflict'
        setAttempt({ edits, expected, reason })
        setReviewedFields([])
        setError(failure instanceof UserSettingsWorkspaceChangedError || reason === 'uncertain'
          ? 'profileSaveUncertain' : 'profileSaveConflict')
      } else {
        setError(failure instanceof UserSettingsValidationError ? 'profileSaveInvalid' : 'profileSaveError')
      }
    } finally {
      active.current = false
      setWork(null)
    }
  }

  async function readSaved() {
    if (active.current || !attempt) return false
    active.current = true
    setWork('read')
    setError(null)
    try {
      const attemptedFields = fields.filter(field => Object.hasOwn(attempt.edits, field))
      const settings = await getSavedUserSettings(attemptedFields)
      const workspace = getProfileEditingWorkspace(settings)
      if (!sameProfileWorkspace(profileWorkspace.current, workspace)) {
        setError('profileReadDifferent')
        return false
      }
      const { user: saved } = settings
      const nextDraft = userDraft(saved)
      const remaining = attemptedFields.filter(field => saved[field] !== attempt.edits[field])
      const overlaps = remaining.filter(field => saved[field] !== attempt.expected[field])
      for (const field of remaining) nextDraft[field] = draft[field]

      profileWorkspace.current = workspace
      setUser(saved)
      setDraft(nextDraft)
      setReviewedFields(overlaps)
      setFeedback(!remaining.length ? 'matches' : attempt.reason === 'uncertain' && !overlaps.length ? 'retry' : 'review')
      setAttempt(null)
      return true
    } catch (failure) {
      setError(failure instanceof UserSettingsWorkspaceChangedError
        ? 'profileReadDifferent'
        : failure instanceof UserSettingsFieldsMissingError ? 'profileReadIncomplete' : 'profileReadError')
      return false
    } finally {
      active.current = false
      setWork(null)
    }
  }

  function changeField(field: ProfileField, value: string) {
    if (active.current || attempt) return
    setDraft(current => ({ ...current, [field]: value }))
    setError(null)
    setFeedback(null)
  }

  async function cancel() {
    if (active.current || (!hasChanges && !attempt)) return false
    active.current = true
    setWork('read')
    setError(null)
    setFeedback(null)
    try {
      const settings = await getProfileAfterDiscard(profileWorkspace.current)
      profileWorkspace.current = getProfileEditingWorkspace(settings)
      setUser(settings.user)
      setDraft(userDraft(settings.user))
      setReviewedFields([])
      setAttempt(null)
      return true
    } catch {
      setError('profileReadError')
      return false
    } finally {
      active.current = false
      setWork(null)
    }
  }

  return {
    user, draft, work, error, hasChanges, feedback, reviewedFields,
    readRequired: attempt !== null,
    load, save, readSaved, changeField, cancel,
  }
}
