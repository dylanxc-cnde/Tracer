from ..models import AppSettings
from ..settings_store import SettingsStore


class ReadSettingsService:
    def __init__(self, store: SettingsStore):
        self._settings_store = store

    def read(self) -> AppSettings:
        """Return saved settings, or unsaved defaults if no snapshot exists.

        Read and validation errors propagate; they do not mean settings are absent.
        """
        return self.read_with_profile_revision()[0]

    def read_with_profile_revision(self) -> tuple[AppSettings, int]:
        settings, revision = self._settings_store.get_with_profile_revision()
        return settings or AppSettings(), revision
