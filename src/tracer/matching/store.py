import sqlite3
from pathlib import Path
from uuid import UUID

from .models import MatchRecord


class MatchStore:
    """Keep every evaluation and judgment revision; never alter Card payloads."""

    def __init__(self, database_path: Path):
        self.database_path = database_path

    @staticmethod
    def _has_revisions(connection: sqlite3.Connection) -> bool:
        return connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='match_revisions'"
        ).fetchone() is not None

    @classmethod
    def read_all(
        cls, connection: sqlite3.Connection, card_key: UUID
    ) -> tuple[MatchRecord, ...]:
        if not cls._has_revisions(connection):
            return ()
        rows = connection.execute(
            "SELECT payload_json FROM match_revisions WHERE card_key=? "
            "ORDER BY version DESC, revision DESC", (str(card_key),)
        ).fetchall()
        return tuple(MatchRecord.model_validate_json(row[0]) for row in rows)

    @classmethod
    def read_revision(
        cls,
        connection: sqlite3.Connection,
        card_key: UUID,
        match_id: UUID,
        revision: int,
    ) -> MatchRecord | None:
        if not cls._has_revisions(connection):
            return None
        row = connection.execute(
            "SELECT payload_json FROM match_revisions "
            "WHERE match_id=? AND revision=? AND card_key=?",
            # SQLite compares the integer column by numeric affinity, even when
            # an out-of-range positive request revision cannot fit a bound int.
            (str(match_id), str(revision), str(card_key)),
        ).fetchone()
        if row is None:
            return None
        record = MatchRecord.model_validate_json(row[0])
        if (record.card_key, record.match_id, record.revision) != (
            card_key, match_id, revision
        ):
            return None
        return record

    @staticmethod
    def append(connection: sqlite3.Connection, record: MatchRecord) -> None:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS match_revisions (
                match_id TEXT NOT NULL,
                card_key TEXT NOT NULL,
                version INTEGER NOT NULL,
                revision INTEGER NOT NULL,
                payload_json TEXT NOT NULL,
                PRIMARY KEY(match_id, revision),
                UNIQUE(card_key, version, revision)
            )
        """)
        connection.execute(
            "INSERT INTO match_revisions VALUES(?,?,?,?,?)",
            (str(record.match_id), str(record.card_key), record.version,
             record.revision, record.model_dump_json()),
        )
