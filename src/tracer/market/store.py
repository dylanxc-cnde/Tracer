import json
import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from dataclasses import dataclass
from pathlib import Path
from uuid import UUID

from pydantic import BaseModel, ValidationError

from .models import (
    ImportedMarketObservation,
    MarketObservationComparison,
    MarketObservedPostingReference,
    MarketTrackedPosting,
    MarketTrackingSettings,
)


_SELECT = "SELECT payload_json FROM market_observation WHERE singleton = 1"


def _decode[T: BaseModel](model: type[T], payload: str) -> T:
    try:
        return model.model_validate_json(payload)
    except ValidationError:
        raise sqlite3.DataError("Stored Market observation is invalid") from None


def _table_exists(connection: sqlite3.Connection, table: str) -> bool:
    return (
        connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
            (table,),
        ).fetchone()
        is not None
    )


@dataclass(frozen=True)
class StoredMarketTracking:
    settings: MarketTrackingSettings
    latest: ImportedMarketObservation
    comparison: MarketObservationComparison | None


class MarketObservationStore:
    """Keep browsable observations and the active tracking series in one SQLite file."""

    def __init__(self, database_path: Path):
        self._database_path = database_path

    @contextmanager
    def transaction(self, *, write: bool = False) -> Iterator[sqlite3.Connection]:
        with closing(sqlite3.connect(self._database_path)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield connection

    def read_current(self) -> ImportedMarketObservation | None:
        """Read one snapshot without creating a missing workspace database."""
        if not self._database_path.exists():
            return None
        uri = self._database_path.resolve().as_uri() + "?mode=ro"
        with closing(sqlite3.connect(uri, uri=True)) as connection:
            connection.execute("BEGIN")
            return self.get(connection)

    @staticmethod
    def get(connection: sqlite3.Connection) -> ImportedMarketObservation | None:
        if not _table_exists(connection, "market_observation"):
            return None
        row = connection.execute(_SELECT).fetchone()
        return _decode(ImportedMarketObservation, row[0]) if row else None

    @staticmethod
    def linked_cards(connection: sqlite3.Connection, file_sha256: str) -> dict[str, UUID]:
        if not _table_exists(connection, "market_observation_card_links"):
            return {}
        rows = connection.execute(
            """
            SELECT link.posting_id, link.card_key
            FROM market_observation_card_links AS link
            JOIN posting_cards AS card ON card.card_key = link.card_key
            WHERE link.file_sha256 = ?
            """,
            (file_sha256,),
        )
        try:
            return {posting_id: UUID(card_key) for posting_id, card_key in rows}
        except (TypeError, ValueError):
            raise sqlite3.DataError("Stored Market card link is invalid") from None

    @staticmethod
    def link_card(
        connection: sqlite3.Connection,
        observation: MarketObservedPostingReference,
        card_key: UUID,
    ) -> None:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS market_observation_card_links (
                file_sha256 TEXT NOT NULL,
                posting_id TEXT NOT NULL,
                card_key TEXT NOT NULL UNIQUE
                    REFERENCES posting_cards(card_key) ON DELETE CASCADE,
                PRIMARY KEY (file_sha256, posting_id)
            )
        """)
        connection.execute(
            "INSERT INTO market_observation_card_links (file_sha256, posting_id, card_key) "
            "VALUES (?, ?, ?)",
            (observation.file_sha256, observation.posting_id, str(card_key)),
        )

    @staticmethod
    def replace(
        connection: sqlite3.Connection,
        observation: ImportedMarketObservation,
    ) -> ImportedMarketObservation:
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
        return _decode(ImportedMarketObservation, payload)

    @staticmethod
    def get_tracking(connection: sqlite3.Connection) -> StoredMarketTracking | None:
        if not _table_exists(connection, "market_observation_tracking"):
            return None
        row = connection.execute(
            "SELECT settings_json, latest_json, comparison_json "
            "FROM market_observation_tracking WHERE singleton=1",
        ).fetchone()
        if row is None:
            return None
        settings, latest, comparison = row
        return StoredMarketTracking(
            settings=_decode(MarketTrackingSettings, settings),
            latest=_decode(ImportedMarketObservation, latest),
            comparison=_decode(MarketObservationComparison, comparison)
            if comparison is not None
            else None,
        )

    @staticmethod
    def start_tracking(
        connection: sqlite3.Connection, tracked: StoredMarketTracking
    ) -> None:
        connection.execute("""
            CREATE TABLE market_observation_tracking (
                singleton INTEGER PRIMARY KEY CHECK (singleton=1),
                settings_json TEXT NOT NULL,
                latest_json TEXT NOT NULL,
                comparison_json TEXT
            )
        """)
        connection.execute("""
            CREATE TABLE market_observation_tracked_postings (
                source_posting_id TEXT PRIMARY KEY NOT NULL,
                evidence_json TEXT NOT NULL
            )
        """)
        connection.execute(
            "INSERT INTO market_observation_tracking VALUES (1,?,?,NULL)",
            (tracked.settings.model_dump_json(), tracked.latest.model_dump_json()),
        )

    @staticmethod
    def set_tracking_settings(
        connection: sqlite3.Connection, settings: MarketTrackingSettings
    ) -> None:
        connection.execute(
            "UPDATE market_observation_tracking SET settings_json=? WHERE singleton=1",
            (settings.model_dump_json(),),
        )

    @staticmethod
    def advance_tracking(
        connection: sqlite3.Connection,
        latest: ImportedMarketObservation,
        comparison: MarketObservationComparison,
    ) -> None:
        connection.execute(
            "UPDATE market_observation_tracking SET latest_json=?, comparison_json=? WHERE singleton=1",
            (latest.model_dump_json(), comparison.model_dump_json()),
        )

    @staticmethod
    def get_tracked_postings(
        connection: sqlite3.Connection,
        ids: tuple[str, ...],
    ) -> dict[str, MarketTrackedPosting]:
        rows = connection.execute(
            """
            SELECT posting.source_posting_id, posting.evidence_json
            FROM json_each(?) AS requested
            JOIN market_observation_tracked_postings AS posting
                ON posting.source_posting_id = requested.value
            """,
            (json.dumps(ids),),
        )
        return {
            identity: _decode(MarketTrackedPosting, evidence)
            for identity, evidence in rows
        }

    @staticmethod
    def record_tracked_postings(
        connection: sqlite3.Connection,
        postings: tuple[MarketTrackedPosting, ...],
    ) -> None:
        connection.executemany(
            """
            INSERT INTO market_observation_tracked_postings VALUES (?,?)
            ON CONFLICT (source_posting_id) DO UPDATE SET evidence_json=excluded.evidence_json
            """,
            (
                (
                    posting.job.source_posting_id,
                    posting.model_dump_json(),
                )
                for posting in postings
            ),
        )
