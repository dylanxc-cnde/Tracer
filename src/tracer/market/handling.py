import sqlite3
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

from .models import MarketTrackingReviewItem
from .store import MarketObservationStore, _review_item, _table_exists


_TABLE = "market_observation_handling"
_READ = "SELECT file_sha256, posting_id, revision, handled_at FROM market_observation_handling"
_BERLIN = ZoneInfo("Europe/Berlin")


def record_handled_review(connection: sqlite3.Connection, item: MarketTrackingReviewItem) -> None:
    connection.execute("""
        CREATE TABLE IF NOT EXISTS market_observation_handling (
            file_sha256 TEXT NOT NULL,
            posting_id TEXT NOT NULL,
            revision INTEGER NOT NULL CHECK (revision > 0),
            handled_at TEXT NOT NULL,
            PRIMARY KEY (file_sha256, posting_id, revision),
            FOREIGN KEY (file_sha256, posting_id)
                REFERENCES market_observation_tracking_review(file_sha256, posting_id)
        )
        """)
    connection.execute("""
        CREATE INDEX IF NOT EXISTS market_observation_handling_by_time
        ON market_observation_handling (handled_at)
        """)
    key = (item.snapshot.file_sha256, item.change.job.source_posting_id, item.revision)
    handled_at = datetime.now(UTC).isoformat()
    written = connection.execute("INSERT INTO market_observation_handling VALUES(?,?,?,?)", (*key, handled_at))
    saved = connection.execute(
        _READ + " WHERE file_sha256=? AND posting_id=? AND revision=?", key,
    ).fetchone()
    if written.rowcount != 1 or saved != (*key, handled_at):
        raise sqlite3.DataError("Market handling receipt was not saved")


def _handled_item(
    item: MarketTrackingReviewItem | None, revision: int, value: str,
) -> tuple[datetime, MarketTrackingReviewItem]:
    try:
        handled_at = datetime.fromisoformat(value)
        handled_on = handled_at.astimezone(_BERLIN).date() if handled_at.tzinfo == UTC else None
    except (OverflowError, TypeError, ValueError):
        raise sqlite3.DataError("Invalid Market handling date") from None
    if (
        handled_on is None or handled_at.isoformat() != value
        or item is None or handled_on < item.snapshot.observed_on
        or type(revision) is not int or not 0 < revision <= item.revision
        or (revision == item.revision and item.status != "handled")
    ):
        raise sqlite3.DataError("Market handling receipt contradicts the stored review")
    return handled_at, item.model_copy(update={"status": "handled", "revision": revision})


def read_handled_reviews(
    connection: sqlite3.Connection, start: datetime, end: datetime,
) -> tuple[tuple[tuple[datetime, MarketTrackingReviewItem], ...], int]:
    if not _table_exists(connection, "market_observation_tracking_review"):
        return (), 0
    if not _table_exists(connection, _TABLE):
        undated, = connection.execute(
            "SELECT count(*) FROM market_observation_tracking_review WHERE status='handled'",
        ).fetchone()
        return (), undated
    processed: dict[tuple[str, str], tuple[datetime, MarketTrackingReviewItem]] = {}
    rows = connection.execute("""
        SELECT handling.file_sha256, handling.posting_id, handling.revision, handling.handled_at,
               review.snapshot_json, review.change_json, review.status, review.revision
        FROM market_observation_handling AS handling
        LEFT JOIN market_observation_tracking_review AS review
            ON review.file_sha256=handling.file_sha256 AND review.posting_id=handling.posting_id
        WHERE handling.handled_at>=? AND handling.handled_at<?
        ORDER BY handling.handled_at DESC, handling.file_sha256, handling.posting_id, handling.revision DESC
        """, (start.astimezone(UTC).isoformat(), end.astimezone(UTC).isoformat()))
    for digest, posting, revision, handled_at, snapshot, change, status, review_revision in rows:
        item = _review_item((digest, posting, snapshot, change, status, review_revision)) if snapshot is not None else None
        entry = _handled_item(item, revision, handled_at)
        processed.setdefault((digest, posting), entry)
    undated, = connection.execute("""
        SELECT count(*) FROM market_observation_tracking_review AS review
        WHERE status='handled' AND NOT EXISTS (
            SELECT 1 FROM market_observation_handling AS handling
            WHERE handling.file_sha256=review.file_sha256 AND handling.posting_id=review.posting_id
                AND handling.revision=review.revision
        )
        """).fetchone()
    return tuple(processed.values()), undated


def verify_market_handling_archive(connection: sqlite3.Connection, tables: set[str]) -> None:
    if _TABLE not in tables:
        return
    columns = connection.execute(
        'SELECT name, type, "notnull", pk, hidden FROM pragma_table_xinfo(?) ORDER BY cid', (_TABLE,),
    ).fetchall()
    foreign_keys = connection.execute(
        'SELECT seq, "table", "from", "to", on_update, on_delete FROM pragma_foreign_key_list(?)', (_TABLE,),
    ).fetchall()
    if (
        "market_observation_tracking_review" not in tables
        or columns != [
            ("file_sha256", "TEXT", 1, 1, 0), ("posting_id", "TEXT", 1, 2, 0),
            ("revision", "INTEGER", 1, 3, 0), ("handled_at", "TEXT", 1, 0, 0),
        ]
        or foreign_keys != [
            (0, "market_observation_tracking_review", "file_sha256", "file_sha256", "NO ACTION", "NO ACTION"),
            (1, "market_observation_tracking_review", "posting_id", "posting_id", "NO ACTION", "NO ACTION"),
        ]
    ):
        raise sqlite3.DataError("Invalid Market handling schema")
    items = {
        (item.snapshot.file_sha256, item.change.job.source_posting_id): item
        for item in MarketObservationStore.read_tracking_review(connection, None)
    }
    handled_keys = set()
    previous = None
    for digest, posting, revision, handled_at in connection.execute(_READ + " ORDER BY file_sha256, posting_id, revision"):
        key = (digest, posting)
        _handled_item(items.get(key), revision, handled_at)
        if previous == (digest, posting, revision - 1):
            raise sqlite3.DataError("Consecutive Market handling revisions require an intervening status change")
        previous = (digest, posting, revision)
        handled_keys.add(key)

    if "market_observation_tracked_postings" in tables:
        retained = MarketObservationStore.get_tracked_postings(
            connection, tuple(sorted({posting for _, posting in handled_keys})),
        )
        for digest, posting in handled_keys:
            evidence = retained.get(posting)
            if (
                evidence is not None and evidence.snapshot.file_sha256 == digest
                and evidence.job.model_dump(exclude={"card_key"})
                != items[(digest, posting)].change.job.model_dump(exclude={"card_key", "period"})
            ):
                raise sqlite3.DataError("Market handling receipt contradicts retained posting evidence")
