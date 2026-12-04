import { useEffect, useEffectEvent, useLayoutEffect, useRef, type FormEvent } from 'react'
import type { useProfileSettings } from '../../../settings/useProfileSettings'
import { CandidateWorkspace } from '../../profile/CandidateWorkspace'
import { useFirstVisitLanguage } from '../../../firstVisitLanguage'
import './ProfileSettings.css'

const userFields = [
  { name: 'display_name', autoComplete: 'nickname' },
  { name: 'surname', autoComplete: 'family-name' },
  { name: 'avatar_character', autoComplete: 'off' },
] as const

const feedbackKeys = {
  saved: 'profileSaved',
  matches: 'profileMatches',
  review: 'profileReviewDraft',
  retry: 'profileRetryDraft',
} as const

export function ProfileSettings({ profile }: { profile: ReturnType<typeof useProfileSettings> }) {
  const { t } = useFirstVisitLanguage()
  const { user: userSettings, draft, work, error, readRequired, reviewedFields, hasChanges, feedback } = profile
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
          {t('userInformation')}
        </h2>
        <div className="profile-settings__group" aria-busy={isLoading || working}>
          {isLoading ? (
            <p className="profile-settings__message" role="status">{t('loadingProfile')}</p>
          ) : userSettings === null ? (
            <div className="profile-settings__load-error">
              <p className="profile-settings__error" role="alert">{t(error ?? 'profileLoadError')}</p>
              <button type="button" onClick={() => void profile.load()}>{t('retry')}</button>
            </div>
          ) : (
            <form ref={form} onSubmit={handleSave}>
              {userFields.map(({ name, autoComplete }) => {
                const label = t(name)
                const inputId = `settings-${name.replaceAll('_', '-')}`
                return (
                  <div className="profile-settings__field" key={name}>
                    <div>
                      <label htmlFor={inputId}>{label}</label>
                      <p id={`${inputId}-help`}>{t(`${name}_help`)}</p>
                      {reviewedFields.includes(name) && <p id={`${inputId}-saved`} className="profile-settings__saved-value">
                        {t(`${name}_saved`)}{' '}<bdi>{userSettings[name] ?? t('profileNotSet')}</bdi>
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
              {error && <p className="profile-settings__error" role="alert">{t(error)}</p>}
              {readRequired && <div className="profile-settings__recovery">
                <button ref={readButton} type="button" aria-disabled={working} onClick={() => void handleReadSaved()}>{t('profileReadSaved')}</button>
              </div>}
              <div className="profile-settings__footer">
                <p className="profile-settings__status" role="status" ref={status} tabIndex={-1}>
                  {work === 'save' ? t('profileSaving') : work === 'read' ? t('profileReading')
                    : readRequired ? null
                      : feedback ? t(feedbackKeys[feedback]) : hasChanges ? t('profileDirty') : t('profileIdle')}
                </p>
                <div className="profile-settings__actions">
                  <button type="button" onClick={event => void handleCancel(event.currentTarget)}
                    aria-disabled={working || (!readRequired && !hasChanges)}>
                    {t('profileCancel')}
                  </button>
                  <button type="submit" className="button--primary" disabled={working || readRequired || !hasChanges}>
                    {t('saveProfile')}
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
