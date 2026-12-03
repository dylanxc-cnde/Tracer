import json
import sqlite3
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, Field, ValidationError, field_validator

from tracer.home.models import CreateTaskRequest, Task, visible_home_text
from tracer.home.store import HomeStore
from tracer.matching.models import MatchRecord
from tracer.matching.service import CardNotFound, MatchService
from tracer.matching.store import MatchStore
from tracer.postings.stores.workspace_transaction import posting_transaction
from tracer.settings.workspace_file import ProfileWorkspaceFile

from .models import (
    MarketObservation, MarketObservationJob, MarketObservedPostingReference, SnapshotDigest, WebUrl, _MarketModel,
)
from .relink import decode_relink_evidence
from .service import MarketCardDraftPostingMissing, MarketCardDraftStale, find_observed_posting
from .store import MarketObservationStore


class MarketDecisionError(ValueError):
    pass


class DecisionMatch(_MarketModel):
    card_key: UUID
    match_id: UUID
    revision: int = Field(ge=1)


class SaveMarketDecision(_MarketModel):
    decision_id: UUID
    reference: DecisionMatch
    related: DecisionMatch
    chosen_side: Literal["reference", "related"]
    action: Literal["follow_up", "later"]
    reason: str = Field(min_length=1, max_length=1000)
    revisit_on: date
    observation: MarketObservedPostingReference | None = None

    @field_validator("reason")
    @classmethod
    def visible_reason(cls, value: str) -> str:
        if visible_home_text(value) is None:
            raise ValueError("A decision reason is required")
        return value


class SavedDecisionMatch(DecisionMatch):
    version: int = Field(ge=1)
    title: str | None
    company: str | None


class MarketDecisionBasis(_MarketModel):
    profile_revision: int = Field(ge=1)
    goal_revision: int = Field(ge=1)
    rule_revision: str


class MarketDecisionSource(_MarketModel):
    kind: Literal["observation", "card"]
    source_urls: tuple[WebUrl, ...]
    published_on: date | None = None
    observed_on: date | None = None
    publisher: str | None = None
    publisher_url: WebUrl | None = None
    file_sha256: SnapshotDigest | None = None
    posting_id: str | None = None


class MarketDecision(_MarketModel):
    decision_id: UUID
    reference: SavedDecisionMatch
    related: SavedDecisionMatch
    chosen_side: Literal["reference", "related"]
    action: Literal["follow_up", "later"]
    reason: str
    revisit_on: date
    captured_at: AwareDatetime
    basis: MarketDecisionBasis
    source: MarketDecisionSource
    task: Task


class MarketDecisions(_MarketModel):
    items: tuple[MarketDecision, ...]


_TABLE = "market_saved_decisions"
_SELECT = "SELECT decision_id, captured_at, request_json, payload_json FROM market_saved_decisions"


def _match_key(match: DecisionMatch | MatchRecord) -> tuple[UUID, UUID, int]:
    return match.card_key, match.match_id, match.revision


def _match_labels(match: MatchRecord) -> SavedDecisionMatch:
    identity = match.posting_snapshot.identity
    return SavedDecisionMatch(
        card_key=match.card_key, match_id=match.match_id, revision=match.revision, version=match.version,
        title=identity.position_title.value if identity.position_title else None,
        company=identity.company_name.value if identity.company_name else None,
    )


def _common_basis(reference: MatchRecord, related: MatchRecord) -> MarketDecisionBasis:
    profile, goal = reference.profile_snapshot, reference.goal_snapshot
    if (
        reference.card_key == related.card_key
        or profile is None or goal is None
        or related.profile_snapshot != profile or related.goal_snapshot != goal
        or reference.inputs.rule_revision != related.inputs.rule_revision
        or any(
            match.inputs.profile_revision != profile.revision or match.inputs.goal_revision != goal.revision
            for match in (reference, related)
        )
    ):
        raise MarketDecisionError("market.decision_inputs_changed")
    return MarketDecisionBasis(
        profile_revision=profile.revision, goal_revision=goal.revision, rule_revision=reference.inputs.rule_revision,
    )


def _current_match(connection: sqlite3.Connection, expected: DecisionMatch) -> MatchRecord:
    try:
        view = MatchService.read_current_in_transaction(connection, expected.card_key)
    except CardNotFound:
        raise MarketDecisionError("market.decision_inputs_changed") from None
    match = view.match
    if match is None or _match_key(match) != _match_key(expected) or match.inputs != view.current_inputs:
        raise MarketDecisionError("market.decision_inputs_changed")
    return match


def _card_source(match: MatchRecord) -> MarketDecisionSource:
    identity = match.posting_snapshot.identity
    link = identity.canonical_posting_url
    date_fact = identity.published_on
    # Keep available posting links and a source-backed publication date from the evaluated revision.
    links = (link.value,) if link else ()
    urls = (*links, *(url for _, section in match.posting_snapshot if section for url in section.source.source_urls))
    return MarketDecisionSource(
        kind="card",
        source_urls=tuple(dict.fromkeys(url for url in urls if url.username is None and url.password is None)),
        published_on=date_fact.value if date_fact and date_fact.origin == "source" else None,
    )


def _observed_source(batch: MarketObservation, job: MarketObservationJob, file_sha256: str) -> MarketDecisionSource:
    return MarketDecisionSource(
        kind="observation", source_urls=tuple(dict.fromkeys(filter(None, (job.source_url, job.source_record_url)))),
        published_on=job.published_on, observed_on=batch.observed_on,
        publisher=batch.source.name, publisher_url=batch.source.url,
        file_sha256=file_sha256, posting_id=job.source_posting_id,
    )


def _selected_source(
    connection: sqlite3.Connection, chosen: MatchRecord, observation: MarketObservedPostingReference | None,
) -> MarketDecisionSource:
    if observation is None:
        return _card_source(chosen)
    try:
        batch, job = find_observed_posting(
            MarketObservationStore.get(connection), observation.file_sha256, observation.posting_id,
        )
    except (MarketCardDraftPostingMissing, MarketCardDraftStale):
        raise MarketDecisionError("market.decision_observation_changed") from None
    linked = MarketObservationStore.linked_cards(connection, observation.file_sha256)
    if linked.get(observation.posting_id) != chosen.card_key:
        raise MarketDecisionError("market.decision_observation_changed")
    return _observed_source(batch, job, batch.file_sha256)


def _has_decisions(connection: sqlite3.Connection) -> bool:
    return connection.execute(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?", (_TABLE,),
    ).fetchone() is not None


def _task_request(request: SaveMarketDecision, chosen: SavedDecisionMatch) -> CreateTaskRequest:
    prefix = "Follow up on" if request.action == "follow_up" else "Revisit"
    title = visible_home_text(chosen.title) or "saved job"
    return CreateTaskRequest(task_id=request.decision_id, title=f"{prefix} {title}"[:200], due_on=request.revisit_on)


def _read_receipt(row: tuple[str, str, str, str]) -> tuple[SaveMarketDecision, MarketDecision]:
    key, captured, request_json, receipt_json = row
    try:
        request = SaveMarketDecision.model_validate_json(request_json)
        decision = MarketDecision.model_validate_json(receipt_json)
    except ValidationError:
        raise sqlite3.DataError("Stored Market decision is invalid") from None
    chosen = decision.reference if decision.chosen_side == "reference" else decision.related
    task = _task_request(request, chosen)
    if (
        str(request.decision_id) != key
        or decision.captured_at.isoformat() != captured
        or any(getattr(request, field) != getattr(decision, field) for field in (
            "decision_id", "chosen_side", "action", "reason", "revisit_on",
        ))
        or _match_key(request.reference) != _match_key(decision.reference)
        or _match_key(request.related) != _match_key(decision.related)
        or decision.task != Task(**task.model_dump(), created_at=decision.captured_at)
    ):
        raise sqlite3.DataError("Stored Market decision does not match its receipt")
    source = decision.source
    if request.observation is None:
        if source.kind != "card" or any(
            getattr(source, field) is not None
            for field in ("file_sha256", "posting_id", "observed_on", "publisher", "publisher_url")
        ):
            raise sqlite3.DataError("Stored Market decision does not match its Card source")
    elif (
        source.kind != "observation"
        or source.file_sha256 != request.observation.file_sha256
        or source.posting_id != request.observation.posting_id
        or not source.source_urls
        or source.observed_on is None or not source.publisher or source.publisher_url is None
    ):
        raise sqlite3.DataError("Stored Market decision does not match its observation")
    return request, decision


class MarketDecisionStore:
    def __init__(self, database_path: Path, workspace_file: ProfileWorkspaceFile):
        self._database_path = database_path
        self._workspace_file = workspace_file

    @staticmethod
    def _get(connection: sqlite3.Connection, decision_id: UUID) -> tuple[SaveMarketDecision, MarketDecision] | None:
        if not _has_decisions(connection):
            return None
        row = connection.execute(_SELECT + " WHERE decision_id=?", (str(decision_id),)).fetchone()
        return _read_receipt(row) if row is not None else None

    def read(self, decision_id: UUID) -> MarketDecision | None:
        with posting_transaction(self._database_path, self._workspace_file) as connection:
            receipt = self._get(connection, decision_id)
            return receipt[1] if receipt is not None else None

    def list(self) -> MarketDecisions:
        with posting_transaction(self._database_path, self._workspace_file) as connection:
            if not _has_decisions(connection):
                return MarketDecisions(items=())
            rows = connection.execute(_SELECT + " ORDER BY captured_at DESC, decision_id")
            return MarketDecisions(items=tuple(_read_receipt(row)[1] for row in rows))

    @staticmethod
    def captured_between(connection: sqlite3.Connection, start: datetime, end: datetime) -> tuple[MarketDecision, ...]:
        if not _has_decisions(connection):
            return ()
        rows = connection.execute(
            _SELECT + " WHERE captured_at>=? AND captured_at<? ORDER BY captured_at DESC, decision_id",
            (start.astimezone(UTC).isoformat(), end.astimezone(UTC).isoformat()),
        )
        return tuple(_read_receipt(row)[1] for row in rows)

    @staticmethod
    def for_assessments_before(
        connection: sqlite3.Connection, assessments: set[tuple[UUID, UUID, int]], end: datetime,
    ) -> tuple[MarketDecision, ...]:
        if not assessments or not _has_decisions(connection):
            return ()
        selected = json.dumps([(str(card), str(match), revision) for card, match, revision in assessments])
        rows = connection.execute(f"""
            WITH chosen_decisions AS (
                SELECT decision_id, captured_at, request_json, payload_json,
                    CASE json_extract(request_json, '$.chosen_side')
                        WHEN 'reference' THEN json_extract(request_json, '$.reference')
                        WHEN 'related' THEN json_extract(request_json, '$.related')
                    END AS chosen
                FROM {_TABLE}
                WHERE captured_at<?
            )
            SELECT decision_id, captured_at, request_json, payload_json FROM chosen_decisions
            WHERE EXISTS (
                SELECT 1 FROM json_each(?) AS assessment
                WHERE json_extract(chosen, '$.card_key')=json_extract(assessment.value, '$[0]')
                    AND json_extract(chosen, '$.match_id')=json_extract(assessment.value, '$[1]')
                    AND json_extract(chosen, '$.revision')=json_extract(assessment.value, '$[2]')
            )
            ORDER BY captured_at DESC, decision_id
            """, (end.astimezone(UTC).isoformat(), selected))
        return tuple(_read_receipt(row)[1] for row in rows)

    def save(self, request: SaveMarketDecision) -> MarketDecision:
        with posting_transaction(self._database_path, self._workspace_file, write=True, foreign_keys=True) as connection:
            saved = self._get(connection, request.decision_id)
            if saved is not None:
                stored_request, decision = saved
                if request != stored_request:
                    raise MarketDecisionError("market.decision_id_conflict")
                return decision
            if HomeStore.read_task_in_transaction(connection, request.decision_id) is not None:
                raise MarketDecisionError("market.decision_id_conflict")
            reference = _current_match(connection, request.reference)
            related = _current_match(connection, request.related)
            basis = _common_basis(reference, related)
            chosen = reference if request.chosen_side == "reference" else related
            source = _selected_source(connection, chosen, request.observation)
            left, right = _match_labels(reference), _match_labels(related)
            chosen_label = left if request.chosen_side == "reference" else right

            captured_at = datetime.now(UTC)
            HomeStore.create_tables(connection)
            task = HomeStore.insert_task_in_transaction(
                connection, _task_request(request, chosen_label), captured_at,
            )
            decision = MarketDecision(
                decision_id=request.decision_id, reference=left, related=right,
                chosen_side=request.chosen_side, action=request.action, reason=request.reason,
                revisit_on=request.revisit_on, captured_at=captured_at, basis=basis, source=source, task=task,
            )
            connection.execute("""
                CREATE TABLE IF NOT EXISTS market_saved_decisions (
                    decision_id TEXT PRIMARY KEY NOT NULL REFERENCES home_tasks(task_id),
                    captured_at TEXT NOT NULL,
                    request_json TEXT NOT NULL,
                    payload_json TEXT NOT NULL
                )
                """)
            connection.execute("INSERT INTO market_saved_decisions VALUES(?,?,?,?)", (
                str(decision.decision_id), captured_at.isoformat(), request.model_dump_json(), decision.model_dump_json(),
            ))
            if self._get(connection, request.decision_id) != (request, decision) or (
                HomeStore.read_task_in_transaction(connection, task.task_id) != task
            ):
                raise sqlite3.DataError("Market decision or its Home task was not saved")
            return decision


def verify_market_decision_archive(connection: sqlite3.Connection, tables: set[str]) -> None:
    if _TABLE not in tables:
        return
    columns = connection.execute(
        'SELECT name, type, "notnull", pk, hidden FROM pragma_table_xinfo(?) ORDER BY cid', (_TABLE,),
    ).fetchall()
    if not {"match_revisions", "home_tasks"} <= tables or columns != [
        ("decision_id", "TEXT", 1, 1, 0),
        ("captured_at", "TEXT", 1, 0, 0),
        ("request_json", "TEXT", 1, 0, 0),
        ("payload_json", "TEXT", 1, 0, 0),
    ]:
        raise sqlite3.DataError("Stored Market decision schema is invalid")
    foreign_keys = connection.execute(
        'SELECT "table", "from", "to", on_update, on_delete FROM pragma_foreign_key_list(?)', (_TABLE,),
    ).fetchall()
    if foreign_keys != [("home_tasks", "decision_id", "task_id", "NO ACTION", "NO ACTION")]:
        raise sqlite3.DataError("Stored Market decision task linkage is invalid")
    for row in connection.execute(_SELECT):
        request, decision = _read_receipt(row)
        try:
            reference = MatchStore.read_revision(connection, *_match_key(request.reference))
            related = MatchStore.read_revision(connection, *_match_key(request.related))
            task = HomeStore.read_task_in_transaction(connection, decision.decision_id)
            if (
                reference is None or related is None or task is None
                or _common_basis(reference, related) != decision.basis
                or _match_labels(reference) != decision.reference or _match_labels(related) != decision.related
                or task.model_copy(update={"completed_at": None}) != decision.task
            ):
                raise sqlite3.DataError("Stored Market decision references invalid saved records")
            chosen = reference if request.chosen_side == "reference" else related
            _check_archived_source(connection, request.observation, chosen, decision.source)
            task_request, = connection.execute("SELECT request_json FROM home_tasks WHERE task_id=?", (
                str(decision.decision_id),
            )).fetchone()
            if CreateTaskRequest.model_validate_json(task_request) != _task_request(request, _match_labels(chosen)):
                raise sqlite3.DataError("Stored Market decision task request does not match its receipt")
        except ValueError:
            raise sqlite3.DataError("Stored Market decision references invalid saved records") from None


def _check_archived_source(
    connection: sqlite3.Connection, observation: MarketObservedPostingReference | None,
    chosen: MatchRecord, source: MarketDecisionSource,
) -> None:
    if observation is None:
        if _card_source(chosen) != source:
            raise sqlite3.DataError("Stored Market decision Card source does not match its Match")
        return
    digest = observation.file_sha256
    evidence = MarketObservationStore.read_relink_evidence(connection, digest)
    batch = decode_relink_evidence(digest, *evidence) if evidence else MarketObservationStore.get(connection, file_sha256=digest)
    # A deleted Card may release an old source batch. Its saved decision retains the attributed links.
    if batch is None:
        return
    job = next((job for job in batch.jobs if job.source_posting_id == observation.posting_id), None)
    if job is None or _observed_source(batch, job, digest) != source:
        raise sqlite3.DataError("Stored Market decision source does not match retained observation evidence")
