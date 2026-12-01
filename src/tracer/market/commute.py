import re
from datetime import UTC, datetime
from typing import Annotated
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator

from .commute_models import (
    CommuteNoPlan,
    CommutePlanned,
    CommuteProvider,
    CommuteProviderUnavailable,
    CommuteResult,
    CommuteSource,
)
from .models import ImportedMarketObservation, MarketWorkplace, SnapshotDigest
from .service import MarketObservationService


_BERLIN = ZoneInfo("Europe/Berlin")
_LOCAL_MINUTE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}")


class CommuteEstimateRequest(BaseModel):
    model_config = ConfigDict(
        extra="forbid", frozen=True, strict=True, hide_input_in_errors=True
    )

    observation_sha256: SnapshotDigest
    source_posting_id: Annotated[str, Field(min_length=1)]
    workplace_index: Annotated[int, Field(ge=0)]
    route_source_id: Annotated[str, Field(min_length=1)]
    origin_stop_id: Annotated[str, Field(min_length=1)]
    departure_local: str
    workplace_confirmed: Annotated[StrictBool, Field(json_schema_extra={"const": True})]

    @field_validator("workplace_confirmed")
    @classmethod
    def require_confirmation(cls, confirmed: bool) -> bool:
        if not confirmed:
            raise ValueError("Workplace confirmation is required")
        return confirmed


class CommuteEstimateError(ValueError):
    """The selected public evidence or local departure cannot be used."""


def parse_berlin_departure(value: str) -> datetime:
    if not _LOCAL_MINUTE.fullmatch(value):
        raise CommuteEstimateError("invalid_departure")
    try:
        departure = datetime.fromisoformat(value).replace(tzinfo=_BERLIN)
    except ValueError:
        raise CommuteEstimateError("invalid_departure") from None
    # Both nonexistent spring times and ambiguous fall times have two offsets.
    if departure.utcoffset() != departure.replace(fold=1).utcoffset():
        raise CommuteEstimateError("invalid_departure")
    return departure


def _workplace(
    observation: ImportedMarketObservation, posting_id: str, index: int
) -> MarketWorkplace:
    job = next(
        (job for job in observation.jobs if job.source_posting_id == posting_id), None
    )
    if job is None or job.work_mode == "remote":
        raise CommuteEstimateError("invalid_workplace")
    places = job.workplaces or ((job.workplace,) if job.workplace is not None else ())
    if index >= len(places) or places[index].precision != "worksite":
        raise CommuteEstimateError("invalid_workplace")
    return places[index]


class MarketCommuteService:
    def __init__(
        self, observations: MarketObservationService, provider: CommuteProvider | None
    ):
        self._observations = observations
        self._provider = provider

    def source(self) -> CommuteSource | None:
        return self._provider.source if self._provider is not None else None

    def _current_observation(self, digest: str) -> ImportedMarketObservation:
        observation = self._observations.read()
        if observation is None or observation.file_sha256 != digest:
            raise CommuteEstimateError("observation_changed")
        return observation

    def estimate(self, request: CommuteEstimateRequest) -> CommuteResult:
        provider = self._provider
        if provider is None:
            raise CommuteEstimateError("not_configured")
        source = provider.source
        if source.id != request.route_source_id:
            raise CommuteEstimateError("source_changed")
        if not any(station.id == request.origin_stop_id for station in source.stations):
            raise CommuteEstimateError("invalid_station")
        observation = self._current_observation(request.observation_sha256)
        workplace = _workplace(
            observation, request.source_posting_id, request.workplace_index
        )
        departure = parse_berlin_departure(request.departure_local)
        if not source.service_start <= departure.date() <= source.service_end:
            return CommuteNoPlan(status="outside_service")
        try:
            result = provider.plan(
                origin_stop_id=request.origin_stop_id,
                latitude=workplace.latitude,
                longitude=workplace.longitude,
                departure=departure,
            )
        finally:
            # A retry should use the current evidence after the provider returns.
            self._current_observation(request.observation_sha256)
            if provider.source != source:
                raise CommuteEstimateError("source_changed")
        if isinstance(result, CommuteNoPlan):
            return result
        if not isinstance(result, CommutePlanned) or result.requested_at.astimezone(
            UTC
        ) != departure.astimezone(UTC):
            raise CommuteProviderUnavailable()
        return result
