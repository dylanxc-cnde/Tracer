import { useEffect, useRef, useState, type FormEvent } from 'react'
import { getSettings, updateUserSettings } from '../../../settings/api/settings'
import type { AppSettings, UserSettings } from '../../../settings/types/appSettings'
import { isAvatarCharacter, normalizeVisibleText } from '../../../settings/userAvatar'
import './ProfileSettings.css'
import { CandidateWorkspace } from '../../profile/CandidateWorkspace'

const userFields = [
  { name: 'display_name', label: 'Display name', autoComplete: 'nickname', help: 'Used in your greeting. Leave blank to clear it.' },
  { name: 'surname', label: 'Surname', autoComplete: 'family-name', help: 'Your profile avatar uses the first visible character of your surname.' },
  { name: 'avatar_character', label: 'Avatar character', autoComplete: 'off', help: 'Choose one character, such as 王 or É. Leave blank to use your surname.' },
] as const

function userDraft(user: UserSettings | null = null) {
  return { display_name: user?.display_name ?? '', surname: user?.surname ?? '', avatar_character: user?.avatar_character ?? '' }
}

export function ProfileSettings() {
  const [userSettings, setUserSettings] = useState<UserSettings | null>(null)
  const [draft, setDraft] = useState(userDraft)
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hasSaved, setHasSaved] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const settingsRequest = useRef<Promise<AppSettings> | null>(null)

  const displayName = draft.display_name.trim() || null
  const surname = normalizeVisibleText(draft.surname)
  const avatar = normalizeVisibleText(draft.avatar_character)
  const hasDisplayNameChange = displayName !== (userSettings?.display_name ?? null)
  const hasSurnameChange = surname !== (userSettings?.surname ?? null)
  const hasAvatarChange = avatar !== (userSettings?.avatar_character ?? null)
  const hasChanges = userSettings !== null &&
    (hasDisplayNameChange || hasSurnameChange || hasAvatarChange)

  useEffect(() => {
    let isActive = true
    // Reuse the request when Strict Mode replays this effect in development.
    const request = settingsRequest.current ??= getSettings()

    async function loadSettings() {
      try {
        const settings = await request
        if (isActive) {
          setUserSettings(settings.user)
          setDraft(userDraft(settings.user))
        }
      } catch (caughtError: unknown) {
        if (isActive) {
          setError(caughtError instanceof Error
            ? caughtError.message
            : 'Something went wrong while loading your settings.')
        }
      } finally {
        if (isActive) {
          setIsLoading(false)
        }
      }
    }

    void loadSettings()
    return () => {
      isActive = false
    }
  }, [loadAttempt])

  function handleRetry() {
    setIsLoading(true)
    setError(null)
    settingsRequest.current = null
    setLoadAttempt((attempt) => attempt + 1)
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!hasChanges || isSaving) {
      return
    }
    if (hasSurnameChange && surname && [...surname].length > 100) {
      setError('Enter a surname with at most 100 characters.')
      return
    }
    if (hasAvatarChange && avatar && !isAvatarCharacter(avatar)) {
      setError('Enter one visible avatar character or leave the field blank.')
      return
    }

    setIsSaving(true)
    setError(null)
    setHasSaved(false)
    try {
      const settings = await updateUserSettings({
        ...(hasDisplayNameChange ? { display_name: displayName } : {}),
        ...(hasSurnameChange ? { surname } : {}),
        ...(hasAvatarChange ? { avatar_character: avatar } : {}),
      })
      // Use the saved response as the next baseline, including server normalization.
      setUserSettings(settings.user)
      setDraft(userDraft(settings.user))
      setHasSaved(true)
    } catch (caughtError: unknown) {
      setError(caughtError instanceof Error
        ? caughtError.message
        : 'Something went wrong while saving your profile. Please try again.')
    } finally {
      setIsSaving(false)
    }
  }

  function handleCancel() {
    setDraft(userDraft(userSettings))
    setError(null)
    setHasSaved(false)
  }

  return (
    <div className="profile-settings">
      <section aria-labelledby="settings-user-information-title">
        <h2 id="settings-user-information-title" className="profile-settings__section-title">
          User information
        </h2>
        <div className="profile-settings__group" aria-busy={isLoading || isSaving}>
          {isLoading ? (
            <p className="profile-settings__message" role="status">Loading your settings…</p>
          ) : userSettings === null ? (
            <div className="profile-settings__load-error">
              <p className="profile-settings__error" role="alert">{error}</p>
              <button type="button" onClick={handleRetry}>Try again</button>
            </div>
          ) : (
            <form onSubmit={handleSave}>
              {userFields.map(({ name, label, autoComplete, help }) => {
                const inputId = `settings-${name.replaceAll('_', '-')}`
                return (
                  <div className="profile-settings__field" key={name}>
                    <div>
                      <label htmlFor={inputId}>{label}</label>
                      <p id={`${inputId}-help`}>{help}</p>
                    </div>
                    <input
                      id={inputId}
                      name={name}
                      type="text"
                      autoComplete={autoComplete}
                      aria-describedby={`${inputId}-help`}
                      dir="auto"
                      value={draft[name]}
                      disabled={isSaving}
                      onChange={(event) => {
                        setDraft({ ...draft, [name]: event.target.value })
                        setError(null)
                        setHasSaved(false)
                      }}
                    />
                  </div>
                )
              })}
              {error && <p className="profile-settings__error" role="alert">{error}</p>}
              <div className="profile-settings__footer">
                <p className="profile-settings__status" role="status">
                  {isSaving ? 'Saving…' : hasSaved ? 'Changes saved.'
                    : hasChanges ? 'Unsaved changes' : 'No unsaved changes.'}
                </p>
                <div className="profile-settings__actions">
                  <button type="button" onClick={handleCancel} disabled={isSaving || !hasChanges}>
                    Cancel
                  </button>
                  <button type="submit" className="button--primary" disabled={isSaving || !hasChanges}>
                    Save changes
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      </section>

      <CandidateWorkspace />
    </div>
  )
}
