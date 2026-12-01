import json
import sqlite3
from contextlib import closing
from hashlib import sha256
from pathlib import Path
from stat import S_ISREG
from uuid import UUID, uuid4

from tracer.errors.settings_errors import UserSettingsWorkspaceChanged


_CREATE_GENERATION = """
    CREATE TABLE IF NOT EXISTS app_profile_file_generation (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        generation TEXT NOT NULL
    )
"""


def _file_identity(path: Path) -> tuple[int, int, int | None]:
    try:
        identity = path.stat()
    except OSError:
        raise UserSettingsWorkspaceChanged() from None
    if not S_ISREG(identity.st_mode) or identity.st_ino == 0:
        raise UserSettingsWorkspaceChanged()
    return identity.st_dev, identity.st_ino, getattr(identity, "st_birthtime_ns", None)


def _read_generation(connection: sqlite3.Connection) -> UUID | None:
    exists = connection.execute(
        "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'app_profile_file_generation'"
    ).fetchone()
    if exists is None:
        return None
    row = connection.execute(
        "SELECT generation FROM app_profile_file_generation WHERE singleton = 1"
    ).fetchone()
    try:
        generation = UUID(row[0]) if row is not None and isinstance(row[0], str) else None
    except ValueError:
        generation = None
    if generation is None or generation.version != 4:
        raise UserSettingsWorkspaceChanged()
    return generation


class ProfileWorkspaceFile:
    """Identify the SQLite file opened by this Settings router across restarts."""

    def __init__(self, database_path: Path):
        self._path = database_path.resolve()
        self._identity = _file_identity(self._path)
        with closing(self.connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            self.check_identity()
            generation = _read_generation(connection)
            if generation is None:
                generation = uuid4()
                connection.execute(_CREATE_GENERATION)
                connection.execute(
                    "INSERT INTO app_profile_file_generation VALUES (1, ?)", (str(generation),)
                )
            self.check_identity()
        self._generation = generation
        # Portable copies retain the generation. The local file identity separates their scopes.
        scope_input = ("tracer-profile-workspace-file-v1", str(self._path), self._identity, str(generation))
        self.scope = sha256(json.dumps(scope_input).encode("utf-8")).hexdigest()

    def connect(self) -> sqlite3.Connection:
        self.check_identity()
        return sqlite3.connect(self._path.as_uri() + "?mode=rw", uri=True)

    def check_identity(self) -> None:
        if _file_identity(self._path) != self._identity:
            raise UserSettingsWorkspaceChanged()

    def check_snapshot(self, connection: sqlite3.Connection) -> None:
        if _read_generation(connection) != self._generation:
            raise UserSettingsWorkspaceChanged()
        self.check_identity()
