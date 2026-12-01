from datetime import UTC, date, datetime
from math import ceil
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
    requested_at: AwareDatetime
    departure_at: AwareDatetime
    arrival_at: AwareDatetime
    elapsed_seconds: Annotated[int, Field(gt=0)]
    modes: Annotated[tuple[CommuteMode, ...], Field(min_length=1)]

    @model_validator(mode="after")
    def check_scheduled_journey(self) -> "CommutePlanned":
        requested = self.requested_at.astimezone(UTC)
        departure = self.departure_at.astimezone(UTC)
        arrival = self.arrival_at.astimezone(UTC)
        if not requested <= departure < arrival:
            raise ValueError(
                "Journey times must be ordered from the requested departure"
            )
        if self.elapsed_seconds != ceil((arrival - requested).total_seconds()):
            raise ValueError(
                "Elapsed time must match the requested departure and arrival"
            )
        if all(mode == "WALK" for mode in self.modes):
            raise ValueError("A scheduled journey requires a transit leg")
        return self


class CommuteNoPlan(_CommuteModel):
    status: Literal[
        "outside_service",
        "outside_graph",
        "location_not_found",
        "no_stop_access",
        "walking_preferred",
        "booking_required",
        "outside_search_window",
        "no_transit",
    ]
    later_connection_found: Literal[True] | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def check_later_connection(self) -> "CommuteNoPlan":
        if self.later_connection_found and self.status != "outside_search_window":
            raise ValueError("A later connection belongs to an outside-window result")
        return self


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
