import json
from dataclasses import dataclass
from hashlib import sha256
from re import fullmatch
from sqlite3 import Connection, DataError
from uuid import UUID

from pydantic import ValidationError

from tracer.postings.models.posting_card import PostingCard

from .card_draft import create_market_card_draft
from .models import (
    ImportedMarketObservation,
    MarketObservation,
    MarketObservationJob,
    MarketObservedPostingReference,
    MarketRelinkCandidate,
)
from .store import MarketObservationStore, StoredRelinkOrigin


class MarketRelinkError(ValueError):
    """A re-link cannot be reviewed or confirmed for the requested row."""


def accepted_observation(observation: MarketObservation) -> MarketObservation:
    if not isinstance(observation, ImportedMarketObservation):
        return observation
    return MarketObservation.model_validate_json(
        observation.model_dump_json(exclude={
            "file_sha256": True,
            "imported_at": True,
            "comparable": True,
            "jobs": {"__all__": {"period"}},
        })
    )


def same_accepted_observation(left: MarketObservation, right: MarketObservation) -> bool:
    """Compare accepted batch facts by their unique stable posting IDs."""
    return (
        left.model_dump(exclude={"jobs"}) == right.model_dump(exclude={"jobs"})
        and {job.source_posting_id: job for job in left.jobs}
        == {job.source_posting_id: job for job in right.jobs}
    )


def decode_relink_evidence(
    file_sha256: str, payload_json: str, raw_json: bytes | None,
) -> MarketObservation:
    if (
        not isinstance(file_sha256, str)
        or fullmatch(r"[0-9a-f]{64}", file_sha256) is None
        or not isinstance(payload_json, str)
    ):
        raise ValueError("Market re-link evidence is invalid")
    observation = MarketObservation.model_validate_json(payload_json)
    if raw_json is not None and (
        not isinstance(raw_json, bytes)
        or sha256(raw_json).hexdigest() != file_sha256
        or MarketObservation.model_validate_json(raw_json) != observation
    ):
        raise ValueError("Market re-link evidence does not match its file")
    return observation


def matches_original_card(
    snapshot: MarketObservation, posting_id: str, card: PostingCard, file_sha256: str,
) -> bool:
    return original_observation_job(snapshot, posting_id, card, file_sha256) is not None


def original_observation_job(
    snapshot: MarketObservation, posting_id: str, card: PostingCard, file_sha256: str,
) -> MarketObservationJob | None:
    job = next((job for job in snapshot.jobs if job.source_posting_id == posting_id), None)
    if job is None:
        return None
    draft = create_market_card_draft(job, snapshot.source.url, file_sha256)
    return job if card.posting == draft.draft.postings[0].details else None


def verify_original_card_receipt(
    origin: StoredRelinkOrigin,
) -> tuple[MarketObservedPostingReference, PostingCard]:
    # Creation confirmation imports the Market service. Resolve the shared hash only when needed.
    from tracer.postings.services.create_posting_card import confirmation_request_hash

    try:
        reference = MarketObservedPostingReference(
            file_sha256=origin.file_sha256, posting_id=origin.posting_id,
        )
        card = PostingCard.model_validate_json(origin.original_card)
    except (TypeError, ValueError):
        raise DataError("Original Market Card linkage is inconsistent") from None
    if (
        str(card.card_key) != origin.card_key
        or origin.request_hash != confirmation_request_hash(card, reference)
    ):
        raise DataError("Original Market Card linkage is inconsistent")
    return reference, card


@dataclass(frozen=True)
class _JSONNumber:
    text: str


def _unique_members(pairs: list[tuple[str, object]]) -> dict[str, object]:
    items = dict(pairs)
    if len(items) != len(pairs):
        raise ValueError("Duplicate JSON object members")
    return items


def _same_json(left: bytes | None, right: bytes | None) -> bool:
    if left is None or right is None:
        return False

    def read(raw: bytes):
        return json.loads(
            raw, object_pairs_hook=_unique_members, parse_int=_JSONNumber, parse_float=_JSONNumber,
        )

    try:
        return read(left) == read(right)
    except (UnicodeDecodeError, ValueError, RecursionError):
        return False


@dataclass(frozen=True)
class _RelinkMatch:
    candidate: MarketRelinkCandidate
    original: MarketObservation
    raw_json: bytes | None


class MarketRelinkService:
    def __init__(self, store: MarketObservationStore):
        self._store = store

    def relink(
        self,
        reference: MarketObservedPostingReference,
        *,
        original_json: bytes | None = None,
        confirmation: tuple[str, UUID] | None = None,
    ) -> MarketRelinkCandidate | None:
        supplied = self._read_upload(original_json)
        with self._store.transaction(write=confirmation is not None) as connection:
            active = self._store.get(connection)
            if active is None or active.file_sha256 != reference.file_sha256:
                raise MarketRelinkError("market.relink_stale")
            job = next((row for row in active.jobs if row.source_posting_id == reference.posting_id), None)
            if job is None:
                raise MarketRelinkError("market.relink_posting_missing")

            linked = self._store.linked_cards(connection, reference.file_sha256).get(reference.posting_id)
            alias = self._store.alias_origin(connection, reference)
            retry = confirmation is not None and alias is not None and confirmation == (alias, linked)
            if not retry and (
                linked is not None or self._has_live_hint(connection, job.card_key)
            ):
                if confirmation is not None:
                    raise MarketRelinkError("market.relink_occupied")
                return None

            current, current_raw = self._active_evidence(connection, active)
            match = self._unique_match(
                connection, reference, current, current_raw, job.title, supplied, alias if retry else None,
            )
            if confirmation is None:
                return match.candidate if match is not None else None
            if match is None or confirmation != (
                match.candidate.original_file_sha256, match.candidate.card_key,
            ):
                raise MarketRelinkError("market.relink_unavailable")
            if not retry:
                self._store.save_relink_evidence(
                    connection, reference.file_sha256, current.model_dump_json(), current_raw,
                )
                self._store.save_relink_evidence(
                    connection, match.candidate.original_file_sha256,
                    match.original.model_dump_json(), match.raw_json,
                )
                self._store.alias_card(connection, reference, match.candidate.original_file_sha256)
            return match.candidate

    @staticmethod
    def _read_upload(raw: bytes | None) -> tuple[str, MarketObservation, bytes] | None:
        if raw is None:
            return None
        try:
            return sha256(raw).hexdigest(), MarketObservation.model_validate_json(raw), raw
        except ValidationError:
            raise MarketRelinkError("market.relink_invalid_request") from None

    @staticmethod
    def _has_live_hint(connection: Connection, hint: UUID | None) -> bool:
        return hint is not None and connection.execute(
            "SELECT 1 FROM posting_cards WHERE card_key = ?", (str(hint),),
        ).fetchone() is not None

    def _active_evidence(
        self, connection: Connection, active: ImportedMarketObservation,
    ) -> tuple[MarketObservation, bytes | None]:
        normalized = accepted_observation(active)
        stored = self._store.read_relink_evidence(connection, active.file_sha256)
        if stored is None:
            return normalized, None
        value, raw = stored
        if _read_saved_evidence(active.file_sha256, value, raw) != normalized:
            raise DataError("Current Market re-link evidence is inconsistent")
        return normalized, raw

    def _unique_match(
        self,
        connection: Connection,
        reference: MarketObservedPostingReference,
        current: MarketObservation,
        current_raw: bytes | None,
        title: str,
        supplied: tuple[str, MarketObservation, bytes] | None,
        existing_origin: str | None,
    ) -> _RelinkMatch | None:
        supplied_digest = supplied[0] if supplied is not None else None
        if existing_origin is not None and supplied_digest not in (None, existing_origin):
            return None
        found = None
        for origin in self._store.relink_origins(connection, reference, existing_origin):
            upload = supplied if origin.file_sha256 == supplied_digest else None
            match = _origin_match(reference, current, current_raw, title, origin, upload)
            if match is not None:
                if found is not None:
                    return None
                found = match
        if found is not None and supplied_digest not in (None, found.candidate.original_file_sha256):
            return None
        return found


def _read_saved_evidence(
    file_sha256: str, payload_json: str, raw_json: bytes | None,
) -> MarketObservation:
    try:
        return decode_relink_evidence(file_sha256, payload_json, raw_json)
    except (TypeError, ValueError):
        raise DataError("Stored Market re-link evidence is inconsistent") from None


def _origin_match(
    reference: MarketObservedPostingReference,
    current: MarketObservation,
    current_raw: bytes | None,
    title: str,
    origin: StoredRelinkOrigin,
    supplied: tuple[str, MarketObservation, bytes] | None,
) -> _RelinkMatch | None:
    original = (
        _read_saved_evidence(origin.file_sha256, origin.payload_json, origin.raw_json)
        if origin.payload_json is not None else None
    )
    raw = origin.raw_json
    if supplied is not None:
        _, uploaded, raw = supplied
        if original is not None and original != uploaded:
            raise DataError("Original Market re-link evidence is inconsistent")
        original = uploaded
    if original is None or not same_accepted_observation(original, current):
        return None

    original_ref, card = verify_original_card_receipt(origin)
    if not matches_original_card(original, original_ref.posting_id, card, original_ref.file_sha256):
        raise DataError("Original Market Card linkage is inconsistent")

    return _RelinkMatch(
        candidate=MarketRelinkCandidate(
            **reference.model_dump(),
            original_file_sha256=origin.file_sha256,
            card_key=card.card_key,
            observed_on=current.observed_on,
            original_observed_on=original.observed_on,
            card_title=title,
            equivalence="formatting_only" if _same_json(current_raw, raw) else "same_accepted_facts",
        ),
        original=original,
        raw_json=raw,
    )
