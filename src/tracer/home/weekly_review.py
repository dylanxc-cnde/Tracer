import json
import sqlite3
from collections.abc import Iterator
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from typing import Literal, Self
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import Field, ValidationError, field_validator, model_validator

from tracer.market.decisions import MarketDecision, MarketDecisionStore
from tracer.market.handling import read_handled_reviews
from tracer.market.models import (
    MarketSnapshotRef, MarketTrackingConditions, MarketTrackingReviewItem, MarketTrackingSettings,
    SaveMarketTracking, SnapshotDigest,
)
from tracer.market.service import MarketObservationService, MarketTrackingError
from tracer.market.store import MarketObservationStore, StoredMarketTracking
from tracer.postings.models.posting_card import PostingCard
from tracer.postings.stores.workspace_transaction import posting_transaction
from tracer.settings.workspace_file import ProfileWorkspaceFile

from .models import (
    ApplicationAssessmentReference, ApplicationCreation, ApplicationRecord, CreateEventRequest,
    HomeModel, InterviewNote, ScheduleEvent, has_visible_application_material_text, visible_home_text,
)
from .store import HomeStore, _saved_card_title


_BERLIN = ZoneInfo("Europe/Berlin")
_TABLE = "home_weekly_reviews"
_COLUMNS = (
    "operation_id", "week_start", "revision", "event_id", "application_id", "has_adjustment_receipt",
    "request_json", "payload_json",
)
_READ_REVIEW = (
    "SELECT operation_id, week_start, revision, event_id, application_id, has_adjustment_receipt, request_json, payload_json "
    "FROM home_weekly_reviews"
)
_LINKED_INTERVIEWS = """
    SELECT i.event_id, i.application_id, a.card_key, a.request_json, a.payload_json,
           e.request_json, e.payload_json, {reflection_fields}
    FROM home_application_interviews AS i
    JOIN home_events AS e ON e.event_id=i.event_id
    JOIN home_applications AS a ON a.application_id=i.application_id
    {reflection_join}
"""


class WeeklyReviewError(ValueError):
    pass


class WeeklyReviewApplication(HomeModel):
    application_id: UUID
    card_key: UUID
    applied_on: date
    cv_version: str | None
    cover_letter_version: str | None
    has_cv_text: bool = Field(strict=True)
    has_cover_letter_text: bool = Field(strict=True)
    assessment: ApplicationAssessmentReference | None


class WeeklyReviewInterview(HomeModel):
    event: ScheduleEvent
    application: WeeklyReviewApplication

    @model_validator(mode="after")
    def verify_link(self) -> Self:
        if (
            self.event.kind != "interview"
            or self.event.application_id != self.application.application_id
            or self.event.card_key != self.application.card_key
        ):
            raise ValueError("Weekly review requires an exact linked interview")
        return self


class WeeklyReviewFeedback(WeeklyReviewInterview):
    reflection: InterviewNote

    @field_validator("reflection")
    @classmethod
    def visible_feedback(cls, value: InterviewNote) -> InterviewNote:
        if not has_visible_application_material_text(value.text):
            raise ValueError("Weekly review feedback requires a saved reflection")
        return value


class _WeeklyReviewNote(HomeModel):
    note: str = Field(strict=True, min_length=1, max_length=2000)

    @field_validator("note")
    @classmethod
    def visible_note(cls, value: str) -> str:
        if not has_visible_application_material_text(value):
            raise ValueError("A weekly review note is required")
        return value


class SaveWeeklyReview(_WeeklyReviewNote):
    operation_id: UUID
    expected_week_revision: int = Field(strict=True, ge=0)
    event_id: UUID | None
    expected_event_revision: int | None = Field(strict=True, ge=0)
    expected_reflection_revision: int | None = Field(strict=True, ge=1)
    expected_tracking_revision: int = Field(strict=True, ge=1)
    expected_tracking_file_sha256: SnapshotDigest
    conditions: MarketTrackingConditions

    @model_validator(mode="after")
    def verify_feedback_selection(self) -> Self:
        if (
            (self.event_id is None) != (self.expected_event_revision is None)
            or (self.event_id is None) != (self.expected_reflection_revision is None)
        ):
            raise ValueError("Feedback requires the interview and both exact revisions")
        return self


class WeeklyReview(_WeeklyReviewNote):
    operation_id: UUID
    week_start: date
    revision: int = Field(strict=True, ge=1)
    saved_at: datetime
    feedback: WeeklyReviewFeedback | None
    previous_conditions: MarketTrackingConditions
    conditions: MarketTrackingConditions
    tracking_revision: int = Field(strict=True, ge=1)
    tracking_snapshot: MarketSnapshotRef
    applies_from: date


class WeeklyReviewTracking(HomeModel):
    settings: MarketTrackingSettings
    latest: MarketSnapshotRef


class WeeklyHandledJob(HomeModel):
    handled_at: datetime
    item: MarketTrackingReviewItem
    applications: tuple[WeeklyReviewApplication, ...]
    decision_ids: tuple[UUID, ...]


class WeeklyReviewDecision(HomeModel):
    decision: MarketDecision
    applications: tuple[WeeklyReviewApplication, ...]


class WeeklyReviewMarket(HomeModel):
    handled: tuple[WeeklyHandledJob, ...]
    decisions: tuple[WeeklyReviewDecision, ...]
    undated_handled_count: int = Field(strict=True, ge=0)


WeeklyEntryKind = Literal["card", "application", "event"]


class WeeklyReviewEntry(HomeModel):
    kind: WeeklyEntryKind
    record_id: UUID
    card_key: UUID
    on: date
    title: str | None
    company: str | None
    interview_application_id: UUID | None = None


class WeeklyReviewWeek(HomeModel):
    week_start: date
    week_revision: int = Field(strict=True, ge=0)
    interviews: tuple[WeeklyReviewFeedback, ...]
    interviews_without_feedback: tuple[WeeklyReviewInterview, ...]
    interview_decisions: dict[str, tuple[MarketDecision, ...]]
    reviews: tuple[WeeklyReview, ...]
    tracking: WeeklyReviewTracking | None
    market: WeeklyReviewMarket
    progress: tuple[WeeklyReviewEntry, ...] = Field(default=(), exclude_if=lambda items: not items)
    upcoming: tuple[WeeklyReviewEntry, ...] = Field(default=(), exclude_if=lambda items: not items)


def _valid_calendar_week(week_start: date, today: date) -> bool:
    return week_start.weekday() == 0 and week_start <= today


def accepts_week(week_start: date, today: date) -> bool:
    return _valid_calendar_week(week_start, today) and week_start <= date.max - timedelta(days=7)


def _in_week(event: ScheduleEvent, week_start: date) -> bool:
    return 0 <= (event.starts_at.astimezone(_BERLIN).date() - week_start).days < 7


def _weekly_entries(
    connection: sqlite3.Connection, week_start: date, linked_interviews: list[tuple[ScheduleEvent, WeeklyReviewApplication]],
) -> tuple[tuple[WeeklyReviewEntry, ...], tuple[WeeklyReviewEntry, ...]]:
    cards = HomeStore._all(connection, "posting_cards", PostingCard)
    identity = {}
    for card in cards:
        posting = card.posting.identity
        title = _saved_card_title(card.posting_alias, posting.position_title.value if posting.position_title else None)
        company = visible_home_text(posting.company_name.value if posting.company_name else None)
        identity[card.card_key] = (title, company)

    def entry(kind: WeeklyEntryKind, record_id: UUID, card_key: UUID, on: date, *,
              interview_application_id: UUID | None = None, fallback_title: str | None = None) -> WeeklyReviewEntry:
        title, company = identity.get(card_key, (None, None))
        return WeeklyReviewEntry(
            kind=kind, record_id=record_id, card_key=card_key, on=on, title=title or fallback_title, company=company,
            interview_application_id=interview_application_id,
        )

    progress = []
    upcoming = []
    now = datetime.now(_BERLIN)
    today = now.date()
    for card in cards:
        progress.append(entry("card", card.card_key, card.card_key, card.created_at.astimezone(_BERLIN).date()))
        deadline = card.posting.application_instructions.application_deadline
        if deadline and 0 <= (deadline.value - today).days <= 30:
            upcoming.append((datetime.combine(deadline.value, time.min, _BERLIN),
                entry("card", card.card_key, card.card_key, deadline.value)))
    for application in HomeStore._all(connection, "home_applications", ApplicationRecord):
        progress.append(entry("application", application.application_id, application.card_key, application.applied_on))
    for event, application in linked_interviews:
        scheduled = event.starts_at.astimezone(_BERLIN).date()
        fields = {"interview_application_id": application.application_id, "fallback_title": event.title}
        progress.append(entry("event", event.event_id, application.card_key, event.created_at.astimezone(_BERLIN).date(), **fields))
        if event.starts_at >= now and (scheduled - today).days <= 30:
            upcoming.append((event.starts_at, entry("event", event.event_id, application.card_key, scheduled, **fields)))
    return (
        tuple(sorted((item for item in progress if 0 <= (item.on - week_start).days < 7), key=lambda item: item.on)),
        tuple(item for _, item in sorted(upcoming, key=lambda pair: pair[0])),
    )


def _review_application(
    application_key: str, card_key: str, original: str, current: str,
) -> WeeklyReviewApplication:
    application = ApplicationCreation.model_validate_json(original)
    recorded = ApplicationRecord.model_validate_json(current)
    if (
        (str(application.application_id), str(application.card_key)) != (application_key, card_key)
        or application.model_dump(exclude={"status"}) != recorded.model_dump(
            exclude={"status", "created_at", "updated_at", "has_cv_text", "has_cover_letter_text"},
        )
    ):
        raise sqlite3.DataError("Cannot confirm the weekly review application")
    return WeeklyReviewApplication(
        application_id=application.application_id, card_key=application.card_key, applied_on=application.applied_on,
        cv_version=application.cv_version, cover_letter_version=application.cover_letter_version,
        assessment=application.assessment, has_cv_text=recorded.has_cv_text is True,
        has_cover_letter_text=recorded.has_cover_letter_text is True,
    )


def _linked_interviews(
    connection: sqlite3.Connection, *, event_id: UUID | None = None,
) -> Iterator[tuple[ScheduleEvent, CreateEventRequest, InterviewNote | None, WeeklyReviewApplication]]:
    if not all(HomeStore._exists(connection, table) for table in (
        "home_application_interviews", "home_events", "home_applications",
    )):
        return
    has_reflections = HomeStore._exists(connection, "home_interview_reflections")
    query = _LINKED_INTERVIEWS.format(
        reflection_fields="r.text, r.revision" if has_reflections else "NULL, NULL",
        reflection_join="LEFT JOIN home_interview_reflections AS r ON r.event_id=i.event_id" if has_reflections else "",
    )
    rows = connection.execute(query) if event_id is None else connection.execute(f"{query} WHERE i.event_id=?", (str(event_id),))
    for event_key, application_key, card_key, original, current, event_request, event_payload, text, revision in rows:
        application = _review_application(application_key, card_key, original, current)
        event, event_creation = HomeStore._verified_linked_interview(
            application.application_id, card_key, event_key, event_payload, event_request,
        )
        reflection = InterviewNote(text=text, revision=revision) if revision is not None else None
        yield event, event_creation, reflection, application


def _feedback(
    connection: sqlite3.Connection, week_start: date, *, event_id: UUID | None = None,
) -> Iterator[WeeklyReviewFeedback]:
    for event, _, reflection, application in _linked_interviews(connection, event_id=event_id):
        if _in_week(event, week_start) and reflection is not None and has_visible_application_material_text(reflection.text):
            yield WeeklyReviewFeedback(event=event, reflection=reflection, application=application)


def _applications_by_card(
    connection: sqlite3.Connection, keys: set[UUID],
) -> dict[UUID, list[WeeklyReviewApplication]]:
    found: dict[UUID, list[WeeklyReviewApplication]] = {}
    if keys and HomeStore._exists(connection, "home_applications"):
        rows = connection.execute("""
            SELECT application_id, card_key, request_json, payload_json
            FROM home_applications
            WHERE card_key IN (SELECT value FROM json_each(?))
            ORDER BY application_id
            """, (json.dumps(sorted(map(str, keys))),))
        for row in rows:
            application = _review_application(*row)
            found.setdefault(application.card_key, []).append(application)
    return found


def _decision_with_current_task(connection: sqlite3.Connection, decision: MarketDecision) -> MarketDecision:
    task = HomeStore.read_task_in_transaction(connection, decision.decision_id)
    if task is None or task.model_copy(update={"completed_at": None}) != decision.task:
        raise sqlite3.DataError("Weekly review cannot confirm the Market decision's task")
    return decision.model_copy(update={"task": task})


def _interview_decisions(
    connection: sqlite3.Connection, interviews: tuple[WeeklyReviewInterview, ...],
) -> dict[str, tuple[MarketDecision, ...]]:
    sessions_by_assessment: dict[tuple[UUID, UUID, int], dict[str, datetime]] = {}
    for interview in interviews:
        application = interview.application
        if application.assessment is not None:
            key = (application.card_key, application.assessment.match_id, application.assessment.revision)
            session = f"{interview.event.event_id}:{interview.event.revision}"
            sessions_by_assessment.setdefault(key, {})[session] = interview.event.starts_at.astimezone(UTC)
    if not sessions_by_assessment:
        return {}
    end = max(starts for sessions in sessions_by_assessment.values() for starts in sessions.values())
    decisions = MarketDecisionStore.for_assessments_before(connection, set(sessions_by_assessment), end)
    by_session: dict[str, list[MarketDecision]] = {}
    for decision in decisions:
        chosen = getattr(decision, decision.chosen_side)
        linked = _decision_with_current_task(connection, decision)
        for session, starts in sessions_by_assessment[(chosen.card_key, chosen.match_id, chosen.revision)].items():
            if decision.captured_at < starts:
                by_session.setdefault(session, []).append(linked)
    return {session: tuple(items) for session, items in by_session.items()}


def _market_week(connection: sqlite3.Connection, week: date) -> WeeklyReviewMarket:
    # On the first supported day, Berlin midnight precedes the earliest representable UTC instant.
    start = datetime.min.replace(tzinfo=UTC) if week == date.min else datetime.combine(week, time.min, _BERLIN)
    end = datetime.combine(week + timedelta(days=7), time.min, _BERLIN)
    handled, undated = read_handled_reviews(connection, start, end)
    decisions = MarketDecisionStore.captured_between(connection, start, end)
    observed_decisions: dict[tuple[str, str], list[MarketDecision]] = {}
    card_decisions: dict[UUID, list[MarketDecision]] = {}
    cards: set[UUID] = set()
    for decision in decisions:
        chosen = getattr(decision, decision.chosen_side).card_key
        cards.add(chosen)
        source = decision.source
        if source.file_sha256 is not None and source.posting_id is not None:
            observed_decisions.setdefault((source.file_sha256, source.posting_id), []).append(decision)
        else:
            card_decisions.setdefault(chosen, []).append(decision)

    linked_cards_by_digest: dict[str, dict[str, UUID]] = {}
    handled_with_links = []
    for handled_at, item in handled:
        digest, posting_id = item.snapshot.file_sha256, item.change.job.source_posting_id
        recorded = observed_decisions.get((digest, posting_id), ())
        if recorded:
            # Saved decisions keep historical Card references after the observation link changes.
            keys = tuple(dict.fromkeys(getattr(decision, decision.chosen_side).card_key for decision in recorded))
        else:
            if digest not in linked_cards_by_digest:
                linked_cards_by_digest[digest] = MarketObservationStore.linked_cards(connection, digest)
            card_key = linked_cards_by_digest[digest].get(posting_id)
            keys = (card_key,) if card_key is not None else ()
        recorded = (*recorded, *(decision for key in keys for decision in card_decisions.get(key, ())))
        cards.update(keys)
        handled_with_links.append((handled_at, item, keys, recorded))

    applications = _applications_by_card(connection, cards)
    return WeeklyReviewMarket(
        handled=tuple(
            WeeklyHandledJob(
                handled_at=handled_at, item=item,
                applications=tuple(application for key in keys for application in applications.get(key, ())),
                decision_ids=tuple(decision.decision_id for decision in recorded),
            )
            for handled_at, item, keys, recorded in handled_with_links
        ),
        decisions=tuple(
            WeeklyReviewDecision(
                decision=_decision_with_current_task(connection, decision),
                applications=tuple(applications.get(getattr(decision, decision.chosen_side).card_key, ())),
            )
            for decision in decisions
        ),
        undated_handled_count=undated,
    )


def _has_exact_adjustment_receipt(connection: sqlite3.Connection, event: ScheduleEvent) -> bool:
    if event.revision == 0 or not HomeStore._exists(connection, "home_event_adjustments"):
        return False
    rows = connection.execute(
        "SELECT payload_json FROM home_event_adjustments "
        "WHERE event_id=? AND json_extract(payload_json, '$.revision')=?",
        (str(event.event_id), event.revision),
    )
    has_receipt = False
    for (payload,) in rows:
        if ScheduleEvent.model_validate_json(payload) != event:
            raise sqlite3.DataError("Weekly review disagrees with a saved interview adjustment")
        has_receipt = True
    return has_receipt


def _same_saved_operation(request: SaveWeeklyReview, review: WeeklyReview) -> bool:
    feedback = review.feedback
    return (
        request.operation_id == review.operation_id
        and request.expected_week_revision + 1 == review.revision
        and request.note == review.note
        and request.event_id == (feedback.event.event_id if feedback else None)
        and request.expected_event_revision == (feedback.event.revision if feedback else None)
        and request.expected_reflection_revision == (feedback.reflection.revision if feedback else None)
        and request.expected_tracking_file_sha256 == review.tracking_snapshot.file_sha256
        and request.conditions == review.conditions
        and request.expected_tracking_revision + int(review.previous_conditions != review.conditions) == review.tracking_revision
        and review.applies_from == review.saved_at.astimezone(_BERLIN).date()
        and _valid_calendar_week(review.week_start, review.applies_from)
        and (feedback is None or _in_week(feedback.event, review.week_start))
    )


def _decode_review(row: tuple) -> tuple[SaveWeeklyReview, WeeklyReview, bool]:
    operation_id, week_start, revision, event_id, application_id, adjustment_receipt, request_json, payload_json = row
    try:
        request = SaveWeeklyReview.model_validate_json(request_json)
        review = WeeklyReview.model_validate_json(payload_json)
    except (TypeError, ValidationError):
        raise sqlite3.DataError("Invalid weekly review receipt") from None
    feedback = review.feedback
    if (
        (operation_id, week_start, revision) != (str(review.operation_id), review.week_start.isoformat(), review.revision)
        or event_id != (str(feedback.event.event_id) if feedback else None)
        or application_id != (str(feedback.application.application_id) if feedback else None)
        or type(adjustment_receipt) is not int or adjustment_receipt not in (0, 1)
        or (adjustment_receipt and (feedback is None or feedback.event.revision == 0))
        or not _same_saved_operation(request, review)
    ):
        raise sqlite3.DataError("Weekly review receipt contradicts its saved operation")
    return request, review, bool(adjustment_receipt)


def _read_weeks(connection: sqlite3.Connection, week_start: date) -> tuple[WeeklyReview, ...]:
    if not HomeStore._exists(connection, _TABLE):
        return ()
    reviews = tuple(
        _decode_review(row)[1]
        for row in connection.execute(
            f"{_READ_REVIEW} WHERE week_start=? ORDER BY revision DESC", (week_start.isoformat(),),
        )
    )
    if any(review.revision != len(reviews) - index for index, review in enumerate(reviews)):
        raise sqlite3.DataError("Weekly review revisions are incomplete")
    return reviews


def _record_review(
    connection: sqlite3.Connection, request: SaveWeeklyReview, review: WeeklyReview, *, has_adjustment_receipt: bool,
) -> None:
    connection.execute("""
        CREATE TABLE IF NOT EXISTS home_weekly_reviews (
            operation_id TEXT PRIMARY KEY NOT NULL,
            week_start TEXT NOT NULL,
            revision INTEGER NOT NULL CHECK(revision>0),
            event_id TEXT,
            application_id TEXT,
            has_adjustment_receipt INTEGER NOT NULL CHECK(has_adjustment_receipt IN(0,1)),
            request_json TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            UNIQUE(week_start, revision),
            CHECK((event_id IS NULL) = (application_id IS NULL))
        )
    """)
    feedback = review.feedback
    values = (
        str(review.operation_id), review.week_start.isoformat(), review.revision,
        str(feedback.event.event_id) if feedback else None,
        str(feedback.application.application_id) if feedback else None,
        int(has_adjustment_receipt),
        request.model_dump_json(), review.model_dump_json(),
    )
    connection.execute("INSERT INTO home_weekly_reviews VALUES (?,?,?,?,?,?,?,?)", values)
    persisted = connection.execute(
        f"{_READ_REVIEW} WHERE operation_id=?", (str(review.operation_id),),
    ).fetchone()
    if persisted is None or _decode_review(persisted) != (request, review, has_adjustment_receipt):
        raise sqlite3.DataError("Weekly review was not saved")


class WeeklyReviewStore:
    def __init__(self, database_path: Path, workspace_file: ProfileWorkspaceFile) -> None:
        self._database_path = database_path
        self._workspace_file = workspace_file
        self._market = MarketObservationService(MarketObservationStore(database_path))

    def read(self, week_start: date) -> WeeklyReviewWeek:
        with posting_transaction(self._database_path, self._workspace_file) as connection:
            stored_tracking = MarketObservationStore.get_tracking(connection)
            tracking = WeeklyReviewTracking(
                settings=stored_tracking.settings.model_copy(update={"source": stored_tracking.latest.source}),
                latest=MarketSnapshotRef.from_observation(stored_tracking.latest),
            ) if stored_tracking is not None else None
            reviews = _read_weeks(connection, week_start)
            interviews = []
            without_feedback = []
            active_interviews = []
            for event, _, reflection, application in sorted(
                _linked_interviews(connection), key=lambda row: (row[0].starts_at, row[0].event_id),
            ):
                if not event.cancelled:
                    active_interviews.append((event, application))
                if not _in_week(event, week_start):
                    continue
                if reflection is not None and has_visible_application_material_text(reflection.text):
                    interviews.append(WeeklyReviewFeedback(event=event, application=application, reflection=reflection))
                else:
                    without_feedback.append(WeeklyReviewInterview(event=event, application=application))
            saved_feedback = tuple(review.feedback for review in reviews if review.feedback is not None)
            progress, upcoming = _weekly_entries(connection, week_start, active_interviews)
            return WeeklyReviewWeek(
                week_start=week_start, week_revision=reviews[0].revision if reviews else 0,
                interviews=tuple(interviews), interviews_without_feedback=tuple(without_feedback),
                interview_decisions=_interview_decisions(connection, (*interviews, *without_feedback, *saved_feedback)),
                reviews=reviews, tracking=tracking, market=_market_week(connection, week_start),
                progress=progress, upcoming=upcoming,
            )

    def save(self, week_start: date, request: SaveWeeklyReview) -> WeeklyReview:
        with posting_transaction(self._database_path, self._workspace_file, write=True, foreign_keys=True) as connection:
            if HomeStore._exists(connection, _TABLE):
                saved = connection.execute(
                    f"{_READ_REVIEW} WHERE operation_id=?", (str(request.operation_id),),
                ).fetchone()
                if saved is not None:
                    original_request, review, _ = _decode_review(saved)
                    if original_request != request or review.week_start != week_start:
                        raise WeeklyReviewError("home.weekly_review_id_conflict")
                    return review
            reviews = _read_weeks(connection, week_start)
            revision = reviews[0].revision if reviews else 0
            if request.expected_week_revision != revision:
                raise WeeklyReviewError("home.weekly_review_revision_conflict")
            feedback = None
            if request.event_id is not None:
                feedback = next(_feedback(connection, week_start, event_id=request.event_id), None)
                if (
                    feedback is None or feedback.event.revision != request.expected_event_revision
                    or feedback.reflection.revision != request.expected_reflection_revision
                ):
                    raise WeeklyReviewError("home.weekly_review_feedback_changed")
            has_adjustment_receipt = feedback is not None and _has_exact_adjustment_receipt(connection, feedback.event)
            tracked = MarketObservationStore.get_tracking(connection)
            if tracked is None:
                raise WeeklyReviewError("home.weekly_review_tracking_required")
            if (
                tracked.settings.revision != request.expected_tracking_revision
                or tracked.latest.file_sha256 != request.expected_tracking_file_sha256
            ):
                raise WeeklyReviewError("home.weekly_review_tracking_changed")
            try:
                applied = self._market.save_tracking_in_transaction(connection, SaveMarketTracking(
                    expected_revision=request.expected_tracking_revision,
                    state=tracked.settings.state,
                    conditions=request.conditions,
                ))
            except MarketTrackingError:
                raise WeeklyReviewError("home.weekly_review_tracking_changed") from None
            if applied.settings is None or applied.latest is None:
                raise sqlite3.DataError("Market tracking settings were not confirmed")
            saved_at = datetime.now(UTC)
            review = WeeklyReview(
                operation_id=request.operation_id, week_start=week_start, revision=revision + 1,
                saved_at=saved_at, feedback=feedback, note=request.note,
                previous_conditions=tracked.settings.conditions, conditions=applied.settings.conditions,
                tracking_revision=applied.settings.revision, tracking_snapshot=applied.latest,
                applies_from=saved_at.astimezone(_BERLIN).date(),
            )
            _record_review(connection, request, review, has_adjustment_receipt=has_adjustment_receipt)
            expected_tracking = StoredMarketTracking(
                settings=tracked.settings.model_copy(update={
                    "revision": review.tracking_revision, "conditions": request.conditions,
                }),
                latest=tracked.latest,
                comparison=tracked.comparison,
            )
            if (
                MarketObservationStore.get_tracking(connection) != expected_tracking
                or MarketSnapshotRef.from_observation(tracked.latest) != review.tracking_snapshot
            ):
                raise sqlite3.DataError("Weekly review and final Market tracking settings disagree")
            return review


def _verify_feedback_archive(
    connection: sqlite3.Connection, feedback: WeeklyReviewFeedback, *, adjustment_receipt_required: bool,
) -> None:
    linked = next(_linked_interviews(connection, event_id=feedback.event.event_id), None)
    if linked is None:
        raise sqlite3.DataError("Weekly review feedback has no saved interview")
    current_event, creation, current_reflection, application = linked
    if (
        application != feedback.application
        or current_reflection is None
        or current_event.created_at != feedback.event.created_at
        or current_event.revision < feedback.event.revision
        or (current_event.revision == feedback.event.revision and current_event != feedback.event)
        or current_reflection.revision < feedback.reflection.revision
        or (current_reflection.revision == feedback.reflection.revision and current_reflection != feedback.reflection)
        or (feedback.event.revision == 0 and ScheduleEvent(**creation.model_dump(), created_at=current_event.created_at) != feedback.event)
    ):
        raise sqlite3.DataError("Weekly review does not match its original application and interview")
    # Older headerless adjustments could omit an adjustment ID. The verified link,
    # immutable creation and monotonic current revision above still anchor that history.
    has_receipt = _has_exact_adjustment_receipt(connection, feedback.event)
    if adjustment_receipt_required and not has_receipt:
        raise sqlite3.DataError("Weekly review lost its saved interview adjustment")


def verify_weekly_review_archive(connection: sqlite3.Connection, tables: set[str]) -> None:
    if _TABLE not in tables:
        return
    try:
        columns = connection.execute(
            "SELECT name, type, [notnull], pk FROM pragma_table_info(?)", (_TABLE,),
        ).fetchall()
        expected = [
            (name, "INTEGER" if name in {"revision", "has_adjustment_receipt"} else "TEXT",
             int(name not in {"event_id", "application_id"}), int(name == "operation_id"))
            for name in _COLUMNS
        ]
        if columns != expected:
            raise sqlite3.DataError("Invalid weekly review table")
        indexes = connection.execute(
            'SELECT name FROM pragma_index_list(?) WHERE "unique"=1 AND partial=0', (_TABLE,),
        ).fetchall()
        keys = {
            tuple(item[0] for item in connection.execute(
                "SELECT name FROM pragma_index_info(?) ORDER BY seqno", (name,),
            ))
            for (name,) in indexes
        }
        if not {("operation_id",), ("week_start", "revision")}.issubset(keys):
            raise sqlite3.DataError("Missing weekly review indexes")
        revisions: dict[date, int] = {}
        tracking = MarketObservationStore.get_tracking(connection)
        for row in connection.execute(f"{_READ_REVIEW} ORDER BY week_start, revision"):
            _, review, has_adjustment_receipt = _decode_review(row)
            expected_revision = revisions.get(review.week_start, 0) + 1
            if review.revision != expected_revision:
                raise sqlite3.DataError("Weekly review revisions are incomplete")
            if (
                tracking is None or tracking.settings.revision < review.tracking_revision
                or (tracking.settings.revision == review.tracking_revision and tracking.settings.conditions != review.conditions)
                or (tracking.latest.file_sha256 == review.tracking_snapshot.file_sha256
                    and MarketSnapshotRef.from_observation(tracking.latest) != review.tracking_snapshot)
            ):
                raise sqlite3.DataError("Weekly review has inconsistent Market tracking evidence")
            revisions[review.week_start] = expected_revision
            if review.feedback is not None:
                _verify_feedback_archive(connection, review.feedback, adjustment_receipt_required=has_adjustment_receipt)
    except (sqlite3.Error, TypeError, ValueError) as error:
        raise sqlite3.DataError("Invalid saved weekly review") from error
