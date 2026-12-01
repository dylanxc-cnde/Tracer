import { useEffect, useEffectEvent, useLayoutEffect, useRef, type FormEvent } from 'react'
import type { useProfileSettings } from '../../../settings/useProfileSettings'
import { CandidateWorkspace } from '../../profile/CandidateWorkspace'
import './ProfileSettings.css'

const userFields = [
  { name: 'display_name', label: 'Display name', autoComplete: 'nickname', help: 'Used in your greeting. Leave blank to clear it.' },
  { name: 'surname', label: 'Surname', autoComplete: 'family-name', help: 'Your profile avatar uses the first visible character of your surname.' },
  { name: 'avatar_character', label: 'Avatar character', autoComplete: 'off', help: 'Choose one character, such as 王 or É. Leave blank to use your surname.' },
] as const

const feedbackText = {
  saved: 'Changes saved.',
  matches: 'Saved profile matches your changes.',
  review: 'Saved profile read. Review your draft before saving.',
  retry: 'Saved profile read. Your draft is ready to retry.',
} as const

export function ProfileSettings({ profile }: { profile: ReturnType<typeof useProfileSettings> }) {
  const { user: userSettings, draft, draftAttribution, work, error, readRequired, reviewedFields, hasChanges, feedback } = profile
  const form = useRef<HTMLFormElement>(null)
  const status = useRef<HTMLParagraphElement>(null)
  const readButton = useRef<HTMLButtonElement>(null)
  const isLoading = work === 'load'
  const working = work === 'save' || work === 'read'

  const loadOnVisit = useEffectEvent(() => {
    if (!working && !readRequired && !hasChanges) void profile.load()
  })
  useEffect(() => { loadOnVisit() }, [])

  useLayoutEffect(() => {
    const focused = document.activeElement
    if (readRequired && (focused === document.body || form.current?.contains(focused))) {
      readButton.current?.focus({ preventScroll: true })
    }
  }, [readRequired])

  function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void profile.save()
  }

  async function handleReadSaved() {
    const trigger = readButton.current
    if (await profile.readSaved() &&
      (document.activeElement === trigger || document.activeElement === document.body)) {
      status.current?.focus({ preventScroll: true })
    }
  }

  async function handleCancel(trigger: HTMLButtonElement) {
    if (await profile.cancel() &&
      (document.activeElement === trigger || document.activeElement === document.body)) {
      status.current?.focus({ preventScroll: true })
    }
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
              <button type="button" onClick={() => void profile.load()}>Try again</button>
            </div>
          ) : (
            <form ref={form} onSubmit={handleSave}>
              {userFields.map(({ name, label, autoComplete, help }) => {
                const inputId = `settings-${name.replaceAll('_', '-')}`
                return (
                  <div className="profile-settings__field" key={name}>
                    <div>
                      <label htmlFor={inputId}>{label}</label>
                      <p id={`${inputId}-help`}>{help}</p>
                      {reviewedFields.includes(name) && <p id={`${inputId}-saved`} className="profile-settings__saved-value">
                        Saved {label.toLowerCase()}{': '}<bdi>{userSettings[name] ?? 'Not set'}</bdi>
                      </p>}
                    </div>
                    <input
                      id={inputId}
                      name={name}
                      type="text"
                      autoComplete={autoComplete}
                      aria-describedby={`${inputId}-help${reviewedFields.includes(name) ? ` ${inputId}-saved` : ''}`}
                      dir="auto"
                      value={draft[name]}
                      readOnly={working || readRequired}
                      onChange={(event) => profile.changeField(name, event.target.value)}
                    />
                  </div>
                )
              })}
              {draftAttribution && <p className="profile-settings__draft-attribution">{draftAttribution}</p>}
              {error && <p className="profile-settings__error" role="alert">{error}</p>}
              {readRequired && <div className="profile-settings__recovery">
                <button ref={readButton} type="button" aria-disabled={working} onClick={() => void handleReadSaved()}>Read saved profile</button>
              </div>}
              <div className="profile-settings__footer">
                <p className="profile-settings__status" role="status" ref={status} tabIndex={-1}>
                  {work === 'save' ? 'Saving…' : work === 'read' ? 'Reading saved profile…'
                    : readRequired ? 'Saved profile needs confirmation.'
                      : feedback ? feedbackText[feedback] : hasChanges ? 'Unsaved changes' : 'No unsaved changes.'}
                </p>
                <div className="profile-settings__actions">
                  <button type="button" onClick={event => void handleCancel(event.currentTarget)}
                    aria-disabled={working || (!readRequired && !hasChanges)}>
                    Cancel
                  </button>
                  <button type="submit" className="button--primary" disabled={working || readRequired || !hasChanges}>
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
