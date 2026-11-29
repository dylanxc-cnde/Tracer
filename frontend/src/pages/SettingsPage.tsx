import { useState } from 'react'
import { IconKey, IconUserCircle } from '@tabler/icons-react'
import { ApiSettings } from '../components/settings/api/ApiSettings'
import { ProfileSettings } from '../components/settings/profile/ProfileSettings'
import type { useProfileSettings } from '../settings/useProfileSettings'
import './SettingsPage.css'

type SettingsSection = 'profile' | 'api'

export function SettingsPage({ profile }: { profile: ReturnType<typeof useProfileSettings> }) {
  const [currentSection, setCurrentSection] = useState<SettingsSection>('profile')

  return (
    <section className="settings-page">
      <header className="settings-page__header">
        <h1 className="settings-page__title">Settings</h1>
        <nav className="settings-page__navigation" aria-label="Settings sections">
          <button
            id="settings-profile-button"
            className="settings-page__navigation-button"
            type="button"
            aria-current={currentSection === 'profile' ? 'page' : undefined}
            onClick={() => setCurrentSection('profile')}
          >
            <IconUserCircle aria-hidden="true" focusable="false" />
            <span>Profile</span>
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
      </div>
    </section>
  )
}
