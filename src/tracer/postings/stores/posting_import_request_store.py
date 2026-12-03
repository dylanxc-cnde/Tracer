"""SQLite persistence for posting import requests."""

import sqlite3
from pathlib import Path
from uuid import UUID

from tracer.settings.workspace_file import ProfileWorkspaceFile

from ..models.posting_import import PostingImportRequest
from .workspace_transaction import posting_transaction


_CREATE_POSTING_IMPORT_TABLE = """
    CREATE TABLE IF NOT EXISTS posting_imports (
        import_key      TEXT PRIMARY KEY,
        schema_version  INTEGER NOT NULL,
        submitted_at    TEXT NOT NULL,
        source_kind     TEXT NOT NULL,
        payload_json    TEXT NOT NULL
    )
"""

_INSERT_POSTING_IMPORT = """
    INSERT INTO posting_imports(
        import_key,
        schema_version,
        submitted_at,
        source_kind,
        payload_json
    )
    VALUES(?, ?, ?, ?, ?)
"""

_SELECT_POSTING_IMPORT = """
    SELECT payload_json
    FROM posting_imports
    WHERE import_key = ?
"""

_CHECK_POSTING_IMPORT_EXISTS = """
    SELECT 1
    FROM posting_imports
    WHERE import_key = ?
    LIMIT 1
"""

_SELECT_ALL_POSTING_IMPORTS = """
    SELECT payload_json
    FROM posting_imports
    ORDER BY submitted_at DESC, import_key
"""

_DELETE_POSTING_IMPORT = """
    DELETE FROM posting_imports
    WHERE import_key = ?
"""


class PostingImportRequestStore:
    """SQLite store for posting import requests.

    Args:
        database_path: The SQLite database file to use.
    """

    def __init__(
        self, database_path: Path, *, workspace_file: ProfileWorkspaceFile | None = None
    ):
        self._database_path = database_path
        self._workspace_file = workspace_file
        self._create_table()

    def _create_table(self) -> None:
        """Create the posting import table if it does not exist."""
        connection = sqlite3.connect(self._database_path)

        try:
            connection.execute(_CREATE_POSTING_IMPORT_TABLE)
            connection.commit()
        finally:
            connection.close()

    def add(self, request: PostingImportRequest) -> None:
        """Store one posting import request.

        Args:
            request: The posting import request to store.
        """
        with posting_transaction(
            self._database_path, self._workspace_file, write=True
        ) as connection:
            connection.execute(
                _INSERT_POSTING_IMPORT,
                (
                    str(request.import_key),
                    request.schema_version,
                    request.submitted_at.isoformat(),
                    request.source.kind,
                    request.model_dump_json(),
                ),
            )

    def mark_parse_result(self, request: PostingImportRequest, *, failed: bool) -> None:
        if failed == request.parse_failed:
            return
        updated = request.model_copy(update={"parse_failed": failed})
        with posting_transaction(self._database_path, self._workspace_file, write=True) as connection:
            connection.execute(
                "UPDATE posting_imports SET payload_json = ? WHERE import_key = ?",
                (updated.model_dump_json(), str(updated.import_key)),
            )

    def get(self, import_key: UUID) -> PostingImportRequest | None:
        """Get one stored posting import request.

        Args:
            import_key: The posting import request to find.

        Returns:
            The stored request, or None if it does not exist.
        """
        connection = sqlite3.connect(self._database_path)
        try:
            return self.read(connection, import_key)
        finally:
            connection.close()

    @staticmethod
    def read(connection: sqlite3.Connection, import_key: UUID) -> PostingImportRequest | None:
        row = connection.execute(_SELECT_POSTING_IMPORT, (str(import_key),)).fetchone()
        if row is None:
            return None

        return PostingImportRequest.model_validate_json(row[0])

    def exists(self, import_key: UUID) -> bool:
        """Check whether a posting import request is stored.

        Args:
            import_key: The posting import request to find.

        Returns:
            True if the request exists, otherwise False.
        """
        connection = sqlite3.connect(self._database_path)

        try:
            row = connection.execute(
                _CHECK_POSTING_IMPORT_EXISTS,
                (str(import_key),),
            ).fetchone()
        finally:
            connection.close()

        return row is not None

    def get_all(self) -> tuple[PostingImportRequest, ...]:
        """Get all stored posting import requests.

        Returns:
            Stored requests ordered from newest to oldest.
        """
        connection = sqlite3.connect(self._database_path)

        try:
            rows = connection.execute(
                _SELECT_ALL_POSTING_IMPORTS
            ).fetchall()
        finally:
            connection.close()

        return tuple(
            PostingImportRequest.model_validate_json(row[0])
            for row in rows
        )

    def delete(self, import_key: UUID) -> bool:
        """Delete one stored posting import request.

        Args:
            import_key: The posting import request to delete.

        Returns:
            True if the request was deleted, otherwise False.
        """
        connection = sqlite3.connect(self._database_path)

        try:
            cursor = connection.execute(
                _DELETE_POSTING_IMPORT,
                (str(import_key),),
            )
            connection.commit()
            deleted = cursor.rowcount > 0
        finally:
            connection.close()

        return deleted
