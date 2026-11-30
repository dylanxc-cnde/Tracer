from datetime import UTC, date, datetime
from typing import Annotated, Literal, Protocol

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from .models import WebUrl


CommuteTransitMode = Literal[
    "BUS",
    "CABLE_CAR",
    "COACH",
    "FERRY",
    "FUNICULAR",
    "GONDOLA",
    "MONORAIL",
    "RAIL",
    "SUBWAY",
    "TRAM",
    "TROLLEYBUS",
]
CommuteMode = CommuteTransitMode | Literal["WALK"]
_Label = Annotated[str, Field(min_length=1, max_length=160)]


class _CommuteModel(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        frozen=True,
        strict=True,
        str_strip_whitespace=True,
        hide_input_in_errors=True,
    )


class CommuteProvenance(_CommuteModel):
    name: _Label
    url: WebUrl
    license_url: WebUrl
    attribution: Annotated[str, Field(min_length=1, max_length=400)]
    released_on: date


class CommuteStation(_CommuteModel):
    id: Annotated[str, Field(max_length=160, pattern=r"^[^:\s]+:\S+$")]
    label: _Label


class CommuteSource(_CommuteModel):
    id: Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$")]
    service_start: date
    service_end: date
    stations: Annotated[
        tuple[CommuteStation, ...], Field(min_length=1, max_length=1000)
    ]
    timetable: CommuteProvenance
    street_graph: CommuteProvenance

    @model_validator(mode="after")
    def check_coverage_and_stations(self) -> "CommuteSource":
        if self.service_end < self.service_start:
            raise ValueError("Service end must be on or after service start")
        if len({station.id for station in self.stations}) != len(self.stations):
            raise ValueError("Station IDs must be distinct")
        return self


class CommutePlanned(_CommuteModel):
    status: Literal["planned"] = "planned"
    departure_at: AwareDatetime
    arrival_at: AwareDatetime
    elapsed_seconds: Annotated[int, Field(gt=0)]
    modes: Annotated[tuple[CommuteMode, ...], Field(min_length=1)]

    @model_validator(mode="after")
    def check_scheduled_journey(self) -> "CommutePlanned":
        duration = self.arrival_at.astimezone(UTC) - self.departure_at.astimezone(UTC)
        if not 0 < duration.total_seconds() <= self.elapsed_seconds:
            raise ValueError("Journey times must be ordered within elapsed time")
        if all(mode == "WALK" for mode in self.modes):
            raise ValueError("A scheduled journey requires a transit leg")
        return self


class CommuteNoPlan(_CommuteModel):
    status: Literal["outside_service", "outside_graph", "no_transit"]


CommuteResult = Annotated[CommutePlanned | CommuteNoPlan, Field(discriminator="status")]


class CommuteProviderUnavailable(Exception):
    """The local route engine could not provide a verified result."""


class CommuteProvider(Protocol):
    @property
    def source(self) -> CommuteSource: ...

    def plan(
        self,
        *,
        origin_stop_id: str,
        latitude: float,
        longitude: float,
        departure: datetime,
    ) -> CommuteResult: ...
