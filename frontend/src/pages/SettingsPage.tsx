import { useState } from 'react'
import { IconKey, IconMoon, IconUserCircle } from '@tabler/icons-react'
import { ApiSettings } from '../components/settings/api/ApiSettings'
import { ProfileSettings } from '../components/settings/profile/ProfileSettings'
import type { useProfileSettings } from '../settings/useProfileSettings'
import './SettingsPage.css'
import { useFirstVisitLanguage } from '../firstVisitLanguage'
import { appearanceOptions, readAppearance, saveAppearance, type Appearance } from '../settings/appearance'

type SettingsSection = 'profile' | 'api' | 'appearance'

export function SettingsPage({ profile, onReturnToPosting }: {
  profile: ReturnType<typeof useProfileSettings>; onReturnToPosting?: () => void
}) {
  const { t } = useFirstVisitLanguage()
  const [currentSection, setCurrentSection] = useState<SettingsSection>(onReturnToPosting ? 'api' : 'profile')
  const [appearance, setAppearance] = useState(readAppearance)

  return (
    <section className="settings-page">
      <header className="settings-page__header">
        <h1 className="settings-page__title">{t('settings')}</h1>
        {onReturnToPosting && <button type="button" onClick={onReturnToPosting}>{t('return')}</button>}
        <nav className="settings-page__navigation" aria-label={t('settingsSections')}>
          <button
            id="settings-profile-button"
            className="settings-page__navigation-button"
            type="button"
            aria-current={currentSection === 'profile' ? 'page' : undefined}
            onClick={() => setCurrentSection('profile')}
          >
            <IconUserCircle aria-hidden="true" focusable="false" />
            <span>{t('profile')}</span>
          </button>

          <button
            id="settings-appearance-button"
            className="settings-page__navigation-button"
            type="button"
            aria-current={currentSection === 'appearance' ? 'page' : undefined}
            onClick={() => setCurrentSection('appearance')}
          >
            <IconMoon aria-hidden="true" focusable="false" />
            <span>{t('appearance')}</span>
          </button>

          <button
            id="settings-api-button"
            className="settings-page__navigation-button"
            type="button"
            aria-current={currentSection === 'api' ? 'page' : undefined}
            onClick={() => setCurrentSection('api')}
          >
            <IconKey aria-hidden="true" focusable="false" />
            <span>API</span>
          </button>
        </nav>
      </header>

      <div
        className="settings-page__workspace"
        role="region"
        aria-labelledby={`settings-${currentSection}-button`}
        tabIndex={0}
      >
        {currentSection === 'profile' && <ProfileSettings profile={profile} />}
        {currentSection === 'api' && <ApiSettings />}
        {currentSection === 'appearance' && <label className="settings-appearance">
          <span>{t('colorScheme')}</span>
          <select value={appearance} onChange={event => {
            const choice = event.currentTarget.value as Appearance
            saveAppearance(choice)
            setAppearance(choice)
          }}>
            {appearanceOptions.map(option => <option key={option} value={option}>{t(option)}</option>)}
          </select>
        </label>}
      </div>
    </section>
  )
}
