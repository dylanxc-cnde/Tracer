import hashlib
import json
import os
import shutil
import sqlite3
import zlib
from contextlib import closing, suppress
from datetime import date
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, BadZipFile, ZipFile

from tracer.home.models import ApplicationAssessmentReference, ApplicationCreation
from tracer.home.weekly_review import WeeklyReview, verify_weekly_review_archive
from tracer.market.decisions import MarketDecision, verify_market_decision_archive
from tracer.market.handling import verify_market_handling_archive
from tracer.market.models import (
    ImportedMarketObservation,
    MarketObservationChange,
    MarketObservedPostingReference,
    MarketSnapshotRef,
    MarketTrackedPosting,
)
from tracer.market.relink import (
    accepted_observation,
    decode_relink_evidence,
    matches_original_card,
    same_accepted_observation,
)
from tracer.market.store import MarketObservationStore, verify_tracking_review_archive
from tracer.matching.store import MatchStore
from tracer.postings.models.posting_card import PostingCard
from tracer.postings.services.create_posting_card import confirmation_request_hash
from tracer.settings.models import AppSettings


DATABASE_FILENAME = "tracer.sqlite3"
MANIFEST_FILENAME = "manifest.json"
ARCHIVE_FORMAT = "tracer-workspace"
ARCHIVE_VERSION = 1
MAX_DATABASE_BYTES = 2 * 1024**3
MAX_MANIFEST_BYTES = 1024
MAX_MATERIAL_CODE_POINTS = 20_000
MAX_MATERIAL_BYTES = MAX_MATERIAL_CODE_POINTS * 4
INVALID_APPLICATION_MATERIALS = (
    "The database contains incompatible application materials."
)
INVALID_APPLICATION_ASSESSMENTS = (
    "The database contains inconsistent application assessments."
)
INVALID_MARKET_CARD_LINKS = "The database contains inconsistent Market Card links."
INVALID_MARKET_TRACKING_REVIEW = "The database contains inconsistent Market change reviews."
INVALID_MARKET_DECISIONS = "The database contains inconsistent Market comparison decisions."
INVALID_WEEKLY_REVIEWS = "The database contains inconsistent weekly reviews."
INVALID_OBSERVATION_DATES = "The database contains conflicting Market observation dates."
_MARKET_RELINK_EVIDENCE = "market_observation_relink_evidence"
_MARKET_CARD_ALIASES = "market_observation_card_aliases"
_MARKET_CARD_LINKS = "market_observation_card_links"


class WorkspaceArchiveError(ValueError):
    pass


def _read_database(path: Path, *, timeout: float = 5) -> sqlite3.Connection:
    return sqlite3.connect(
        path.resolve(strict=True).as_uri() + "?mode=ro", uri=True, timeout=timeout
    )


def _matches_material_body(flag: object, present: bool, body: object) -> bool:
    if flag is None:
        return not present
    # Validate the original storage contract, including historical invisible text.
    return (
        flag is True
        and isinstance(body, str)
        and len(body) <= MAX_MATERIAL_CODE_POINTS
        and bool(body.strip())
        and "\r" not in body
    )


def _verify_application_assessment(
    database: sqlite3.Connection, application_id: str, card_key: str,
    receipt: dict, request: str,
) -> None:
    stored_reference = receipt.get("assessment")
    try:
        requested = json.loads(request)
    except (TypeError, ValueError):
        requested = None
    requested_reference = requested.get("assessment") if isinstance(requested, dict) else None
    if stored_reference is None and requested_reference is None:
        return
    try:
        reference = ApplicationAssessmentReference.model_validate(stored_reference)
        creation = ApplicationCreation.model_validate(requested)
        if (
            (receipt.get("application_id"), receipt.get("card_key"))
            == (application_id, card_key)
            == (str(creation.application_id), str(creation.card_key))
            and creation.assessment == reference
            and MatchStore.read_revision(
                database, creation.card_key, reference.match_id, reference.revision
            ) is not None
        ):
            return
    except (sqlite3.Error, TypeError, ValueError):
        raise WorkspaceArchiveError(INVALID_APPLICATION_ASSESSMENTS) from None
    raise WorkspaceArchiveError(INVALID_APPLICATION_ASSESSMENTS)


def _verify_application_receipts(
    database: sqlite3.Connection, *, has_materials: bool
) -> None:
    if has_materials:
        # Bound the text transferred from SQLite even if the database is corrupted.
        rows = database.execute(
            """
            SELECT application.application_id, application.card_key,
                   application.payload_json, application.request_json,
                   materials.cv_text IS NOT NULL,
                   CASE WHEN length(CAST(materials.cv_text AS BLOB)) <= :max_bytes
                        THEN materials.cv_text END,
                   materials.cover_letter_text IS NOT NULL,
                   CASE WHEN length(CAST(materials.cover_letter_text AS BLOB)) <= :max_bytes
                        THEN materials.cover_letter_text END
            FROM home_applications AS application
            LEFT JOIN home_application_materials AS materials USING (application_id)
            """,
            {"max_bytes": MAX_MATERIAL_BYTES},
        )
    else:
        rows = database.execute(
            "SELECT application_id, card_key, payload_json, request_json, "
            "0, NULL, 0, NULL FROM home_applications"
        )

    for (
        application_id,
        card_key,
        payload,
        request,
        cv_present,
        cv_text,
        cover_present,
        cover_text,
    ) in rows:
        try:
            receipt = json.loads(payload)
        except (TypeError, ValueError):
            raise WorkspaceArchiveError(INVALID_APPLICATION_MATERIALS) from None
        if not isinstance(receipt, dict):
            raise WorkspaceArchiveError(INVALID_APPLICATION_MATERIALS)
        _verify_application_assessment(database, application_id, card_key, receipt, request)

        has_cv_text = receipt.get("has_cv_text")
        has_cover_letter_text = receipt.get("has_cover_letter_text")
        # Pre-flag receipts had no material sidecar.
        if (
            has_cv_text is None
            and has_cover_letter_text is None
            and not cv_present
            and not cover_present
        ):
            continue
        if (
            (receipt.get("application_id"), receipt.get("card_key"))
            != (application_id, card_key)
            or not _matches_material_body(has_cv_text, cv_present, cv_text)
            or not _matches_material_body(
                has_cover_letter_text, cover_present, cover_text
            )
        ):
            raise WorkspaceArchiveError(INVALID_APPLICATION_MATERIALS)
        try:
            creation = ApplicationCreation.model_validate_json(request)
        except ValueError:
            raise WorkspaceArchiveError(INVALID_APPLICATION_MATERIALS) from None
        if (
            (str(creation.application_id), str(creation.card_key))
            != (application_id, card_key)
            or creation.cv_version != receipt.get("cv_version")
            or creation.cover_letter_version != receipt.get("cover_letter_version")
            or (cv_present and creation.cv_version is None)
            or (cover_present and creation.cover_letter_version is None)
        ):
            raise WorkspaceArchiveError(INVALID_APPLICATION_MATERIALS)


def _verify_market_card_links(database: sqlite3.Connection) -> None:
    try:
        foreign_keys = database.execute(
            'SELECT "table", "from", "to", on_delete FROM pragma_foreign_key_list(?)',
            (_MARKET_CARD_LINKS,),
        ).fetchall()
        card_reference = ("posting_cards", "card_key", "card_key", "CASCADE")
        broken_links = database.execute(
            "PRAGMA foreign_key_check(market_observation_card_links)"
        ).fetchone()
        if card_reference not in foreign_keys or broken_links is not None:
            raise WorkspaceArchiveError(INVALID_MARKET_CARD_LINKS)

        links = database.execute(
            """
            SELECT link.file_sha256, link.posting_id, link.card_key,
                   card.original_payload_json, receipt.request_hash
            FROM market_observation_card_links AS link
            JOIN posting_cards AS card ON card.card_key = link.card_key
            LEFT JOIN posting_card_creation_receipts AS receipt ON receipt.card_key = link.card_key
            """
        )
        for digest, posting_id, card_key, original_payload, request_hash in links:
            card = PostingCard.model_validate_json(original_payload)
            reference = MarketObservedPostingReference(
                file_sha256=digest, posting_id=posting_id
            )
            expected_hash = confirmation_request_hash(card, reference)
            if str(card.card_key) != card_key or request_hash != expected_hash:
                raise WorkspaceArchiveError(INVALID_MARKET_CARD_LINKS)
    except WorkspaceArchiveError:
        raise
    except (sqlite3.Error, TypeError, ValueError):
        raise WorkspaceArchiveError(INVALID_MARKET_CARD_LINKS) from None


def _verify_market_relink_schema(
    database: sqlite3.Connection, tables: set[str]
) -> None:
    columns = {
        _MARKET_RELINK_EVIDENCE: [
            ("file_sha256", "TEXT", 1, 1, 0),
            ("payload_json", "TEXT", 1, 0, 0),
            ("raw_json", "BLOB", 0, 0, 0),
        ],
        _MARKET_CARD_ALIASES: [
            ("file_sha256", "TEXT", 1, 1, 0),
            ("posting_id", "TEXT", 1, 2, 0),
            ("original_file_sha256", "TEXT", 1, 0, 0),
        ],
    }
    for table, expected in columns.items():
        if table not in tables:
            continue
        actual = database.execute(
            'SELECT name, type, "notnull", pk, hidden FROM pragma_table_xinfo(?) ORDER BY cid',
            (table,),
        ).fetchall()
        if actual != expected:
            raise WorkspaceArchiveError(INVALID_MARKET_CARD_LINKS)

    if (
        _MARKET_RELINK_EVIDENCE in tables
        and database.execute(
            "PRAGMA foreign_key_list(market_observation_relink_evidence)"
        ).fetchone()
        is not None
    ):
        raise WorkspaceArchiveError(INVALID_MARKET_CARD_LINKS)

    if _MARKET_CARD_ALIASES not in tables:
        return
    if not {_MARKET_RELINK_EVIDENCE, _MARKET_CARD_LINKS} <= tables:
        raise WorkspaceArchiveError(INVALID_MARKET_CARD_LINKS)

    keys = database.execute(
        'SELECT id, seq, "table", "from", "to", on_update, on_delete, "match" '
        "FROM pragma_foreign_key_list(?) ORDER BY id, seq",
        (_MARKET_CARD_ALIASES,),
    ).fetchall()
    if (
        keys
        != [
            (
                0,
                0,
                _MARKET_CARD_LINKS,
                "original_file_sha256",
                "file_sha256",
                "NO ACTION",
                "CASCADE",
                "NONE",
            ),
            (
                0,
                1,
                _MARKET_CARD_LINKS,
                "posting_id",
                "posting_id",
                "NO ACTION",
                "CASCADE",
                "NONE",
            ),
        ]
        or database.execute(
            "PRAGMA foreign_key_check(market_observation_card_aliases)"
        ).fetchone()
        is not None
    ):
        raise WorkspaceArchiveError(INVALID_MARKET_CARD_LINKS)


def _verify_market_relink_evidence(
    database: sqlite3.Connection, tables: set[str]
) -> None:
    active = None
    active_digest = None
    if "market_observation" in tables:
        row = database.execute(
            "SELECT file_sha256, payload_json FROM market_observation WHERE singleton = 1"
        ).fetchone()
        if row is not None:
            imported = ImportedMarketObservation.model_validate_json(row[1])
            active_digest = row[0]
            if active_digest != imported.file_sha256:
                raise WorkspaceArchiveError(INVALID_MARKET_CARD_LINKS)
            active = accepted_observation(imported)

    rows = database.execute(
        "SELECT file_sha256, payload_json, raw_json FROM market_observation_relink_evidence"
    )
    for digest, payload, raw in rows:
        snapshot = decode_relink_evidence(digest, payload, raw)
        if digest == active_digest and snapshot != active:
            raise WorkspaceArchiveError(INVALID_MARKET_CARD_LINKS)
        if _MARKET_CARD_LINKS not in tables:
            continue
        direct_cards = database.execute(
            """
            SELECT link.posting_id, card.original_payload_json
            FROM market_observation_card_links AS link
            JOIN posting_cards AS card ON card.card_key = link.card_key
            WHERE link.file_sha256 = ?
            """,
            (digest,),
        )
        for posting_id, original in direct_cards:
            if not matches_original_card(
                snapshot, posting_id, PostingCard.model_validate_json(original), digest
            ):
                raise WorkspaceArchiveError(INVALID_MARKET_CARD_LINKS)


def _verify_market_card_aliases(database: sqlite3.Connection) -> None:
    # Many rows from one reimport can share a pair of verified snapshots.
    @lru_cache(maxsize=16)
    def equivalent(target: str, origin: str) -> bool:
        rows = database.execute(
            "SELECT file_sha256, payload_json, raw_json FROM market_observation_relink_evidence "
            "WHERE file_sha256 IN (?, ?)",
            (target, origin),
        )
        snapshots = [decode_relink_evidence(*row) for row in rows]
        return len(snapshots) == 2 and same_accepted_observation(snapshots[0], snapshots[1])

    aliases = database.execute(
        """
        SELECT alias.file_sha256, alias.posting_id, alias.original_file_sha256,
               card.card_key, direct.file_sha256
        FROM market_observation_card_aliases AS alias
        JOIN market_observation_card_links AS source
          ON source.file_sha256 = alias.original_file_sha256 AND source.posting_id = alias.posting_id
        LEFT JOIN posting_cards AS card ON card.card_key = source.card_key
        LEFT JOIN market_observation_card_links AS direct
          ON direct.file_sha256 = alias.file_sha256 AND direct.posting_id = alias.posting_id
        ORDER BY alias.file_sha256, alias.original_file_sha256
        """
    )
    for digest, posting_id, origin_digest, card_key, direct_digest in aliases:
        reference = MarketObservedPostingReference(
            file_sha256=digest, posting_id=posting_id
        )
        if (
            card_key is None
            or direct_digest is not None
            or not equivalent(reference.file_sha256, origin_digest)
        ):
            raise WorkspaceArchiveError(INVALID_MARKET_CARD_LINKS)


def _verify_market_card_relinks(database: sqlite3.Connection, tables: set[str]) -> None:
    try:
        _verify_market_relink_schema(database, tables)
        if _MARKET_RELINK_EVIDENCE in tables:
            _verify_market_relink_evidence(database, tables)
        if _MARKET_CARD_ALIASES in tables:
            _verify_market_card_aliases(database)
    except WorkspaceArchiveError:
        raise
    except (sqlite3.Error, TypeError, ValueError):
        raise WorkspaceArchiveError(INVALID_MARKET_CARD_LINKS) from None


def _verify_market_observation_dates(database: sqlite3.Connection, tables: set[str]) -> None:
    # A digest identifies the observation content. Its receipt may have been
    # imported again, so only the recorded observation date is immutable.
    dates: dict[str, date] = {}

    def remember(digest: str, observed_on: date) -> None:
        if dates.setdefault(digest, observed_on) != observed_on:
            raise WorkspaceArchiveError(INVALID_OBSERVATION_DATES)

    def snapshot(reference: MarketSnapshotRef | ImportedMarketObservation) -> None:
        remember(reference.file_sha256, reference.observed_on)

    def change_references(change: MarketObservationChange) -> None:
        if change.prior_observation is not None:
            snapshot(change.prior_observation)
        for evidence in change.previous_evidence.values():
            snapshot(evidence.observation)

    active = MarketObservationStore.get(database)
    if active is not None:
        snapshot(active)
    tracking = MarketObservationStore.get_tracking(database)
    if tracking is not None:
        snapshot(tracking.latest)
        if tracking.comparison is not None:
            snapshot(tracking.comparison.previous)
            snapshot(tracking.comparison.current)
            for change in tracking.comparison.changes:
                change_references(change)

    if _MARKET_RELINK_EVIDENCE in tables:
        for digest, payload, raw in database.execute(
            "SELECT file_sha256, payload_json, raw_json FROM market_observation_relink_evidence"
        ):
            remember(digest, decode_relink_evidence(digest, payload, raw).observed_on)
    if "market_observation_tracking_review" in tables:
        for reference, change_payload in database.execute(
            "SELECT snapshot_json, change_json FROM market_observation_tracking_review"
        ):
            snapshot(MarketSnapshotRef.model_validate_json(reference))
            change_references(MarketObservationChange.model_validate_json(change_payload))
    if "market_observation_tracked_postings" in tables:
        for (payload,) in database.execute(
            "SELECT evidence_json FROM market_observation_tracked_postings"
        ):
            posting = MarketTrackedPosting.model_validate_json(payload)
            snapshot(posting.snapshot)
            for evidence in posting.earlier_evidence.values():
                snapshot(evidence.observation)
    if "market_saved_decisions" in tables:
        for (payload,) in database.execute("SELECT payload_json FROM market_saved_decisions"):
            source = MarketDecision.model_validate_json(payload).source
            if source.file_sha256 is not None and source.observed_on is not None:
                remember(source.file_sha256, source.observed_on)
    if "home_weekly_reviews" in tables:
        for (payload,) in database.execute("SELECT payload_json FROM home_weekly_reviews"):
            snapshot(WeeklyReview.model_validate_json(payload).tracking_snapshot)


def verify_workspace(path: Path) -> None:
    with closing(_read_database(path)) as database:
        database.execute("PRAGMA trusted_schema = OFF")
        if database.execute("PRAGMA integrity_check(1)").fetchall() != [("ok",)]:
            raise WorkspaceArchiveError(
                "The database failed its SQLite integrity check."
            )
        table_types = database.execute("PRAGMA main.table_list").fetchall()
        if (
            any(row[2] != "table" for row in table_types)
            or database.execute(
                "SELECT 1 FROM sqlite_schema WHERE type = 'trigger' LIMIT 1"
            ).fetchone()
        ):
            raise WorkspaceArchiveError(
                "The database contains unsupported schema objects."
            )

        required = {
            "app_settings": {"settings_key", "payload_json"},
            "posting_cards": {
                "card_key",
                "import_key",
                "schema_version",
                "created_at",
                "company_name",
                "position_title",
                "original_payload_json",
                "payload_json",
            },
            "posting_imports": {
                "import_key",
                "schema_version",
                "submitted_at",
                "source_kind",
                "payload_json",
            },
        }
        table_names = {row[1] for row in table_types}
        materials = "home_application_materials"
        has_materials = materials in table_names
        has_applications = "home_applications" in table_names
        if _MARKET_CARD_LINKS in table_names:
            required[_MARKET_CARD_LINKS] = {"file_sha256", "posting_id", "card_key"}
        if has_materials:
            required[materials] = {"application_id", "cv_text", "cover_letter_text"}
        if has_applications or has_materials:
            required["home_applications"] = {
                "application_id",
                "card_key",
                "request_json",
                "payload_json",
            }
        for name, expected in required.items():
            rows = database.execute("SELECT name FROM pragma_table_info(?)", (name,))
            if not expected.issubset({row[0] for row in rows}):
                raise WorkspaceArchiveError(
                    "The database is not a compatible Tracer workspace."
                )
        if has_materials:
            foreign_keys = database.execute(
                'SELECT "table", "from", "to" FROM pragma_foreign_key_list(?)',
                (materials,),
            ).fetchall()
            application_reference = (
                "home_applications",
                "application_id",
                "application_id",
            )
            if (
                application_reference not in foreign_keys
                or database.execute(
                    "PRAGMA foreign_key_check(home_application_materials)"
                ).fetchone()
                is not None
            ):
                raise WorkspaceArchiveError(INVALID_APPLICATION_MATERIALS)
        if has_applications:
            _verify_application_receipts(database, has_materials=has_materials)
        if _MARKET_CARD_LINKS in table_names:
            _verify_market_card_links(database)
        if {_MARKET_RELINK_EVIDENCE, _MARKET_CARD_ALIASES} & table_names:
            _verify_market_card_relinks(database, table_names)
        try:
            verify_tracking_review_archive(database, table_names)
            verify_market_handling_archive(database, table_names)
        except sqlite3.DataError:
            raise WorkspaceArchiveError(INVALID_MARKET_TRACKING_REVIEW) from None
        try:
            verify_market_decision_archive(database, table_names)
        except sqlite3.DataError:
            raise WorkspaceArchiveError(INVALID_MARKET_DECISIONS) from None
        try:
            verify_weekly_review_archive(database, table_names)
        except sqlite3.DataError:
            raise WorkspaceArchiveError(INVALID_WEEKLY_REVIEWS) from None
        try:
            _verify_market_observation_dates(database, table_names)
        except WorkspaceArchiveError:
            raise
        except (sqlite3.Error, TypeError, ValueError):
            raise WorkspaceArchiveError("The database contains unreadable Market observation history.") from None

        settings = database.execute(
            "SELECT payload_json FROM app_settings WHERE settings_key='app'"
        )
        for (payload,) in settings:
            try:
                AppSettings.model_validate_json(payload)
            except ValueError:
                raise WorkspaceArchiveError(
                    "The database contains incompatible settings."
                ) from None


def _manifest(path: Path) -> dict[str, str | int]:
    with path.open("rb") as data:
        digest = hashlib.file_digest(data, "sha256").hexdigest()
    return {
        "format": ARCHIVE_FORMAT,
        "version": ARCHIVE_VERSION,
        "database_sha256": digest,
    }


def _check_backup_interrupt(_status: int, _remaining: int, _total: int) -> None:
    """Let Python deliver pending signals between SQLite backup attempts."""


def export_workspace(source: Path, output: Path) -> None:
    with TemporaryDirectory(prefix=".tracer-export-", dir=output.parent) as scratch:
        directory = Path(scratch)
        snapshot = directory / DATABASE_FILENAME
        with (
            closing(_read_database(source, timeout=0)) as original,
            closing(sqlite3.connect(snapshot)) as copy,
        ):
            # Let backup retry busy steps so the progress callback can run between them.
            original.backup(copy, pages=256, progress=_check_backup_interrupt)
        verify_workspace(snapshot)
        with closing(sqlite3.connect(snapshot)) as copy:
            copy.execute("PRAGMA trusted_schema = OFF")
            copy.execute("PRAGMA journal_mode = DELETE")
            copy.execute("VACUUM")
        if snapshot.stat().st_size > MAX_DATABASE_BYTES:
            raise WorkspaceArchiveError(
                "The workspace is larger than the supported archive size."
            )

        archive_path = directory / "archive"
        with ZipFile(archive_path, "w", compression=ZIP_DEFLATED) as archive:
            archive.writestr(MANIFEST_FILENAME, json.dumps(_manifest(snapshot)))
            archive.write(snapshot, DATABASE_FILENAME)
        archive_path.chmod(0o600)
        os.link(archive_path, output)


def _read_archive(source: Path, snapshot: Path) -> None:
    try:
        with ZipFile(source) as archive:
            if sorted(archive.namelist()) != sorted(
                (MANIFEST_FILENAME, DATABASE_FILENAME)
            ):
                raise WorkspaceArchiveError(
                    "The archive does not contain the expected workspace files."
                )
            if archive.getinfo(MANIFEST_FILENAME).file_size > MAX_MANIFEST_BYTES or (
                archive.getinfo(DATABASE_FILENAME).file_size > MAX_DATABASE_BYTES
            ):
                raise WorkspaceArchiveError(
                    "The archive exceeds the supported workspace size."
                )
            try:
                manifest = json.loads(archive.read(MANIFEST_FILENAME))
            except (UnicodeDecodeError, json.JSONDecodeError):
                raise WorkspaceArchiveError(
                    "The archive contains an unreadable workspace manifest."
                ) from None
            with (
                archive.open(DATABASE_FILENAME) as data,
                snapshot.open("wb") as restored,
            ):
                shutil.copyfileobj(data, restored)
    except (BadZipFile, zlib.error):
        raise WorkspaceArchiveError(
            "The archive is not a supported Tracer workspace archive."
        ) from None
    if (
        not isinstance(manifest, dict)
        or type(manifest.get("version")) is not int
        or manifest != _manifest(snapshot)
    ):
        raise WorkspaceArchiveError(
            "The archive format or database checksum does not match."
        )
    try:
        verify_workspace(snapshot)
    except sqlite3.DatabaseError as error:
        if getattr(error, "sqlite_errorcode", None) in {
            sqlite3.SQLITE_NOTADB,
            sqlite3.SQLITE_CORRUPT,
        }:
            raise WorkspaceArchiveError(
                "The archived database is not a readable Tracer workspace."
            ) from None
        raise


def verify_workspace_archive(source: Path) -> None:
    with TemporaryDirectory(prefix=".tracer-verify-") as scratch:
        _read_archive(source, Path(scratch) / DATABASE_FILENAME)


def restore_workspace(source: Path, destination: Path) -> None:
    with TemporaryDirectory(
        prefix=".tracer-restore-", dir=destination.parent
    ) as scratch:
        snapshot = Path(scratch) / DATABASE_FILENAME
        _read_archive(source, snapshot)
        snapshot.chmod(0o600)
        destination.mkdir(mode=0o700)
        try:
            os.link(snapshot, destination / DATABASE_FILENAME)
        except OSError:
            with suppress(OSError):
                destination.rmdir()
            raise
