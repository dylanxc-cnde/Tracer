import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

from pydantic import ValidationError

from ..models.posting_watchlist import (
    LatestSourceCheck,
    WatchedCardIdentity,
    WatchedPostingCard,
)


_SELECT_WATCHED_CARDS = """
    SELECT watch.card_key, watch.watch_id, watch.watched_at,
           latest.result, latest.recorded_at,
           latest.check_id IS NOT NULL AS source_check_exists,
           card.card_key IS NOT NULL AS card_exists,
           CASE WHEN typeof(card.position_title) = 'text' THEN card.position_title END
               AS position_title,
           CASE WHEN typeof(card.company_name) = 'text' THEN card.company_name END
               AS company_name,
           CASE WHEN json_valid(card.payload_json) THEN
               CASE WHEN json_type(card.payload_json, '$.posting_alias') = 'text' THEN
                   json_extract(card.payload_json, '$.posting_alias')
               END
           END AS posting_alias,
           CASE WHEN json_valid(card.payload_json) THEN
               CASE WHEN json_type(
                   card.payload_json, '$.posting.work_conditions.primary_address.value'
               ) = 'text' AND json_extract(
                   card.payload_json, '$.posting.work_conditions.primary_address.origin'
               ) IN ('source', 'user_defined') THEN
                   json_extract(card.payload_json, '$.posting.work_conditions.primary_address.value')
               END
           END AS primary_address,
           CASE WHEN json_valid(card.payload_json) THEN
               CASE WHEN json_type(
                   card.payload_json, '$.posting.identity.external_job_id.value'
               ) = 'text' AND json_extract(
                   card.payload_json, '$.posting.identity.external_job_id.origin'
               ) IN ('source', 'user_defined') THEN
                   json_extract(card.payload_json, '$.posting.identity.external_job_id.value')
               END
           END AS external_job_id
    FROM posting_watchlist AS watch
    LEFT JOIN posting_cards AS card ON card.card_key = watch.card_key
    LEFT JOIN posting_source_checks AS latest ON latest.check_id = (
        SELECT check_id FROM posting_source_checks
        WHERE card_key = watch.card_key
        ORDER BY recorded_at DESC, check_id DESC
        LIMIT 1
    )
"""


class PostingWatchlistStore:
    """Manage explicit watch membership for existing saved Cards."""

    def __init__(self, database_path: Path):
        self._database_path = database_path
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute("""
                CREATE TABLE IF NOT EXISTS posting_watchlist (
                    card_key TEXT PRIMARY KEY NOT NULL
                        REFERENCES posting_cards(card_key) ON DELETE CASCADE,
                    watch_id TEXT NOT NULL,
                    watched_at TEXT NOT NULL
                )
            """)
            self._upgrade_watch_ids(connection)

    @staticmethod
    def _upgrade_watch_ids(connection: sqlite3.Connection) -> None:
        if any(
            column[1] == "watch_id"
            for column in connection.execute("PRAGMA table_info(posting_watchlist)")
        ):
            return
        # SQLite requires a default when adding a non-null column to an existing table.
        connection.execute(
            "ALTER TABLE posting_watchlist ADD COLUMN watch_id TEXT NOT NULL DEFAULT ''"
        )
        keys = connection.execute("SELECT card_key FROM posting_watchlist").fetchall()
        connection.executemany(
            "UPDATE posting_watchlist SET watch_id = ? WHERE card_key = ?",
            ((str(uuid4()), key) for (key,) in keys),
        )

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        with closing(sqlite3.connect(self._database_path)) as connection, connection:
            connection.execute("PRAGMA foreign_keys = ON")
            connection.row_factory = sqlite3.Row
            yield connection

    def list_watched(self) -> tuple[WatchedPostingCard, ...]:
        with self._connect() as connection:
            rows = connection.execute(
                _SELECT_WATCHED_CARDS
                + " ORDER BY watch.watched_at DESC, watch.card_key DESC"
            ).fetchall()
        return tuple(self._to_card(row) for row in rows)

    def watch(self, card_key: UUID) -> WatchedPostingCard | None:
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            key = str(card_key)
            watched_at = datetime.now(UTC).isoformat(timespec="microseconds")
            connection.execute(
                "INSERT INTO posting_watchlist (card_key, watch_id, watched_at) "
                "SELECT card_key, ?, ? FROM posting_cards WHERE card_key = ? "
                "ON CONFLICT(card_key) DO NOTHING",
                (str(uuid4()), watched_at, key),
            )
            row = connection.execute(
                _SELECT_WATCHED_CARDS + " WHERE watch.card_key = ?",
                (key,),
            ).fetchone()
            return self._to_card(row) if row is not None else None

    @staticmethod
    def _to_card(row: sqlite3.Row) -> WatchedPostingCard:
        has_source_check = bool(row["source_check_exists"])
        observation = (
            PostingWatchlistStore._to_source_check(row) if has_source_check else None
        )
        identity = None
        if row["card_exists"]:
            identity = WatchedCardIdentity(
                posting_alias=row["posting_alias"],
                position_title=row["position_title"],
                company_name=row["company_name"],
                primary_address=row["primary_address"],
                external_job_id=row["external_job_id"],
            )
        return WatchedPostingCard(
            card_key=UUID(row["card_key"]),
            watch_id=UUID(row["watch_id"]),
            watched_at=datetime.fromisoformat(row["watched_at"]),
            last_source_check=observation,
            card_identity=identity,
            last_source_check_unavailable=has_source_check and observation is None,
        )

    @staticmethod
    def _to_source_check(row: sqlite3.Row) -> LatestSourceCheck | None:
        stored_time = row["recorded_at"]
        if not isinstance(stored_time, str):
            return None
        # Stored checks use ISO timestamps. Pydantic also accepts numeric epoch values.
        try:
            recorded_at = datetime.fromisoformat(stored_time)
        except ValueError:
            return None
        try:
            return LatestSourceCheck(result=row["result"], recorded_at=recorded_at)
        except ValidationError:
            return None

    def unwatch(self, card_key: UUID, expected_watch_id: UUID | None = None) -> bool:
        """Remove a membership or return false if its identity changed."""
        key = str(card_key)
        expected_id = str(expected_watch_id) if expected_watch_id is not None else None
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            deleted = connection.execute(
                "DELETE FROM posting_watchlist WHERE card_key = ? "
                "AND (? IS NULL OR watch_id = ?)",
                (key, expected_id, expected_id),
            )
            if deleted.rowcount > 0:
                return True
            membership = connection.execute(
                "SELECT 1 FROM posting_watchlist WHERE card_key = ?", (key,)
            ).fetchone()
            return membership is None
