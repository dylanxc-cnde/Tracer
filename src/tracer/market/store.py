import json
import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from dataclasses import dataclass
from pathlib import Path
from uuid import UUID

from pydantic import BaseModel, ValidationError

from tracer.postings.stores.workspace_transaction import posting_transaction
from tracer.settings.workspace_file import ProfileWorkspaceFile

from .models import (
    ImportedMarketObservation,
    MarketObservationChange,
    MarketObservationComparison,
    MarketObservedPostingReference,
    MarketSnapshotRef,
    MarketTrackedPosting,
    MarketTrackingReviewItem,
    MarketTrackingSettings,
)


_SELECT = "SELECT file_sha256, payload_json FROM market_observation WHERE singleton = 1"
_TRACKING_REVIEW_TABLE = "market_observation_tracking_review"
_SELECT_TRACKING_REVIEW = """
    SELECT file_sha256, posting_id, snapshot_json, change_json, status, revision
    FROM market_observation_tracking_review
"""


def _decode[T: BaseModel](model: type[T], payload: str) -> T:
    try:
        return model.model_validate_json(payload)
    except ValidationError:
        raise sqlite3.DataError("Stored Market observation is invalid") from None


def _decode_observation(row: tuple[str, str]) -> ImportedMarketObservation:
    digest, payload = row
    observation = _decode(ImportedMarketObservation, payload)
    if observation.file_sha256 != digest:
        raise sqlite3.DataError("Stored Market observation does not match its digest")
    return observation


def _table_exists(connection: sqlite3.Connection, table: str) -> bool:
    return (
        connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
            (table,),
        ).fetchone()
        is not None
    )


def _review_item(row: tuple[str, str, str, str, str, int]) -> MarketTrackingReviewItem:
    file_sha256, posting_id, snapshot_json, change_json, status, revision = row
    snapshot = _decode(MarketSnapshotRef, snapshot_json)
    change = _decode(MarketObservationChange, change_json)
    if snapshot.file_sha256 != file_sha256 or change.job.source_posting_id != posting_id:
        raise sqlite3.DataError("Stored Market review does not match its key")
    try:
        return MarketTrackingReviewItem(snapshot=snapshot, change=change, status=status, revision=revision)
    except ValidationError:
        raise sqlite3.DataError("Stored Market review status is invalid") from None


def verify_tracking_review_archive(connection: sqlite3.Connection, tables: set[str]) -> None:
    """Validate an optional review ledger when inspecting a portable workspace."""
    if _TRACKING_REVIEW_TABLE not in tables:
        return
    columns = connection.execute(
        'SELECT name, type, "notnull", pk, hidden FROM pragma_table_xinfo(?) ORDER BY cid',
        (_TRACKING_REVIEW_TABLE,),
    ).fetchall()
    if "market_observation_tracking" not in tables or columns != [
        ("file_sha256", "TEXT", 1, 1, 0),
        ("posting_id", "TEXT", 1, 2, 0),
        ("snapshot_json", "TEXT", 1, 0, 0),
        ("change_json", "TEXT", 1, 0, 0),
        ("status", "TEXT", 1, 0, 0),
        ("revision", "INTEGER", 1, 0, 0),
    ]:
        raise sqlite3.DataError("Stored Market review schema is invalid")
    snapshots: dict[str, MarketSnapshotRef] = {}
    for row in connection.execute(_SELECT_TRACKING_REVIEW):
        item = _review_item(row)
        if snapshots.setdefault(item.snapshot.file_sha256, item.snapshot) != item.snapshot:
            raise sqlite3.DataError("Stored Market review has inconsistent snapshot metadata")


@dataclass(frozen=True)
class StoredMarketTracking:
    settings: MarketTrackingSettings
    latest: ImportedMarketObservation
    comparison: MarketObservationComparison | None


@dataclass(frozen=True)
class StoredRelinkOrigin:
    file_sha256: str
    posting_id: str
    card_key: str
    original_card: str
    request_hash: str | None
    payload_json: str | None
    raw_json: bytes | None


class MarketObservationStore:
    """Keep browsable observations and the active tracking series in one SQLite file."""

    def __init__(self, database_path: Path):
        self._database_path = database_path

    @contextmanager
    def transaction(
        self, *, write: bool = False, workspace_file: ProfileWorkspaceFile | None = None,
    ) -> Iterator[sqlite3.Connection]:
        if workspace_file is not None:
            with posting_transaction(self._database_path, workspace_file, write=write, foreign_keys=write) as connection:
                yield connection
            return
        with closing(sqlite3.connect(self._database_path)) as connection, connection:
            if write:
                connection.execute("PRAGMA foreign_keys = ON")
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
    def get(
        connection: sqlite3.Connection, *, file_sha256: str | None = None,
    ) -> ImportedMarketObservation | None:
        if not _table_exists(connection, "market_observation"):
            return None
        if file_sha256 is None:
            row = connection.execute(_SELECT).fetchone()
        else:
            row = connection.execute(f"{_SELECT} AND file_sha256 = ?", (file_sha256,)).fetchone()
        if row is None:
            return None
        return _decode_observation(row)

    @staticmethod
    def linked_cards(connection: sqlite3.Connection, file_sha256: str) -> dict[str, UUID]:
        if not _table_exists(connection, "market_observation_card_links"):
            return {}
        direct = connection.execute(
            """
            SELECT link.posting_id, link.card_key
            FROM market_observation_card_links AS link
            JOIN posting_cards AS card ON card.card_key = link.card_key
            WHERE link.file_sha256 = ?
            """,
            (file_sha256,),
        )
        try:
            cards = {posting_id: UUID(card_key) for posting_id, card_key in direct}
            if _table_exists(connection, "market_observation_card_aliases"):
                aliases = connection.execute(
                    """
                    SELECT a.posting_id, link.card_key
                    FROM market_observation_card_aliases AS a
                    JOIN market_observation_card_links AS link
                        ON link.file_sha256 = a.original_file_sha256 AND link.posting_id = a.posting_id
                    JOIN posting_cards AS card ON card.card_key = link.card_key
                    WHERE a.file_sha256 = ?
                    """,
                    (file_sha256,),
                )
                for posting_id, card_key in aliases:
                    if posting_id in cards:
                        raise sqlite3.DataError("Stored Market Card associations overlap")
                    cards[posting_id] = UUID(card_key)
            return cards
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
    def has_direct_links(connection: sqlite3.Connection, file_sha256: str) -> bool:
        return _table_exists(connection, "market_observation_card_links") and (
            connection.execute(
                "SELECT 1 FROM market_observation_card_links WHERE file_sha256 = ? LIMIT 1",
                (file_sha256,),
            ).fetchone()
            is not None
        )

    @staticmethod
    def read_relink_evidence(
        connection: sqlite3.Connection, file_sha256: str,
    ) -> tuple[str, bytes | None] | None:
        if not _table_exists(connection, "market_observation_relink_evidence"):
            return None
        return connection.execute(
            "SELECT payload_json, raw_json FROM market_observation_relink_evidence WHERE file_sha256 = ?",
            (file_sha256,),
        ).fetchone()

    @staticmethod
    def save_relink_evidence(
        connection: sqlite3.Connection, file_sha256: str, payload_json: str, raw_json: bytes | None,
    ) -> None:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS market_observation_relink_evidence (
                file_sha256 TEXT PRIMARY KEY NOT NULL,
                payload_json TEXT NOT NULL,
                raw_json BLOB
            )
        """)
        connection.execute(
            """
            INSERT INTO market_observation_relink_evidence VALUES (?, ?, ?)
            ON CONFLICT(file_sha256) DO UPDATE SET raw_json = excluded.raw_json
            WHERE market_observation_relink_evidence.raw_json IS NULL
                AND excluded.raw_json IS NOT NULL
                AND market_observation_relink_evidence.payload_json = excluded.payload_json
            """,
            (file_sha256, payload_json, raw_json),
        )

    @staticmethod
    def prune_relink_evidence(connection: sqlite3.Connection, active_digest: str) -> None:
        # Keep the active file and any versions still used by saved Cards.
        delete = "DELETE FROM market_observation_relink_evidence WHERE file_sha256 <> ?"
        if _table_exists(connection, "market_observation_card_links"):
            delete += " AND file_sha256 NOT IN (SELECT file_sha256 FROM market_observation_card_links)"
        if _table_exists(connection, "market_observation_card_aliases"):
            delete += " AND file_sha256 NOT IN (SELECT file_sha256 FROM market_observation_card_aliases)"
        connection.execute(delete, (active_digest,))

    @staticmethod
    def relink_origins(
        connection: sqlite3.Connection,
        reference: MarketObservedPostingReference,
        existing_origin: str | None,
    ) -> Iterator[StoredRelinkOrigin]:
        return MarketObservationStore._direct_card_origins(
            connection,
            """
            WHERE link.posting_id = ? AND link.file_sha256 <> ?
                AND (? IS NULL OR link.file_sha256 = ?)
            """,
            (reference.posting_id, reference.file_sha256, existing_origin, existing_origin),
        )

    @staticmethod
    def original_card_link(
        connection: sqlite3.Connection, card_key: UUID,
    ) -> StoredRelinkOrigin | None:
        origins = MarketObservationStore._direct_card_origins(
            connection, "WHERE link.card_key = ?", (str(card_key),),
        )
        origin = next(origins, None)
        if next(origins, None) is not None:
            raise sqlite3.DataError("Stored original Market Card link is ambiguous")
        return origin

    @staticmethod
    def _direct_card_origins(
        connection: sqlite3.Connection, predicate: str, parameters: tuple[str | None, ...],
    ) -> Iterator[StoredRelinkOrigin]:
        if not _table_exists(connection, "market_observation_card_links"):
            return
        if _table_exists(connection, "market_observation_relink_evidence"):
            evidence_columns = "evidence.payload_json, evidence.raw_json"
            evidence_join = """LEFT JOIN market_observation_relink_evidence AS evidence
                                ON evidence.file_sha256 = link.file_sha256"""
        else:
            evidence_columns = "NULL, NULL"
            evidence_join = ""
        rows = connection.execute(
            f"""
            SELECT link.file_sha256, link.posting_id, link.card_key, card.original_payload_json,
                   receipt.request_hash, {evidence_columns}
            FROM market_observation_card_links AS link
            JOIN posting_cards AS card ON card.card_key = link.card_key
            LEFT JOIN posting_card_creation_receipts AS receipt ON receipt.card_key = link.card_key
            {evidence_join}
            {predicate}
            """,
            parameters,
        )
        yield from (StoredRelinkOrigin(*row) for row in rows)

    @staticmethod
    def alias_origin(
        connection: sqlite3.Connection, reference: MarketObservedPostingReference,
    ) -> str | None:
        if not _table_exists(connection, "market_observation_card_aliases"):
            return None
        row = connection.execute(
            "SELECT original_file_sha256 FROM market_observation_card_aliases "
            "WHERE file_sha256 = ? AND posting_id = ?",
            (reference.file_sha256, reference.posting_id),
        ).fetchone()
        return row[0] if row else None

    @staticmethod
    def alias_card(
        connection: sqlite3.Connection, reference: MarketObservedPostingReference, original_digest: str,
    ) -> None:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS market_observation_card_aliases (
                file_sha256 TEXT NOT NULL,
                posting_id TEXT NOT NULL,
                original_file_sha256 TEXT NOT NULL,
                PRIMARY KEY(file_sha256, posting_id),
                FOREIGN KEY(original_file_sha256, posting_id)
                    REFERENCES market_observation_card_links(file_sha256, posting_id) ON DELETE CASCADE,
                CHECK(file_sha256 <> original_file_sha256)
            )
        """)
        connection.execute(
            "INSERT INTO market_observation_card_aliases VALUES (?, ?, ?)",
            (reference.file_sha256, reference.posting_id, original_digest),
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
        existing = connection.execute(_SELECT).fetchone()
        if existing is None:
            raise sqlite3.DataError("Market observation was not recorded")
        return _decode_observation(existing)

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
        written = connection.execute(
            "UPDATE market_observation_tracking SET latest_json=?, comparison_json=? WHERE singleton=1",
            (latest.model_dump_json(), comparison.model_dump_json()),
        )
        if written.rowcount != 1:
            raise sqlite3.DataError("Market tracking comparison was not saved")

    @staticmethod
    def read_tracking_review(
        connection: sqlite3.Connection, comparison: MarketObservationComparison | None,
    ) -> tuple[MarketTrackingReviewItem, ...]:
        items: dict[tuple[str, str], MarketTrackingReviewItem] = {}
        if _table_exists(connection, _TRACKING_REVIEW_TABLE):
            for row in connection.execute(_SELECT_TRACKING_REVIEW):
                items[(row[0], row[1])] = _review_item(row)
        if comparison is not None:
            for change in comparison.changes:
                key = (comparison.current.file_sha256, change.job.source_posting_id)
                if key not in items:
                    items[key] = MarketTrackingReviewItem(snapshot=comparison.current, change=change)
        return tuple(sorted(items.values(), key=lambda item: (
            -item.snapshot.observed_on.toordinal(), item.snapshot.file_sha256, item.change.job.source_posting_id,
        )))

    @staticmethod
    def read_tracking_review_item(
        connection: sqlite3.Connection, file_sha256: str, posting_id: str,
        comparison: MarketObservationComparison | None = None,
    ) -> MarketTrackingReviewItem | None:
        if _table_exists(connection, _TRACKING_REVIEW_TABLE):
            row = connection.execute(
                _SELECT_TRACKING_REVIEW + "WHERE file_sha256 = ? AND posting_id = ?",
                (file_sha256, posting_id),
            ).fetchone()
            if row is not None:
                return _review_item(row)
        if comparison is not None and comparison.current.file_sha256 == file_sha256:
            for change in comparison.changes:
                if change.job.source_posting_id == posting_id:
                    return MarketTrackingReviewItem(snapshot=comparison.current, change=change)
        return None

    @staticmethod
    def remember_tracking_review(
        connection: sqlite3.Connection, comparison: MarketObservationComparison | None,
    ) -> None:
        if comparison is None or not comparison.changes:
            return
        connection.execute("""
            CREATE TABLE IF NOT EXISTS market_observation_tracking_review (
                file_sha256 TEXT NOT NULL,
                posting_id TEXT NOT NULL,
                snapshot_json TEXT NOT NULL,
                change_json TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('pending', 'handled', 'later')),
                revision INTEGER NOT NULL CHECK (revision >= 0),
                PRIMARY KEY (file_sha256, posting_id)
            )
            """)
        snapshot = comparison.current
        snapshot_json = snapshot.model_dump_json()
        existing_ids = {row[0] for row in connection.execute(
            "SELECT posting_id FROM market_observation_tracking_review WHERE file_sha256 = ?",
            (snapshot.file_sha256,),
        )}
        pending = [
            (snapshot.file_sha256, change.job.source_posting_id, snapshot_json, change.model_dump_json())
            for change in comparison.changes
            if change.job.source_posting_id not in existing_ids
        ]
        inserted = connection.executemany("""
            INSERT INTO market_observation_tracking_review
                (file_sha256, posting_id, snapshot_json, change_json, status, revision)
            VALUES (?, ?, ?, ?, 'pending', 0)
            """, pending)
        if inserted.rowcount != len(pending):
            raise sqlite3.DataError("Market changes were not recorded for review")

    @staticmethod
    def set_tracking_review_status(connection: sqlite3.Connection, item: MarketTrackingReviewItem) -> None:
        connection.execute("""
            UPDATE market_observation_tracking_review SET status = ?, revision = ?
            WHERE file_sha256 = ? AND posting_id = ? AND revision = ?
            """, (item.status, item.revision, item.snapshot.file_sha256, item.change.job.source_posting_id, item.revision - 1))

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
        written = connection.executemany(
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
        if written.rowcount != len(postings):
            raise sqlite3.DataError("Market tracking posting evidence was not saved")
