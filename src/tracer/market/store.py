import sqlite3
from contextlib import closing
from pathlib import Path

from pydantic import ValidationError

from .models import ImportedMarketObservation


_SELECT = "SELECT payload_json FROM market_observation WHERE singleton = 1"


def _read_observation(payload: str) -> ImportedMarketObservation:
    try:
        return ImportedMarketObservation.model_validate_json(payload)
    except ValidationError:
        raise sqlite3.DataError("Stored Market observation is invalid") from None


class MarketObservationStore:
    """Keep the currently accepted observation in the application's SQLite file."""

    def __init__(self, database_path: Path):
        self._database_path = database_path

    def get(self) -> ImportedMarketObservation | None:
        with closing(sqlite3.connect(self._database_path)) as connection:
            connection.execute("BEGIN")
            exists = connection.execute(
                "SELECT 1 FROM sqlite_master "
                "WHERE type = 'table' AND name = 'market_observation'"
            ).fetchone()
            if exists is None:
                return None
            row = connection.execute(_SELECT).fetchone()
        return _read_observation(row[0]) if row else None

    def replace(
        self, observation: ImportedMarketObservation
    ) -> ImportedMarketObservation:
        with closing(sqlite3.connect(self._database_path)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute("""
                CREATE TABLE IF NOT EXISTS market_observation (
                    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
                    file_sha256 TEXT NOT NULL,
                    payload_json TEXT NOT NULL
                )
            """)
            written = connection.execute(
                """
                INSERT INTO market_observation (singleton, file_sha256, payload_json)
                VALUES (1, ?, ?)
                ON CONFLICT (singleton) DO UPDATE SET
                    file_sha256 = excluded.file_sha256,
                    payload_json = excluded.payload_json
                WHERE market_observation.file_sha256 <> excluded.file_sha256
                """,
                (observation.file_sha256, observation.model_dump_json()),
            )
            if written.rowcount:
                return observation
            (payload,) = connection.execute(_SELECT).fetchone()
            return _read_observation(payload)
