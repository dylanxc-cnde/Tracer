import sqlite3
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from pathlib import Path
from uuid import UUID

from tracer.errors.settings_errors import UserSettingsWorkspaceChanged

from .models import AIProviderSettings, AITaskSettings, AppSettings, UserSettings
from .workspace_file import ProfileWorkspaceFile


_CREATE_SETTINGS_TABLE = """
    CREATE TABLE IF NOT EXISTS app_settings (
        settings_key TEXT PRIMARY KEY NOT NULL CHECK (settings_key = 'app'),
        payload_json TEXT NOT NULL
    )
"""

_SAVE_SETTINGS = """
    INSERT INTO app_settings(settings_key, payload_json)
    VALUES('app', ?)
    ON CONFLICT(settings_key) DO UPDATE SET
        payload_json = excluded.payload_json
"""

_SELECT_SETTINGS = """
    SELECT payload_json
    FROM app_settings
    WHERE settings_key = 'app'
"""

_CREATE_PROFILE_REVISION = """
    CREATE TABLE IF NOT EXISTS app_profile_revision (
        settings_key TEXT PRIMARY KEY NOT NULL CHECK (settings_key = 'app'),
        revision INTEGER NOT NULL CHECK (revision >= 0)
    )
"""


class SettingsStore:
    """SQLite store for one local application's non-secret settings.

    Args:
        database_path: The SQLite file to use; its parent directory must exist.
    """

    def __init__(self, database_path: Path, *, scope_profile_file: bool = False):
        self._database_path = database_path
        self._create_table()
        self.profile_file = ProfileWorkspaceFile(database_path) if scope_profile_file else None

    def _create_table(self) -> None:
        connection = sqlite3.connect(self._database_path)

        try:
            connection.execute(_CREATE_SETTINGS_TABLE)
            connection.commit()
        finally:
            connection.close()

    def get(self) -> AppSettings | None:
        """Read the saved snapshot, or None if no settings have been saved.

        Invalid stored data raises a validation error rather than silently
        replacing the user's configuration with defaults.
        """
        with closing(sqlite3.connect(self._database_path)) as connection:
            return self._read(connection)

    def read_on(self, connection: sqlite3.Connection) -> AppSettings | None:
        """Read settings from the caller's SQLite snapshot."""
        return self._read(connection)

    def _read(self, connection: sqlite3.Connection) -> AppSettings | None:
        row = connection.execute(_SELECT_SETTINGS).fetchone()
        if row is None:
            return None

        return AppSettings.model_validate_json(row[0])

    @staticmethod
    def _read_profile_revision(connection: sqlite3.Connection) -> int:
        table = connection.execute(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'app_profile_revision'"
        ).fetchone()
        if table is None:
            return 0
        row = connection.execute(
            "SELECT revision FROM app_profile_revision WHERE settings_key = 'app'"
        ).fetchone()
        return row[0] if row is not None else 0

    def get_with_profile_revision(self) -> tuple[AppSettings | None, int]:
        with self._profile_transaction() as connection:
            return self._read(connection), self._read_profile_revision(connection)

    @contextmanager
    def _profile_transaction(self, *, write: bool = False) -> Iterator[sqlite3.Connection]:
        file = self.profile_file
        opened = file.connect() if file is not None else sqlite3.connect(self._database_path)
        with closing(opened) as connection, connection:
            connection.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            if file is not None:
                file.check_snapshot(connection)
            yield connection
            if file is not None:
                file.check_identity()

    def save(self, settings: AppSettings) -> None:
        """Insert or replace the complete validated settings snapshot.

        This is not a partial update: callers must preserve unchanged fields
        and existing provider keys when constructing a replacement.
        """
        with closing(sqlite3.connect(self._database_path)) as connection, connection:
            self._write(connection, settings)

    def _write(self, connection: sqlite3.Connection, settings: AppSettings) -> None:
        connection.execute(_SAVE_SETTINGS, (settings.model_dump_json(),))

    def save_ai(self, settings: AppSettings) -> None:
        """Save the AI configuration alongside the profile committed at write time."""
        with closing(sqlite3.connect(self._database_path)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            current = self._read(connection) or AppSettings()
            self._write(connection, current.model_copy(update={"ai": settings.ai}))

    def update_user(
        self, update: Callable[[UserSettings], UserSettings], *, expected_file: str | None = None,
    ) -> tuple[AppSettings, int]:
        """Apply the identity check and edit to one committed settings snapshot."""
        with self._profile_transaction(write=True) as connection:
            if expected_file is not None and (
                self.profile_file is None or expected_file != self.profile_file.scope
            ):
                raise UserSettingsWorkspaceChanged()
            current = self._read(connection) or AppSettings()
            updated = current.model_copy(update={"user": update(current.user)})
            revision = self._read_profile_revision(connection)
            if updated.user != current.user:
                revision += 1
                connection.execute(_CREATE_PROFILE_REVISION)
                connection.execute(
                    """
                    INSERT INTO app_profile_revision(settings_key, revision)
                    VALUES('app', ?)
                    ON CONFLICT(settings_key) DO UPDATE SET revision = excluded.revision
                    """,
                    (revision,),
                )
            self._write(connection, updated)
            return updated, revision

    def get_provider_by_key(self, provider_key: UUID) -> AIProviderSettings | None:
        """Return one provider configuration, or None if it is not configured."""
        settings = self.get()
        if settings is None:
            return None

        for provider in settings.ai.providers:
            if provider.provider_key == provider_key:
                return provider
        return None

    def get_task(self, task: str) -> AITaskSettings | None:
        """Return the provider key and model selected for an exact task name."""
        settings = self.get()
        if settings is None:
            return None

        for selection in settings.ai.tasks:
            if selection.task == task:
                return selection
        return None

    def get_tasks_by_provider_key(self, provider_key: UUID) -> tuple[AITaskSettings, ...]:
        """Return this provider's task selections in their saved order.

        One provider may serve several models. An unknown or unused provider
        returns an empty tuple, as does an unsaved settings snapshot.
        """
        settings = self.get()
        if settings is None:
            return ()

        return tuple(
            task for task in settings.ai.tasks if task.provider_key == provider_key
        )
