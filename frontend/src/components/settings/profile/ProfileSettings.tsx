import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { getSettings, updateUserSettings, UserSettingsConflictError } from '../../../settings/api/settings'
import type { AppSettings, UserSettings } from '../../../settings/types/appSettings'
import { isAvatarCharacter, normalizeVisibleText } from '../../../settings/userAvatar'
import './ProfileSettings.css'
import { CandidateWorkspace } from '../../profile/CandidateWorkspace'

const userFields = [
  { name: 'display_name', label: 'Display name', autoComplete: 'nickname', help: 'Used in your greeting. Leave blank to clear it.' },
  { name: 'surname', label: 'Surname', autoComplete: 'family-name', help: 'Your profile avatar uses the first visible character of your surname.' },
  { name: 'avatar_character', label: 'Avatar character', autoComplete: 'off', help: 'Choose one character, such as 王 or É. Leave blank to use your surname.' },
] as const

type IdentityField = typeof userFields[number]['name']

function userDraft(user: UserSettings | null = null) {
  return { display_name: user?.display_name ?? '', surname: user?.surname ?? '', avatar_character: user?.avatar_character ?? '' }
}

export function ProfileSettings() {
  const [userSettings, setUserSettings] = useState<UserSettings | null>(null)
  const [draft, setDraft] = useState(userDraft)
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [isReadingSaved, setIsReadingSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hasSaved, setHasSaved] = useState(false)
  const [readRequired, setReadRequired] = useState(false)
  const [reviewedFields, setReviewedFields] = useState<IdentityField[] | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const settingsRequest = useRef<Promise<AppSettings> | null>(null)
  const status = useRef<HTMLParagraphElement>(null)
  const saveButton = useRef<HTMLButtonElement>(null)
  const readButton = useRef<HTMLButtonElement>(null)

  const displayName = draft.display_name.trim() || null
  const surname = normalizeVisibleText(draft.surname)
  const avatar = normalizeVisibleText(draft.avatar_character)
  const hasDisplayNameChange = displayName !== (userSettings?.display_name ?? null)
  const hasSurnameChange = surname !== (userSettings?.surname ?? null)
  const hasAvatarChange = avatar !== (userSettings?.avatar_character ?? null)
  const hasChanges = userSettings !== null &&
    (hasDisplayNameChange || hasSurnameChange || hasAvatarChange)
  const working = isSaving || isReadingSaved

  useLayoutEffect(() => {
    if (readRequired && (document.activeElement === saveButton.current || document.activeElement === document.body)) {
      readButton.current?.focus({ preventScroll: true })
    }
  }, [readRequired])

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
    if (!hasChanges || working || readRequired) {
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
        expected: {
          ...(hasDisplayNameChange ? { display_name: userSettings?.display_name ?? null } : {}),
          ...(hasSurnameChange ? { surname: userSettings?.surname ?? null } : {}),
          ...(hasAvatarChange ? { avatar_character: userSettings?.avatar_character ?? null } : {}),
        },
      })
      // Use the saved response as the next baseline, including server normalization.
      setUserSettings(settings.user)
      setDraft(userDraft(settings.user))
      setHasSaved(true)
      setReviewedFields(null)
    } catch (caughtError: unknown) {
      if (caughtError instanceof UserSettingsConflictError) {
        setReadRequired(true)
        setReviewedFields(null)
      }
      setError(caughtError instanceof Error
        ? caughtError.message
        : 'Something went wrong while saving your profile. Please try again.')
    } finally {
      setIsSaving(false)
    }
  }

  async function handleReadSaved() {
    if (working || !readRequired) return
    setIsReadingSaved(true)
    setError(null)
    try {
      const { user } = await getSettings()
      const values = userDraft(user)
      const edits = { display_name: hasDisplayNameChange, surname: hasSurnameChange, avatar_character: hasAvatarChange }
      const changed: IdentityField[] = []
      for (const { name } of userFields) {
        if (!edits[name]) continue
        values[name] = draft[name]
        if ((user[name] ?? null) !== (userSettings?.[name] ?? null)) changed.push(name)
      }
      setUserSettings(user)
      setDraft(values)
      setReviewedFields(changed)
      setReadRequired(false)
      if (document.activeElement === readButton.current) status.current?.focus({ preventScroll: true })
    } catch {
      setError('Could not read the saved profile. Your draft is still here.')
    } finally {
      setIsReadingSaved(false)
    }
  }

  function handleCancel() {
    setDraft(userDraft(userSettings))
    setError(null)
    setHasSaved(false)
    setReviewedFields(null)
  }

  return (
    <div className="profile-settings">
      <section aria-labelledby="settings-user-information-title">
        <h2 id="settings-user-information-title" className="profile-settings__section-title">
          User information
        </h2>
        <div className="profile-settings__group" aria-busy={isLoading || working}>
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
                      {reviewedFields?.includes(name) && <p id={`${inputId}-saved`} className="profile-settings__saved-value">
                        Saved {label.toLowerCase()}{': '}<bdi>{userSettings[name] ?? 'Not set'}</bdi>
                      </p>}
                    </div>
                    <input
                      id={inputId}
                      name={name}
                      type="text"
                      autoComplete={autoComplete}
                      aria-describedby={`${inputId}-help${reviewedFields?.includes(name) ? ` ${inputId}-saved` : ''}`}
                      dir="auto"
                      value={draft[name]}
                      disabled={working}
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
              {readRequired && <div className="profile-settings__recovery">
                <button ref={readButton} type="button" aria-disabled={working} onClick={() => void handleReadSaved()}>Read saved profile</button>
              </div>}
              <div className="profile-settings__footer">
                <p className="profile-settings__status" role="status" ref={status} tabIndex={-1}>
                  {isSaving ? 'Saving…' : isReadingSaved ? 'Reading saved profile…' : hasSaved ? 'Changes saved.'
                    : reviewedFields ? 'Saved profile read. Review your draft before saving.'
                    : hasChanges ? 'Unsaved changes' : 'No unsaved changes.'}
                </p>
                <div className="profile-settings__actions">
                  <button type="button" onClick={handleCancel} disabled={working || !hasChanges}>
                    Cancel
                  </button>
                  <button ref={saveButton} type="submit" className="button--primary" disabled={working || readRequired || !hasChanges}>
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
