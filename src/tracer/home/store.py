import json
import sqlite3
from collections import Counter
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID, uuid4, uuid5
from zoneinfo import ZoneInfo

from pydantic import ValidationError

from tracer.matching.models import MatchRecord
from tracer.matching.store import MatchStore
from tracer.postings.models.posting_card import PostingCard
from tracer.postings.stores.workspace_transaction import posting_transaction
from tracer.settings.workspace_file import ProfileWorkspaceFile

from .models import (
    ActivityEvent,
    ActivityKind,
    AdjustEventRequest,
    ApplicationCreation,
    ApplicationEvent,
    ApplicationInterview,
    ApplicationInterviewPreparation,
    ApplicationInterviewReflection,
    ApplicationInterviews,
    ApplicationMaterials,
    ApplicationRecord,
    ApplicationStatus,
    ApplicationStatusChangeReceipt,
    ChangeApplicationRequest,
    CreateApplicationRequest,
    CreateEventRequest,
    CreateTaskRequest,
    EventCreationReceipt,
    InterviewApplicationLink,
    InterviewNote,
    InterviewPreparation,
    SaveInterviewNoteRequest,
    SaveInterviewPreparationRequest,
    ScheduleEvent,
    Task,
    WorkspaceApplicationStatusRequest,
    has_visible_application_material_text,
    visible_home_text,
)


_APPLICATION_TIME_ZONE = ZoneInfo("Europe/Berlin")


def _saved_card_title(posting_alias: str | None, position_title: str | None) -> str | None:
    return visible_home_text(posting_alias) or visible_home_text(position_title)


class HomeError(ValueError):
    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


class HomeStore:
    """Shared facts; only explicit writes create the additional Home tables."""

    def __init__(self, database_path: Path):
        self.database_path = database_path

    @staticmethod
    def create_tables(connection: sqlite3.Connection) -> None:
        # Individual statements keep DDL inside the same explicit transaction.
        for table, key in (("home_tasks", "task_id"), ("home_events", "event_id")):
            connection.execute(
                f"CREATE TABLE IF NOT EXISTS {table} "
                f"({key} TEXT PRIMARY KEY NOT NULL, request_json TEXT NOT NULL, payload_json TEXT NOT NULL)"
            )
        connection.execute("""
            CREATE TABLE IF NOT EXISTS home_applications (
                application_id TEXT PRIMARY KEY NOT NULL,
                card_key TEXT UNIQUE NOT NULL,
                request_json TEXT NOT NULL, payload_json TEXT NOT NULL
            )
        """)
        connection.execute("""
            CREATE TABLE IF NOT EXISTS home_application_events (
                event_id TEXT PRIMARY KEY NOT NULL,
                application_id TEXT NOT NULL, payload_json TEXT NOT NULL
            )
        """)
        connection.execute("""
            CREATE TABLE IF NOT EXISTS home_activity_events (
                event_id TEXT PRIMARY KEY NOT NULL,
                subject_key TEXT UNIQUE NOT NULL,
                occurred_at TEXT NOT NULL, payload_json TEXT NOT NULL
            )
        """)

    @staticmethod
    def _exists(connection, table):
        return connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)
        ).fetchone() is not None

    @classmethod
    def _all(cls, connection, table, model):
        if not cls._exists(connection, table):
            return ()
        return tuple(model.model_validate_json(row[0]) for row in connection.execute(
            f"SELECT payload_json FROM {table}"
        ))

    @staticmethod
    def _get(connection, table, key, identity, model):
        row = connection.execute(
            f"SELECT payload_json FROM {table} WHERE {key}=?", (str(identity),)
        ).fetchone()
        if row is None:
            raise HomeError("home.not_found")
        return model.model_validate_json(row[0])

    @classmethod
    def _card_exists(cls, connection, card_key):
        return cls._exists(connection, "posting_cards") and connection.execute(
            "SELECT 1 FROM posting_cards WHERE card_key=?", (str(card_key),)
        ).fetchone() is not None

    @classmethod
    def _require_card(cls, connection, card_key):
        if card_key is not None and not cls._card_exists(connection, card_key):
            raise HomeError("home.card_not_found")

    @classmethod
    def _application_card_key(cls, connection, application_id: UUID) -> str:
        if cls._exists(connection, "home_applications"):
            row = connection.execute(
                "SELECT card_key FROM home_applications WHERE application_id=?",
                (str(application_id),),
            ).fetchone()
            if row is not None:
                return row[0]
        raise HomeError("home.not_found")

    @staticmethod
    def _link_interview(connection, event_id: UUID, application_id: UUID) -> None:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS home_application_interviews (
                event_id TEXT PRIMARY KEY NOT NULL REFERENCES home_events(event_id),
                application_id TEXT NOT NULL REFERENCES home_applications(application_id),
                preparation_text TEXT,
                preparation_revision INTEGER NOT NULL DEFAULT 0,
                CHECK (
                    (preparation_text IS NULL AND preparation_revision=0)
                    OR (preparation_text IS NOT NULL AND preparation_revision>0)
                )
            )
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS home_application_interviews_by_application
            ON home_application_interviews(application_id)
        """)
        connection.execute(
            "INSERT INTO home_application_interviews (event_id, application_id) VALUES (?,?)",
            (str(event_id), str(application_id)),
        )

    @staticmethod
    def _activity(connection, kind, subject_key, now, card_key=None):
        event = ActivityEvent(
            event_id=uuid4(), kind=kind, subject_key=subject_key,
            occurred_at=now, card_key=card_key,
        )
        return connection.execute(
            "INSERT OR IGNORE INTO home_activity_events "
            "(event_id, subject_key, occurred_at, payload_json) VALUES(?,?,?,?)",
            (str(event.event_id), subject_key, now.isoformat(), event.model_dump_json()),
        ).rowcount > 0

    @staticmethod
    def _replay(connection, table, key, identity, request, model):
        row = connection.execute(
            f"SELECT request_json, payload_json FROM {table} WHERE {key}=?", (str(identity),)
        ).fetchone()
        if row is None:
            return None
        if row[0] != request.model_dump_json():
            raise HomeError("home.id_conflict")
        # Compare against the immutable creation request, not mutable current state.
        return model.model_validate_json(row[1])

    def create_task(self, request: CreateTaskRequest) -> Task:
        with closing(sqlite3.connect(self.database_path)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            self.create_tables(connection)
            saved = self._replay(connection, "home_tasks", "task_id", request.task_id, request, Task)
            if saved is not None:
                return saved
            return self.insert_task_in_transaction(connection, request, datetime.now(timezone.utc))

    @staticmethod
    def insert_task_in_transaction(
        connection: sqlite3.Connection, request: CreateTaskRequest, created_at: datetime,
    ) -> Task:
        task = Task(**request.model_dump(), created_at=created_at)
        connection.execute("INSERT INTO home_tasks VALUES(?,?,?)", (
            str(task.task_id), request.model_dump_json(), task.model_dump_json(),
        ))
        # Creating a task is not a completed workspace action.
        return task

    @classmethod
    def read_task_in_transaction(cls, connection: sqlite3.Connection, task_id: UUID) -> Task | None:
        if not cls._exists(connection, "home_tasks"):
            return None
        row = connection.execute(
            "SELECT payload_json FROM home_tasks WHERE task_id=?", (str(task_id),),
        ).fetchone()
        if row is None:
            return None
        task = Task.model_validate_json(row[0])
        if task.task_id != task_id:
            raise sqlite3.DataError("Stored Home task does not match its key")
        return task

    def set_task_completed(self, task_id: UUID, completed: bool) -> Task:
        with closing(sqlite3.connect(self.database_path)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            self.create_tables(connection)
            current = self._get(connection, "home_tasks", "task_id", task_id, Task)
            if (current.completed_at is not None) == completed:
                return current
            now = datetime.now(timezone.utc)
            task = current.model_copy(update={"completed_at": now if completed else None})
            connection.execute("UPDATE home_tasks SET payload_json=? WHERE task_id=?", (
                task.model_dump_json(), str(task_id),
            ))
            if completed:
                self._activity(connection, "task_completed", str(task_id), now)
            return task

    def create_event(
        self, request: CreateEventRequest, *, workspace_file: ProfileWorkspaceFile | None = None,
    ) -> ScheduleEvent:
        with posting_transaction(self.database_path, workspace_file, write=True) as connection:
            self.create_tables(connection)
            saved = self._replay(connection, "home_events", "event_id", request.event_id, request, ScheduleEvent)
            if saved is not None:
                return saved
            if request.application_id is not None:
                card_key = self._application_card_key(connection, request.application_id)
                if card_key != str(request.card_key):
                    raise HomeError("home.invalid_request")
            self._require_card(connection, request.card_key)
            now = datetime.now(timezone.utc)
            event = ScheduleEvent(**request.model_dump(), created_at=now)
            connection.execute("INSERT INTO home_events VALUES(?,?,?)", (
                str(event.event_id), request.model_dump_json(), event.model_dump_json(),
            ))
            if event.application_id is not None:
                self._link_interview(connection, event.event_id, event.application_id)
            recorded = self._activity(
                connection, "event_recorded", f"event_recorded:{event.event_id}", now, event.card_key,
            )
            if workspace_file is not None and not recorded:
                raise sqlite3.IntegrityError("Event activity was not recorded")
            return event

    @classmethod
    def _schedule_event(
        cls, connection: sqlite3.Connection, event_id: UUID
    ) -> ScheduleEvent:
        if not cls._exists(connection, "home_events"):
            raise HomeError("home.not_found")
        event = cls._get(connection, "home_events", "event_id", event_id, ScheduleEvent)
        if event.event_id != event_id:
            raise sqlite3.DatabaseError("Invalid saved event identity")
        return event

    @classmethod
    def _saved_adjustment(
        cls,
        connection: sqlite3.Connection,
        event_id: UUID,
        adjustment_id: UUID,
    ) -> tuple[str, ScheduleEvent] | None:
        if not cls._exists(connection, "home_event_adjustments"):
            return None
        row = connection.execute(
            "SELECT request_json, payload_json FROM home_event_adjustments WHERE event_id=? AND adjustment_id=?",
            (str(event_id), str(adjustment_id)),
        ).fetchone()
        if row is None:
            return None
        saved = ScheduleEvent.model_validate_json(row[1])
        if saved.event_id != event_id:
            raise sqlite3.DatabaseError("Invalid saved adjustment linkage")
        return row[0], saved

    @staticmethod
    def _record_adjustment(
        connection: sqlite3.Connection,
        adjustment_id: UUID,
        request_json: str,
        event: ScheduleEvent,
        *,
        require_saved: bool,
    ) -> None:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS home_event_adjustments (
                event_id TEXT NOT NULL REFERENCES home_events(event_id),
                adjustment_id TEXT NOT NULL,
                request_json TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                PRIMARY KEY (event_id, adjustment_id)
            )
        """)
        recorded = connection.execute(
            "INSERT INTO home_event_adjustments VALUES (?,?,?,?)",
            (
                str(event.event_id),
                str(adjustment_id),
                request_json,
                event.model_dump_json(),
            ),
        )
        if require_saved and recorded.rowcount != 1:
            raise sqlite3.IntegrityError("Event adjustment receipt was not recorded")

    def read_event(
        self, event_id: UUID, *, workspace_file: ProfileWorkspaceFile | None = None,
    ) -> ScheduleEvent:
        with posting_transaction(self.database_path, workspace_file) as connection:
            return self._schedule_event(connection, event_id)

    def read_event_creation(
        self, event_id: UUID, *, workspace_file: ProfileWorkspaceFile,
    ) -> EventCreationReceipt:
        with posting_transaction(self.database_path, workspace_file) as connection:
            if not self._exists(connection, "home_events"):
                raise HomeError("home.not_found")
            row = connection.execute(
                "SELECT request_json, payload_json FROM home_events WHERE event_id=?", (str(event_id),),
            ).fetchone()
            if row is None:
                raise HomeError("home.not_found")
            creation = CreateEventRequest.model_validate_json(row[0])
            event = ScheduleEvent.model_validate_json(row[1])
            if creation.event_id != event_id or event.event_id != event_id or creation.application_id != event.application_id:
                raise sqlite3.DatabaseError("Invalid saved event identity")
            return EventCreationReceipt(creation=creation, event=event)

    def read_event_adjustment(
        self, event_id: UUID, adjustment_id: UUID, *, workspace_file: ProfileWorkspaceFile | None = None,
    ) -> ScheduleEvent:
        with posting_transaction(self.database_path, workspace_file) as connection:
            self._schedule_event(connection, event_id)
            saved = self._saved_adjustment(connection, event_id, adjustment_id)
            if saved is None:
                raise HomeError("home.adjustment_not_found")
            return saved[1]

    def adjust_event(
        self, event_id: UUID, request: AdjustEventRequest, *, workspace_file: ProfileWorkspaceFile | None = None,
    ) -> ScheduleEvent:
        with posting_transaction(
            self.database_path, workspace_file, write=True, foreign_keys=workspace_file is not None,
        ) as connection:
            self.create_tables(connection)
            current = self._schedule_event(connection, event_id)
            adjustment_id = request.adjustment_id
            if adjustment_id is not None:
                request_json = request.model_dump_json(exclude_unset=True)
                saved = self._saved_adjustment(connection, event_id, adjustment_id)
                if saved is not None:
                    if request_json != saved[0]:
                        raise HomeError("home.id_conflict")
                    return saved[1]
            if request.expected_revision is None:
                raise HomeError("home.event_revision_required")
            if request.expected_revision != current.revision:
                raise HomeError("home.event_revision_conflict")
            changes = request.model_dump(
                exclude_unset=True,
                exclude={"expected_revision", "adjustment_id"},
            )
            try:
                event = ScheduleEvent.model_validate(
                    {**current.model_dump(), **changes}
                )
            except ValidationError:
                raise HomeError("home.invalid_request") from None
            # A deleted historical reference may remain; new references must exist.
            if event.card_key != current.card_key:
                if current.application_id is not None:
                    raise HomeError("home.invalid_request")
                self._require_card(connection, event.card_key)
            if event != current:
                event = event.model_copy(update={"revision": current.revision + 1})
                updated = connection.execute(
                    "UPDATE home_events SET payload_json=? WHERE event_id=?",
                    (event.model_dump_json(), str(event_id)),
                )
                if workspace_file is not None and updated.rowcount != 1:
                    raise sqlite3.IntegrityError("Event adjustment was not written")
                subject = (
                    f"event_adjusted:{event.event_id}:{event.revision}"
                    if event.application_id is not None
                    else f"event_adjusted:{uuid4()}"
                )
                inserted = self._activity(
                    connection, "event_adjusted", subject, datetime.now(timezone.utc), event.card_key
                )
                if not inserted:
                    raise sqlite3.IntegrityError("Event adjustment activity was not recorded")
            if adjustment_id is not None:
                self._record_adjustment(
                    connection, adjustment_id, request_json, event, require_saved=workspace_file is not None,
                )
            return event

    @staticmethod
    def _verified_linked_interview(
        application_id: UUID,
        card_key: str,
        event_id: str,
        payload: str,
        receipt: str,
    ) -> tuple[ScheduleEvent, CreateEventRequest]:
        event = ScheduleEvent.model_validate_json(payload)
        creation = CreateEventRequest.model_validate_json(receipt)
        if any(
            (str(record.event_id), record.application_id, str(record.card_key))
            != (event_id, application_id, card_key)
            for record in (event, creation)
        ):
            raise sqlite3.DatabaseError("Invalid saved interview linkage")
        return event, creation

    @classmethod
    def _confirms_interview_application(
        cls,
        connection: sqlite3.Connection,
        application_id: UUID,
        event_id: UUID,
    ) -> bool:
        if not all(cls._exists(connection, table) for table in (
            "home_application_interviews", "home_events", "home_applications",
        )):
            return False
        row = connection.execute(
            """
            SELECT a.card_key, a.payload_json, a.request_json, e.payload_json, e.request_json
            FROM home_application_interviews AS i
            JOIN home_applications AS a ON a.application_id=i.application_id
            JOIN home_events AS e ON e.event_id=i.event_id
            WHERE i.application_id=? AND i.event_id=?
            """,
            (str(application_id), str(event_id)),
        ).fetchone()
        if row is None:
            return False
        (
            card_key,
            application_payload,
            application_receipt,
            event_payload,
            event_receipt,
        ) = row
        try:
            cls._verified_linked_interview(
                application_id, card_key, str(event_id), event_payload, event_receipt
            )
        except (sqlite3.DatabaseError, ValidationError):
            return False
        return cls._matches_interview_application(
            application_id,
            card_key,
            application_payload,
            application_receipt,
        )

    @staticmethod
    def _matches_interview_application(
        application_id: UUID,
        card_key: str,
        application_payload: str,
        application_receipt: str,
    ) -> bool:
        try:
            current = ApplicationRecord.model_validate_json(application_payload)
            creation = ApplicationCreation.model_validate_json(application_receipt)
        except ValidationError:
            return False
        return all(
            application.application_id == application_id
            and str(application.card_key) == card_key
            for application in (current, creation)
        )

    @classmethod
    def _saved_interview_reflection(
        cls, connection: sqlite3.Connection, event_id: UUID
    ) -> InterviewNote | None:
        if not cls._exists(connection, "home_interview_reflections"):
            return None
        row = connection.execute(
            "SELECT text, revision FROM home_interview_reflections WHERE event_id=?",
            (str(event_id),),
        ).fetchone()
        if row is None:
            return None
        try:
            note = InterviewNote(text=row[0], revision=row[1])
        except ValidationError:
            return None
        return note if note.text.strip() else None

    @staticmethod
    def _has_saved_interview_preparation(
        connection: sqlite3.Connection,
        application_id: UUID,
        event_id: UUID,
    ) -> bool:
        (present,) = connection.execute(
            """
            SELECT EXISTS (
                SELECT 1 FROM home_application_interviews
                WHERE application_id=? AND event_id=?
                AND typeof(preparation_text)='text' AND preparation_text<>''
                AND typeof(preparation_revision)='integer' AND preparation_revision>0
            )
            """,
            (str(application_id), str(event_id)),
        ).fetchone()
        return bool(present)

    @classmethod
    def interview_application_link(
        cls, connection: sqlite3.Connection, application_id: UUID, event_id: UUID
    ) -> InterviewApplicationLink | None:
        if not cls._confirms_interview_application(
            connection, application_id, event_id
        ):
            return None
        application = cls._get(connection, "home_applications", "application_id", application_id, ApplicationRecord)
        return InterviewApplicationLink(
            application_id=application_id,
            applied_on=application.applied_on,
            has_saved_reflection=cls._saved_interview_reflection(connection, event_id)
            is not None,
            has_saved_preparation=cls._has_saved_interview_preparation(
                connection, application_id, event_id
            )
            or None,
        )

    @contextmanager
    def _interview_note_read(
        self, workspace_file: ProfileWorkspaceFile | None,
    ) -> Iterator[sqlite3.Connection]:
        if workspace_file is not None:
            with posting_transaction(self.database_path, workspace_file) as connection:
                yield connection
            return
        if not self.database_path.exists():
            raise HomeError("home.not_found")
        uri = self.database_path.resolve().as_uri() + "?mode=ro"
        with closing(sqlite3.connect(uri, uri=True)) as connection:
            connection.execute("BEGIN")
            yield connection

    def read_interview_preparation(
        self,
        application_id: UUID,
        event_id: UUID,
        *,
        workspace_file: ProfileWorkspaceFile | None = None,
    ) -> ApplicationInterviewPreparation:
        with self._interview_note_read(workspace_file) as connection:
            if self._confirms_interview_application(
                connection, application_id, event_id
            ):
                row = connection.execute(
                    "SELECT preparation_text, preparation_revision FROM home_application_interviews "
                    "WHERE application_id=? AND event_id=?",
                    (str(application_id), str(event_id)),
                ).fetchone()
                if row is not None:
                    try:
                        note = ApplicationInterviewPreparation(
                            application_id=application_id,
                            event_id=event_id,
                            text=row[0],
                            revision=row[1],
                        )
                    except ValidationError:
                        raise HomeError("home.not_found") from None
                    if note.text.strip():
                        return note
            raise HomeError("home.not_found")

    def read_interview_reflection(
        self, application_id: UUID, event_id: UUID, *,
        workspace_file: ProfileWorkspaceFile | None = None,
    ) -> ApplicationInterviewReflection:
        with self._interview_note_read(workspace_file) as connection:
            if self._confirms_interview_application(connection, application_id, event_id):
                note = self._saved_interview_reflection(connection, event_id)
                if note is not None:
                    return ApplicationInterviewReflection(
                        application_id=application_id, event_id=event_id,
                        text=note.text, revision=note.revision,
                    )
            raise HomeError("home.not_found")

    def application_interviews(
        self, application_id: UUID, *, workspace_file: ProfileWorkspaceFile | None = None,
    ) -> ApplicationInterviews:
        with posting_transaction(self.database_path, workspace_file) as connection:
            card_key = self._interview_application_card_key(
                connection, application_id, verify_application=workspace_file is not None,
            )
            interviews = []
            if self._exists(connection, "home_application_interviews"):
                reflections = self._interview_reflections(connection, application_id)
                rows = connection.execute(
                    """
                    SELECT i.event_id, e.payload_json, e.request_json,
                           i.preparation_text, i.preparation_revision
                    FROM home_application_interviews AS i
                    JOIN home_events AS e ON e.event_id=i.event_id
                    WHERE i.application_id=?
                    """,
                    (str(application_id),),
                )
                for event_id, payload, receipt, text, revision in rows:
                    event, creation = self._verified_linked_interview(
                        application_id, card_key, event_id, payload, receipt
                    )
                    preparation = (
                        InterviewPreparation(text=text, revision=revision)
                        if text is not None
                        else None
                    )
                    interviews.append(
                        ApplicationInterview(
                            event=event,
                            creation=creation,
                            preparation=preparation,
                            reflection=reflections.get(event_id),
                        )
                    )
                interviews.sort(
                    key=lambda interview: (
                        interview.event.starts_at,
                        interview.event.event_id,
                    )
                )
            return ApplicationInterviews(
                application_id=application_id, interviews=interviews
            )

    @classmethod
    def _interview_reflections(
        cls,
        connection: sqlite3.Connection,
        application_id: UUID,
    ) -> dict[str, InterviewNote]:
        if not cls._exists(connection, "home_interview_reflections"):
            return {}
        rows = connection.execute(
            """
            SELECT r.event_id, r.text, r.revision
            FROM home_interview_reflections AS r
            JOIN home_application_interviews AS i ON i.event_id=r.event_id
            WHERE i.application_id=?
            """,
            (str(application_id),),
        )
        return {
            event_id: InterviewNote(text=text, revision=revision)
            for event_id, text, revision in rows
        }

    def _interview_application_card_key(
        self, connection: sqlite3.Connection, application_id: UUID, *, verify_application: bool,
    ) -> str:
        if verify_application:
            return str(self._scoped_application(connection, application_id).card_key)
        return self._application_card_key(connection, application_id)

    def _linked_interview_preparation(
        self,
        connection: sqlite3.Connection,
        application_id: UUID,
        event_id: UUID,
        *,
        verify_application: bool,
    ) -> tuple[str | None, int]:
        card_key = self._interview_application_card_key(
            connection, application_id, verify_application=verify_application,
        )
        if not self._exists(connection, "home_application_interviews"):
            raise HomeError("home.not_found")
        row = connection.execute(
            """
            SELECT e.payload_json, e.request_json, i.preparation_text, i.preparation_revision
            FROM home_application_interviews AS i
            JOIN home_events AS e ON e.event_id=i.event_id
            WHERE i.application_id=? AND i.event_id=?
            """,
            (str(application_id), str(event_id)),
        ).fetchone()
        if row is None:
            raise HomeError("home.not_found")
        payload, receipt, text, revision = row
        self._verified_linked_interview(
            application_id, card_key, str(event_id), payload, receipt
        )
        return text, revision

    @staticmethod
    def _next_interview_note(
        text: str | None,
        revision: int,
        request: SaveInterviewNoteRequest,
        conflict_code: str,
    ) -> InterviewNote:
        # Accept the exact preceding revision when a committed response was lost.
        if text == request.text and request.expected_revision in (
            revision,
            revision - 1,
        ):
            return InterviewNote(text=request.text, revision=revision)
        if request.expected_revision != revision:
            raise HomeError(conflict_code)
        return InterviewNote(text=request.text, revision=revision + 1)

    def save_interview_preparation(
        self,
        application_id: UUID,
        event_id: UUID,
        request: SaveInterviewPreparationRequest,
        *,
        workspace_file: ProfileWorkspaceFile | None = None,
    ) -> InterviewPreparation:
        with posting_transaction(self.database_path, workspace_file, write=True) as connection:
            text, revision = self._linked_interview_preparation(
                connection, application_id, event_id,
                verify_application=workspace_file is not None,
            )
            saved = self._next_interview_note(
                text, revision, request, "home.preparation_conflict"
            )
            if saved.revision != revision:
                result = connection.execute(
                    "UPDATE home_application_interviews SET preparation_text=?, preparation_revision=? "
                    "WHERE application_id=? AND event_id=?",
                    (saved.text, saved.revision, str(application_id), str(event_id)),
                )
                if workspace_file is not None and result.rowcount != 1:
                    raise sqlite3.IntegrityError("Application interview preparation was not updated")
            return InterviewPreparation(text=saved.text, revision=saved.revision)

    def save_interview_reflection(
        self,
        application_id: UUID,
        event_id: UUID,
        request: SaveInterviewNoteRequest,
        *,
        workspace_file: ProfileWorkspaceFile | None = None,
    ) -> InterviewNote:
        with posting_transaction(self.database_path, workspace_file, write=True) as connection:
            self._linked_interview_preparation(
                connection, application_id, event_id,
                verify_application=workspace_file is not None,
            )
            row = None
            if self._exists(connection, "home_interview_reflections"):
                row = connection.execute(
                    "SELECT text, revision FROM home_interview_reflections WHERE event_id=?",
                    (str(event_id),),
                ).fetchone()
            text, revision = row if row is not None else (None, 0)
            saved = self._next_interview_note(
                text, revision, request, "home.reflection_conflict"
            )
            if saved.revision != revision:
                connection.execute("""
                    CREATE TABLE IF NOT EXISTS home_interview_reflections (
                        event_id TEXT PRIMARY KEY NOT NULL REFERENCES home_application_interviews(event_id),
                        text TEXT NOT NULL,
                        revision INTEGER NOT NULL CHECK (revision>0)
                    )
                """)
                result = connection.execute(
                    "INSERT INTO home_interview_reflections VALUES (?,?,?) "
                    "ON CONFLICT (event_id) DO UPDATE SET text=excluded.text, revision=excluded.revision",
                    (str(event_id), saved.text, saved.revision),
                )
                if workspace_file is not None and result.rowcount != 1:
                    raise sqlite3.IntegrityError("Application interview reflection was not updated")
            return saved

    @staticmethod
    def _application_event(
        connection: sqlite3.Connection, record: ApplicationRecord, now: datetime,
        *, change_id: UUID | None = None,
    ) -> ApplicationEvent:
        event = ApplicationEvent(
            event_id=change_id or uuid4(), application_id=record.application_id,
            status=record.status, occurred_at=now,
        )
        cursor = connection.execute("INSERT INTO home_application_events VALUES(?,?,?)", (
            str(event.event_id), str(record.application_id), event.model_dump_json(),
        ))
        if change_id is not None and cursor.rowcount != 1:
            raise sqlite3.IntegrityError("Application status event was not recorded")
        return event

    def create_application(
        self, request: CreateApplicationRequest, *, workspace_file: ProfileWorkspaceFile | None = None,
    ) -> ApplicationRecord:
        creation = ApplicationCreation(
            **request.model_dump(exclude={"cv_text", "cover_letter_text"})
        )
        materials = (request.cv_text, request.cover_letter_text)
        with posting_transaction(
            self.database_path, workspace_file, write=True, foreign_keys=True,
        ) as connection:
            self.create_tables(connection)
            saved = self._replay(
                connection, "home_applications", "application_id",
                request.application_id, creation, ApplicationRecord,
            )
            if saved is not None:
                saved_materials = self._read_application_material_texts(
                    connection, request.application_id
                )
                if saved_materials != materials:
                    raise HomeError("home.id_conflict")
                return saved
            if connection.execute("SELECT 1 FROM home_applications WHERE card_key=?", (str(request.card_key),)).fetchone():
                raise HomeError("home.application_exists")
            self._require_card(connection, request.card_key)
            # Historical material replays keep their exact text above.
            if any(
                text is not None and not has_visible_application_material_text(text)
                for text in materials
            ):
                raise HomeError("home.invalid_request")
            assessment = request.assessment
            if assessment is not None:
                revision = MatchStore.read_revision(
                    connection, request.card_key, assessment.match_id, assessment.revision
                )
                if revision is None or any(
                    timestamp.utcoffset() is None
                    for timestamp in (revision.created_at, revision.updated_at)
                ):
                    raise HomeError("home.assessment_unavailable")
                saved_on = max(revision.created_at, revision.updated_at).astimezone(
                    _APPLICATION_TIME_ZONE
                ).date()
                # A recorded application has a civil date, not a time of day.
                if saved_on > request.applied_on:
                    raise HomeError("home.assessment_after_application")
            now = datetime.now(timezone.utc)
            record = ApplicationRecord(
                **creation.model_dump(),
                created_at=now,
                updated_at=now,
                has_cv_text=True if request.cv_text is not None else None,
                has_cover_letter_text=True if request.cover_letter_text is not None else None,
            )
            connection.execute("INSERT INTO home_applications VALUES(?,?,?,?)", (
                str(record.application_id), str(record.card_key),
                creation.model_dump_json(), record.model_dump_json(),
            ))
            if materials != (None, None):
                self._insert_application_materials(connection, record.application_id, materials)
            self._application_event(connection, record, now)
            recorded = self._activity(
                connection, "application_recorded", f"application_recorded:{record.application_id}", now, record.card_key,
            )
            if workspace_file is not None and not recorded:
                raise sqlite3.IntegrityError("Application activity was not recorded")
            return record

    @classmethod
    def _application_creation(
        cls, connection: sqlite3.Connection, application_id: UUID
    ) -> tuple[str, ApplicationCreation]:
        if cls._exists(connection, "home_applications"):
            row = connection.execute(
                "SELECT card_key, request_json FROM home_applications WHERE application_id=?",
                (str(application_id),),
            ).fetchone()
            if row is not None:
                card_key, creation = row
                return card_key, ApplicationCreation.model_validate_json(creation)
        raise HomeError("home.not_found")

    @staticmethod
    def _insert_application_materials(
        connection: sqlite3.Connection,
        application_id: UUID,
        materials: tuple[str | None, str | None],
    ) -> None:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS home_application_materials (
                application_id TEXT PRIMARY KEY NOT NULL REFERENCES home_applications(application_id),
                cv_text TEXT,
                cover_letter_text TEXT,
                CHECK (cv_text IS NOT NULL OR cover_letter_text IS NOT NULL)
            )
        """)
        connection.execute(
            "INSERT INTO home_application_materials "
            "(application_id, cv_text, cover_letter_text) VALUES (?,?,?)",
            (str(application_id), *materials),
        )

    @classmethod
    def _read_application_material_texts(
        cls, connection: sqlite3.Connection, application_id: UUID
    ) -> tuple[str | None, str | None]:
        if cls._exists(connection, "home_application_materials"):
            row = connection.execute(
                "SELECT cv_text, cover_letter_text FROM home_application_materials "
                "WHERE application_id=?",
                (str(application_id),),
            ).fetchone()
            if row is not None:
                return row
        return None, None

    def read_application_materials(
        self, application_id: UUID, *, workspace_file: ProfileWorkspaceFile | None = None,
    ) -> ApplicationMaterials:
        with posting_transaction(self.database_path, workspace_file) as connection:
            card_key, creation = self._application_creation(connection, application_id)
            if (creation.application_id, str(creation.card_key)) != (
                application_id, card_key
            ):
                raise HomeError("home.not_found")
            cv, cover_letter = self._read_application_material_texts(
                connection, application_id
            )
            return ApplicationMaterials(
                application_id=application_id,
                cv_version=creation.cv_version,
                cover_letter_version=creation.cover_letter_version,
                cv_text=cv,
                cover_letter_text=cover_letter,
            )

    def read_application_assessment(
        self, application_id: UUID, *, workspace_file: ProfileWorkspaceFile | None = None,
    ) -> MatchRecord:
        with posting_transaction(self.database_path, workspace_file) as connection:
            card_key, request = self._application_creation(connection, application_id)
            assessment = request.assessment
            if assessment is None or (request.application_id, str(request.card_key)) != (
                application_id, card_key
            ):
                raise HomeError("home.assessment_not_found")
            record = MatchStore.read_revision(
                connection, request.card_key, assessment.match_id, assessment.revision
            )
            if record is None:
                raise HomeError("home.assessment_not_found")
            return record

    @classmethod
    def _scoped_application(
        cls, connection: sqlite3.Connection, application_id: UUID,
    ) -> ApplicationRecord:
        card_key, creation = cls._application_creation(connection, application_id)
        record = cls._get(connection, "home_applications", "application_id", application_id, ApplicationRecord)
        if (
            creation.application_id != application_id or record.application_id != application_id
            or str(creation.card_key) != card_key or str(record.card_key) != card_key
        ):
            raise HomeError("home.not_found")
        return record

    @staticmethod
    def _status_receipt(application: ApplicationRecord, event: ApplicationEvent) -> ApplicationStatusChangeReceipt:
        return ApplicationStatusChangeReceipt(
            change_id=event.event_id, application_id=application.application_id, card_key=application.card_key,
            status=event.status, occurred_at=event.occurred_at,
        )

    @classmethod
    def _status_expectation(cls, connection: sqlite3.Connection, change_id: UUID) -> datetime | None:
        if not cls._exists(connection, "home_application_status_changes"):
            return None
        row = connection.execute(
            "SELECT expected_updated_at FROM home_application_status_changes WHERE change_id=?", (str(change_id),),
        ).fetchone()
        if row is None:
            return None
        try:
            expected = datetime.fromisoformat(row[0])
            if expected.utcoffset() is None:
                raise ValueError("Timestamp has no timezone")
            return expected.astimezone(timezone.utc)
        except (TypeError, ValueError, OverflowError):
            raise sqlite3.IntegrityError("Invalid application status expectation") from None

    @staticmethod
    def _record_status_expectation(connection: sqlite3.Connection, request: WorkspaceApplicationStatusRequest) -> None:
        # Keep the legacy Activity payload readable after opening the database with an older app.
        connection.execute("""
            CREATE TABLE IF NOT EXISTS home_application_status_changes (
                change_id TEXT PRIMARY KEY NOT NULL REFERENCES home_application_events(event_id),
                expected_updated_at TEXT NOT NULL
            )
        """)
        cursor = connection.execute(
            "INSERT INTO home_application_status_changes VALUES (?,?)",
            (str(request.change_id), request.expected_updated_at.isoformat()),
        )
        if cursor.rowcount != 1:
            raise sqlite3.IntegrityError("Application status expectation was not recorded")

    @classmethod
    def _find_status_receipt(
        cls, connection: sqlite3.Connection, application: ApplicationRecord, change_id: UUID,
        *, request: WorkspaceApplicationStatusRequest | None = None,
    ) -> ApplicationStatusChangeReceipt | None:
        if not cls._exists(connection, "home_application_events"):
            return None
        row = connection.execute(
            "SELECT application_id, payload_json FROM home_application_events WHERE event_id=?", (str(change_id),),
        ).fetchone()
        if row is None:
            return None
        if row[0] != str(application.application_id):
            if request is not None:
                raise HomeError("home.application_status_change_id_conflict")
            return None
        event = ApplicationEvent.model_validate_json(row[1])
        if event.event_id != change_id or event.application_id != application.application_id:
            raise sqlite3.IntegrityError("Application status receipt has an invalid identity")
        expected = cls._status_expectation(connection, change_id)
        if request is not None and (event.status, expected) != (request.status, request.expected_updated_at):
            raise HomeError("home.application_status_change_id_conflict")
        if expected is None:
            return None

        subject = f"application_status_changed:{change_id}"
        activity_row = connection.execute(
            "SELECT event_id, occurred_at, payload_json FROM home_activity_events WHERE subject_key=?", (subject,),
        ).fetchone()
        if activity_row is None:
            raise sqlite3.IntegrityError("Application status receipt was separated from its activity")
        activity = ActivityEvent.model_validate_json(activity_row[2])
        if (
            str(activity.event_id) != activity_row[0]
            or activity.kind != "application_status_changed"
            or activity.card_key != application.card_key
            or activity.occurred_at != event.occurred_at
            or expected >= event.occurred_at
            or not cls._activity_recording_matches(activity, subject, activity_row[1])
        ):
            raise sqlite3.IntegrityError("Application status activity does not match its receipt")
        return cls._status_receipt(application, event)

    @classmethod
    def _apply_application_status(
        cls, connection: sqlite3.Connection, current: ApplicationRecord, status: ApplicationStatus,
        *, request: WorkspaceApplicationStatusRequest | None = None,
    ) -> tuple[ApplicationRecord, ApplicationEvent]:
        now = datetime.now(timezone.utc)
        if now <= current.updated_at:
            try:
                now = current.updated_at + timedelta(microseconds=1)
            except OverflowError:
                raise sqlite3.IntegrityError("Application status time could not advance") from None
        record = current.model_copy(update={"status": status, "updated_at": now})
        cursor = connection.execute("UPDATE home_applications SET payload_json=? WHERE application_id=?", (
            record.model_dump_json(), str(record.application_id),
        ))
        if request is not None and cursor.rowcount != 1:
            raise sqlite3.IntegrityError("Application status was not updated")
        event = cls._application_event(connection, record, now, change_id=request.change_id if request else None)
        if request is not None:
            cls._record_status_expectation(connection, request)
        recorded = cls._activity(
            connection, "application_status_changed", f"application_status_changed:{event.event_id}", now, record.card_key,
        )
        if request is not None and not recorded:
            raise sqlite3.IntegrityError("Application status activity was not recorded")
        return record, event

    def change_application(self, application_id: UUID, request: ChangeApplicationRequest) -> ApplicationRecord:
        with posting_transaction(self.database_path, None, write=True) as connection:
            self.create_tables(connection)
            current = self._get(connection, "home_applications", "application_id", application_id, ApplicationRecord)
            if current.application_id != application_id:
                raise HomeError("home.not_found")
            if current.status == request.status:
                return current
            record, _ = self._apply_application_status(connection, current, request.status)
            return record

    def change_application_in_workspace(
        self, application_id: UUID, request: WorkspaceApplicationStatusRequest, *, workspace_file: ProfileWorkspaceFile,
    ) -> ApplicationStatusChangeReceipt:
        with posting_transaction(self.database_path, workspace_file, write=True, foreign_keys=True) as connection:
            current = self._scoped_application(connection, application_id)
            saved = self._find_status_receipt(connection, current, request.change_id, request=request)
            if saved is not None:
                return saved
            if current.updated_at != request.expected_updated_at:
                raise HomeError("home.application_status_conflict")
            if current.status == request.status:
                raise HomeError("home.application_status_unchanged")
            self.create_tables(connection)
            updated, event = self._apply_application_status(connection, current, request.status, request=request)
            return self._status_receipt(updated, event)

    def read_application_status_change(
        self, application_id: UUID, change_id: UUID, *, workspace_file: ProfileWorkspaceFile,
    ) -> ApplicationStatusChangeReceipt:
        with posting_transaction(self.database_path, workspace_file) as connection:
            try:
                application = self._scoped_application(connection, application_id)
            except HomeError:
                raise HomeError("home.application_status_change_not_found") from None
            receipt = self._find_status_receipt(connection, application, change_id)
            if receipt is None:
                raise HomeError("home.application_status_change_not_found")
            return receipt

    def record_card_activity(
        self,
        kind: ActivityKind,
        card: PostingCard,
        workspace_file: ProfileWorkspaceFile | None = None,
    ) -> None:
        """Called only after a successful Card write; owns no Card facts."""
        with posting_transaction(
            self.database_path, workspace_file, write=True
        ) as connection:
            self.record_card_activity_on(connection, card, kind=kind)

    @classmethod
    def record_card_activity_on(
        cls, connection: sqlite3.Connection, card: PostingCard, *, kind: ActivityKind
    ) -> None:
        """Record the activity on the caller's SQLite transaction."""
        cls.create_tables(connection)
        subject = str(card.card_key) if kind == "card_saved" else str(uuid4())
        inserted = cls._activity(
            connection,
            kind,
            f"{kind}:{subject}",
            datetime.now(timezone.utc),
            card.card_key,
        )
        if kind == "card_updated" and not inserted:
            raise sqlite3.IntegrityError("Card update activity was not recorded")

    def activity(
        self,
        start: datetime,
        end: datetime,
        *,
        include_linked_jobs: bool = False,
        include_application_statuses: bool = False,
        include_application_origins: bool = False,
        include_interview_origins: bool = False,
        application_id: UUID | None = None,
        workspace_file: ProfileWorkspaceFile | None = None,
    ) -> dict:
        with posting_transaction(self.database_path, workspace_file) as connection:
            events = sorted(
                self._all(connection, "home_activity_events", ActivityEvent),
                key=lambda event: (event.occurred_at, str(event.event_id)),
            )
            in_window = tuple(event for event in events if start <= event.occurred_at < end)
            activity = {
                "events": in_window,
                "recording_started_at": events[0].occurred_at if events else None,
            }
            if include_linked_jobs:
                activity["linked_jobs"] = self._activity_linked_jobs(
                    connection, in_window
                )
            if include_application_statuses:
                activity["application_statuses"] = self._activity_application_statuses(
                    connection,
                    in_window,
                    include_application_origins=include_application_origins,
                )
            if include_interview_origins:
                activity["interview_origins"] = self._activity_interview_origins(
                    connection,
                    in_window,
                    Counter(event.event_id for event in events),
                )
            if application_id is not None:
                activity["application_detail"] = self._activity_application_detail(
                    connection, application_id
                )
            return activity

    @classmethod
    def _activity_application_detail(cls, connection: sqlite3.Connection, application_id: UUID) -> dict | None:
        if not cls._exists(connection, "home_applications"):
            return None
        try:
            application = cls._get(connection, "home_applications", "application_id", application_id, ApplicationRecord)
        except HomeError:
            return None
        if application.application_id != application_id:
            return None

        card_key = str(application.card_key)
        card = None
        if cls._exists(connection, "posting_cards"):
            card = connection.execute(
                "SELECT CASE WHEN typeof(position_title) = 'text' THEN position_title END, "
                "CASE WHEN typeof(company_name) = 'text' THEN company_name END, "
                "CASE WHEN json_valid(payload_json) THEN "
                "CASE WHEN json_type(payload_json, '$.posting_alias') = 'text' "
                "THEN json_extract(payload_json, '$.posting_alias') END END "
                "FROM posting_cards WHERE card_key=?", (card_key,),
            ).fetchone()

        interview = cls._next_application_interview(connection, application_id, card_key)
        return {
            "application_id": application_id,
            "card_key": application.card_key,
            "card_title": _saved_card_title(card[2], card[0]) if card else None,
            "company": visible_home_text(card[1]) if card else None,
            "card_missing": card is None,
            "applied_on": application.applied_on,
            "status": application.status,
            "next_interview": interview.model_dump(include={"event_id", "title", "starts_at"}) if interview else None,
        }

    @classmethod
    def _next_application_interview(
        cls, connection: sqlite3.Connection, application_id: UUID, card_key: str,
    ) -> ScheduleEvent | None:
        if not cls._exists(connection, "home_application_interviews"):
            return None
        rows = connection.execute(
            """
            SELECT e.event_id, e.payload_json, e.request_json
            FROM home_application_interviews AS i
            JOIN home_events AS e ON e.event_id=i.event_id
            WHERE i.application_id=?
            """,
            (str(application_id),),
        )
        now = datetime.now(timezone.utc)
        upcoming = []
        for event_id, payload, receipt in rows:
            try:
                event, _ = cls._verified_linked_interview(application_id, card_key, event_id, payload, receipt)
            except (sqlite3.DatabaseError, ValidationError):
                continue
            if not event.cancelled and event.starts_at >= now:
                upcoming.append(event)
        return min(upcoming, key=lambda event: (event.starts_at, event.event_id), default=None)

    @staticmethod
    def _activity_recording_matches(
        activity: ActivityEvent, subject_key: str, stored_time: object
    ) -> bool:
        if activity.subject_key != subject_key or not isinstance(stored_time, str):
            return False
        try:
            occurred_at = datetime.fromisoformat(stored_time)
        except ValueError:
            return False
        return (
            occurred_at.utcoffset() is not None and occurred_at == activity.occurred_at
        )

    @classmethod
    def _activity_interview_origins(
        cls,
        connection: sqlite3.Connection,
        events: tuple[ActivityEvent, ...],
        event_counts: Counter[UUID],
    ) -> tuple[dict[str, UUID | str | int], ...]:
        candidates = {}
        for activity in events:
            if activity.card_key is None or event_counts[activity.event_id] != 1:
                continue
            parts = activity.subject_key.split(":")
            revision = None
            if activity.kind == "event_adjusted" and len(parts) == 3:
                try:
                    revision = int(parts[2])
                except ValueError:
                    continue
                if revision < 1 or str(revision) != parts[2]:
                    continue
            elif activity.kind != "event_recorded" or len(parts) != 2:
                continue
            if parts[0] != activity.kind:
                continue
            candidates[str(activity.event_id)] = activity, parts[1], revision
        if not candidates or not all(
            cls._exists(connection, table)
            for table in (
                "home_application_interviews",
                "home_events",
                "home_applications",
            )
        ):
            return ()
        rows = connection.execute(
            """
            SELECT activity.event_id, activity.subject_key, activity.occurred_at,
                   linked.application_id, e.event_id, e.payload_json, e.request_json
            FROM json_each(?) AS requested
            JOIN home_activity_events AS activity ON activity.event_id = requested.key
            JOIN home_events AS e ON e.event_id = requested.value
            JOIN home_application_interviews AS linked ON linked.event_id = e.event_id
            """,
            (json.dumps({key: target for key, (_, target, _) in candidates.items()}),),
        )
        verified = {}
        application_ids = {}
        for (
            activity_id,
            subject,
            stored_time,
            application_key,
            event_id,
            payload,
            receipt,
        ) in rows:
            activity, _, revision = candidates[activity_id]
            if (
                not cls._activity_recording_matches(activity, subject, stored_time)
                or not isinstance(application_key, str)
            ):
                continue
            try:
                application_id = UUID(application_key)
                event, creation = cls._verified_linked_interview(
                    application_id,
                    str(activity.card_key),
                    event_id,
                    payload,
                    receipt,
                )
            except (ValueError, sqlite3.DatabaseError):
                continue
            if (
                str(application_id) != application_key
                or (revision is None and event.created_at != activity.occurred_at)
                or (revision is not None and event.revision < revision)
            ):
                continue
            verified[activity_id] = event, application_id, creation
            application_ids[application_key] = application_id
        if not verified:
            return ()

        applications = connection.execute(
            """
            SELECT a.application_id, a.card_key, a.payload_json, a.request_json
            FROM json_each(?) AS requested
            JOIN home_applications AS a ON a.application_id = requested.value
            """,
            (json.dumps(tuple(application_ids)),),
        )
        verified_cards = {
            application_key: card_key
            for application_key, card_key, payload, receipt in applications
            if cls._matches_interview_application(
                application_ids[application_key], card_key, payload, receipt
            )
        }
        origins = []
        for activity_id, (activity, _, revision) in candidates.items():
            origin = verified.get(activity_id)
            if origin is None:
                continue
            event, application_id, creation = origin
            if verified_cards.get(str(application_id)) != str(activity.card_key):
                continue
            details: dict[str, UUID | str | int] = {
                "activity_id": activity.event_id,
                "event_id": event.event_id,
                "title": event.title,
                "starts_at": event.starts_at.isoformat(),
                "application_id": application_id,
            }
            if revision is not None:
                details.update(adjusted_revision=revision, cancelled=event.cancelled)
            elif (event.title, event.starts_at, event.cancelled) != (
                creation.title, creation.starts_at, creation.cancelled,
            ):
                details.update(
                    recorded_title=creation.title,
                    recorded_starts_at=creation.starts_at.isoformat(),
                    recorded_cancelled=creation.cancelled,
                    cancelled=event.cancelled,
                )
            origins.append(details)
        return tuple(origins)

    @classmethod
    def _activity_application_statuses(
        cls,
        connection: sqlite3.Connection,
        events: tuple[ActivityEvent, ...],
        *,
        include_application_origins: bool,
    ) -> tuple[dict[str, object], ...]:
        event_counts = Counter(event.event_id for event in events)
        related = {
            str(event.event_id): event
            for event in events
            if event.kind in {"application_recorded", "application_status_changed"}
            and event.card_key is not None
            and event_counts[event.event_id] == 1
        }
        if not related or not cls._exists(connection, "home_applications"):
            return ()

        recorded = [
            key
            for key, event in related.items()
            if event.kind == "application_recorded"
        ]
        changed = [
            key
            for key, event in related.items()
            if event.kind == "application_status_changed"
        ]
        sources = []
        if recorded:
            sources.extend(
                connection.execute(
                    """
                SELECT activity.event_id, activity.subject_key, activity.occurred_at,
                       application.application_id,
                       application.card_key, application.request_json
                FROM json_each(?) AS requested
                JOIN home_activity_events AS activity ON activity.event_id = requested.value
                JOIN home_applications AS application ON application.application_id =
                    substr(activity.subject_key, length('application_recorded:') + 1)
                """,
                    (json.dumps(recorded),),
                )
            )
        if changed and cls._exists(connection, "home_application_events"):
            sources.extend(
                connection.execute(
                    """
                SELECT activity.event_id, activity.subject_key, activity.occurred_at,
                       application.application_id,
                       application.card_key, transition.payload_json
                FROM json_each(?) AS requested
                JOIN home_activity_events AS activity ON activity.event_id = requested.value
                JOIN home_application_events AS transition ON transition.event_id =
                    substr(activity.subject_key, length('application_status_changed:') + 1)
                JOIN home_applications AS application
                    ON application.application_id = transition.application_id
                """,
                    (json.dumps(changed),),
                )
            )

        statuses = {}
        for key, subject_key, stored_time, application_id, card_key, payload in sources:
            activity = related[key]
            if str(
                activity.card_key
            ) != card_key or not cls._activity_recording_matches(
                activity, subject_key, stored_time
            ):
                continue
            entry = cls._verified_activity_status_entry(
                activity,
                application_id,
                payload,
                include_application_origins=include_application_origins,
            )
            if entry is not None:
                statuses[key] = entry
        return tuple(statuses[key] for key in related if key in statuses)

    @staticmethod
    def _verified_activity_status_entry(
        activity: ActivityEvent,
        application_id: str,
        payload: str,
        *,
        include_application_origins: bool,
    ) -> dict[str, object] | None:
        try:
            if activity.kind == "application_recorded":
                request = ApplicationCreation.model_validate_json(payload)
                if (
                    str(request.application_id) == application_id
                    and activity.subject_key
                    == f"application_recorded:{request.application_id}"
                    and activity.card_key == request.card_key
                    and "status" in request.model_fields_set
                ):
                    submitted = request.model_dump(
                        include={"status", "cv_version", "cover_letter_version", "assessment"},
                        exclude_none=True,
                    )
                    # Legacy clients already receive the origin for assessed applications.
                    if include_application_origins or request.assessment is not None:
                        submitted.update(
                            application_id=request.application_id,
                            applied_on=request.applied_on,
                        )
                    return {"event_id": activity.event_id, **submitted}
            else:
                transition = ApplicationEvent.model_validate_json(payload)
                if (
                    str(transition.application_id) == application_id
                    and activity.subject_key
                    == f"application_status_changed:{transition.event_id}"
                    and activity.occurred_at == transition.occurred_at
                ):
                    entry: dict[str, object] = {
                        "event_id": activity.event_id,
                        "status": transition.status,
                    }
                    if include_application_origins:
                        entry["transition_origin"] = {
                            "application_id": transition.application_id,
                            "transition_id": transition.event_id,
                        }
                    return entry
        except ValidationError:
            pass
        return None

    @classmethod
    def _activity_linked_jobs(
        cls, connection: sqlite3.Connection, events: tuple[ActivityEvent, ...]
    ) -> tuple[dict, ...]:
        keys = tuple(
            dict.fromkeys(
                str(event.card_key) for event in events if event.card_key is not None
            )
        )
        if not keys:
            return ()
        if not cls._exists(connection, "posting_cards"):
            return tuple(
                {"card_key": key, "card_title": None, "card_missing": True} for key in keys
            )
        rows = connection.execute(
            """
            SELECT linked.value, card.card_key,
                CASE WHEN typeof(card.position_title) = 'text' THEN card.position_title END,
                CASE WHEN json_valid(card.payload_json) THEN
                    CASE WHEN json_type(card.payload_json, '$.posting_alias') = 'text' THEN
                        json_extract(card.payload_json, '$.posting_alias')
                    END
                END
            FROM json_each(?) AS linked
            LEFT JOIN posting_cards AS card ON card.card_key = linked.value
            ORDER BY linked.key
            """,
            (json.dumps(keys),),
        )
        return tuple(
            {
                "card_key": key,
                "card_title": _saved_card_title(alias, title),
                "card_missing": saved_key is None,
            }
            for key, saved_key, title, alias in rows
        )

    def overview(
        self, *, today: date, day_start: datetime, day_end: datetime,
        upcoming_end: datetime, interviews_end: datetime,
        read_usage: Callable[[sqlite3.Connection], dict],
        workspace_file: ProfileWorkspaceFile | None = None,
    ) -> dict:
        with posting_transaction(self.database_path, workspace_file) as connection:
            # A read transaction gives all projections the same committed snapshot.
            tasks = self._all(connection, "home_tasks", Task)
            events = self._all(connection, "home_events", ScheduleEvent)
            applications = self._all(connection, "home_applications", ApplicationRecord)
            activity = self._all(connection, "home_activity_events", ActivityEvent)
            cards = self._all(connection, "posting_cards", PostingCard)
            card_titles = {}
            for card in cards:
                position_title = card.posting.identity.position_title
                card_titles[card.card_key] = _saved_card_title(
                    card.posting_alias, position_title.value if position_title else None
                ) or "Untitled job"
            application_by_card = {record.card_key: record for record in applications}
            pending = sorted((task for task in tasks if task.completed_at is None and (task.due_on is None or task.due_on <= today)), key=lambda task: (task.due_on or date.max, str(task.task_id)))
            completed = sorted((task for task in tasks if task.completed_at is not None and day_start <= task.completed_at < day_end), key=lambda task: (task.completed_at, str(task.task_id)))
            scheduled = sorted((event for event in events if not event.cancelled), key=lambda event: (event.starts_at, str(event.event_id)))
            application_history = sorted(
                applications, key=lambda record: (record.created_at, str(record.application_id)),
                reverse=True,
            )
            recent_cards = sorted(cards, key=lambda card: (card.created_at, str(card.card_key)), reverse=True)[:5]
            recent_activity = sorted(activity, key=lambda event: (event.occurred_at, str(event.event_id)), reverse=True)[:10]
            saved_jobs = []
            task_ids = {task.task_id for task in tasks}
            for card in cards:
                fact = card.posting.application_instructions.application_deadline
                deadline = fact.value if fact else None
                task_id = uuid5(card.card_key, f"apply-by:{deadline}") if deadline else None
                saved_jobs.append({
                    "card_key": card.card_key, "title": card_titles[card.card_key], "deadline": deadline,
                    "hourly_eur": any(
                        entry.currency == "EUR" and entry.period == "hour" and entry.compensation_type == "base_salary"
                        and (entry.minimum_amount is not None or entry.maximum_amount is not None)
                        for entry in card.posting.compensation.entries
                    ),
                    "suggested_task_id": task_id if task_id not in task_ids else None,
                })
            return {
                "today": {"tasks": pending, "completed_count": len(completed), "completed_tasks": completed,
                          "events": tuple({"event": event, "card_missing": event.card_key is not None and event.card_key not in card_titles} for event in scheduled if day_start <= event.starts_at < day_end)},
                "upcoming": {
                    "events": tuple({"event": event, "card_missing": event.card_key is not None and event.card_key not in card_titles} for event in scheduled if day_start <= event.starts_at < upcoming_end),
                    # Date facts use the supplied local date, never a UTC offset
                    # converted into an assumed region or timezone.
                    "tasks": tuple(sorted((task for task in tasks if task.completed_at is None and task.due_on is not None and today <= task.due_on < today + timedelta(days=14)), key=lambda task: (task.due_on, str(task.task_id)))),
                },
                "your_search": {
                    "active": sum(record.status in {"applied", "interviewing"} for record in applications),
                    "awaiting_reply": sum(record.status == "applied" for record in applications),
                    "interviews": sum(event.kind == "interview" and day_start <= event.starts_at < interviews_end for event in scheduled),
                },
                "applications": tuple({
                    "record": record,
                    "card_missing": record.card_key not in card_titles,
                    "card_title": card_titles.get(record.card_key),
                } for record in application_history),
                "recent_jobs": tuple({"card": card, "application": application_by_card.get(card.card_key)} for card in recent_cards),
                "saved_jobs": saved_jobs,
                "brief_interviews": tuple({"event": event, "card_missing": event.card_key is not None and event.card_key not in card_titles}
                                           for event in scheduled if event.kind == "interview" and day_start <= event.starts_at),
                "recent_activity": tuple({"event": event, "card_missing": event.card_key is not None and event.card_key not in card_titles} for event in recent_activity),
                "ai_usage": read_usage(connection),
            }
