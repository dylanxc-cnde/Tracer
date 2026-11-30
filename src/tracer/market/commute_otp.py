import json
import os
from collections.abc import Iterator
from datetime import UTC, datetime
from http.client import HTTPConnection, HTTPException
from math import ceil
from pathlib import Path
from socket import SHUT_RDWR, socket
from threading import Timer
from time import monotonic
from typing import Annotated, Literal
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from .commute_models import (
    CommuteMode,
    CommuteNoPlan,
    CommutePlanned,
    CommuteProvider,
    CommuteProviderUnavailable,
    CommuteResult,
    CommuteSource,
)


_PATH = "/otp/gtfs/v1"
_BERLIN = ZoneInfo("Europe/Berlin")
_MAX_BYTES = 256 * 1024
_REQUEST_TIMEOUT = 3.0
_QUERY = """
query TracerCommute(
  $originStopId: String!,
  $latitude: CoordinateValue!, $longitude: CoordinateValue!,
  $departure: OffsetDateTime!
) {
  planConnection(
    first: 5,
    origin: {location: {stopLocation: {stopLocationId: $originStopId}}},
    destination: {location: {coordinate: {latitude: $latitude, longitude: $longitude}}},
    dateTime: {earliestDeparture: $departure},
    searchWindow: "PT2H",
    modes: {
      transitOnly: true,
      transit: {
        access: [WALK], egress: [WALK], transfer: [WALK],
        transit: [
          {mode: BUS}, {mode: CABLE_CAR}, {mode: COACH}, {mode: FERRY},
          {mode: FUNICULAR}, {mode: GONDOLA}, {mode: MONORAIL}, {mode: RAIL},
          {mode: SUBWAY}, {mode: TRAM}, {mode: TROLLEYBUS}
        ]
      }
    },
    preferences: {
      transit: {timetable: {excludeRealTimeUpdates: true, includePlannedCancellations: false}}
    }
  ) {
    edges {
      node {
        start end
        legs {
          mode pickupType dropoffType interlineWithPreviousLeg
          pickupBookingInfo { __typename }
          dropOffBookingInfo { __typename }
        }
      }
    }
    routingErrors { code }
  }
}
"""


class _Manifest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)

    schema_version: Literal[1]
    otp_url: Annotated[
        str,
        Field(pattern=r"^http://(?:127\.0\.0\.1|\[::1\]):[0-9]{1,5}/otp/gtfs/v1$"),
    ]
    source: CommuteSource

    @field_validator("otp_url")
    @classmethod
    def check_port(cls, value: str) -> str:
        if not urlsplit(value).port:
            raise ValueError("Use a nonzero local OTP port")
        return value


_PickupDropoffType = Literal[
    "SCHEDULED", "NONE", "CALL_AGENCY", "COORDINATE_WITH_DRIVER"
]


class _BookingInfo(BaseModel):
    type_name: Literal["BookingInfo"] = Field(alias="__typename")


class _Leg(BaseModel):
    mode: CommuteMode
    interline_with_previous: bool | None = Field(alias="interlineWithPreviousLeg")
    pickup_type: _PickupDropoffType | None = Field(alias="pickupType")
    dropoff_type: _PickupDropoffType | None = Field(alias="dropoffType")
    pickup_booking_info: _BookingInfo | None = Field(alias="pickupBookingInfo")
    dropoff_booking_info: _BookingInfo | None = Field(alias="dropOffBookingInfo")


class _Itinerary(BaseModel):
    start: AwareDatetime
    end: AwareDatetime
    legs: Annotated[tuple[_Leg, ...], Field(min_length=1)]

    @model_validator(mode="after")
    def require_transit_rules(self) -> "_Itinerary":
        previous = None
        for leg in self.legs:
            if leg.mode != "WALK" and leg.interline_with_previous is None:
                raise ValueError("Transit legs require a known interline flag")
            if leg.interline_with_previous and (
                previous is None or "WALK" in (previous.mode, leg.mode)
            ):
                raise ValueError("Interlining requires adjacent transit legs")
            previous = leg
        if any(rule is None for rule, _ in self.boarding_and_alighting_rules()):
            raise ValueError("Transit requires known boarding and alighting rules")
        return self

    def boarding_and_alighting_rules(
        self,
    ) -> Iterator[tuple[_PickupDropoffType | None, _BookingInfo | None]]:
        for index, leg in enumerate(self.legs):
            if leg.mode == "WALK":
                continue
            # Staying on the same vehicle skips both sides of the leg boundary.
            if not leg.interline_with_previous:
                yield leg.pickup_type, leg.pickup_booking_info
            next_index = index + 1
            if (
                next_index == len(self.legs)
                or not self.legs[next_index].interline_with_previous
            ):
                yield leg.dropoff_type, leg.dropoff_booking_info


class _Edge(BaseModel):
    node: _Itinerary


class _RoutingError(BaseModel):
    code: Literal[
        "LOCATION_NOT_FOUND",
        "NO_DIRECT_MODE_CONNECTION",
        "NO_STOPS_IN_RANGE",
        "NO_TRANSIT_CONNECTION",
        "NO_TRANSIT_CONNECTION_IN_SEARCH_WINDOW",
        "OUTSIDE_BOUNDS",
        "OUTSIDE_SERVICE_PERIOD",
        "WALKING_BETTER_THAN_TRANSIT",
    ]


class _Plan(BaseModel):
    edges: Annotated[tuple[_Edge, ...], Field(max_length=5)]
    routingErrors: tuple[_RoutingError, ...]


class _Data(BaseModel):
    planConnection: _Plan


class _Payload(BaseModel):
    data: _Data | None = None
    errors: list[object] | None = None


def _interrupt_exchange(peer: socket) -> None:
    try:
        peer.shutdown(SHUT_RDWR)
    except OSError:
        pass


class _OtpCommuteProvider:
    def __init__(self, source: CommuteSource, host: str, port: int):
        self.source = source
        self._host = host
        self._port = port

    def _read_plan(self, variables: dict[str, str | float]) -> _Plan:
        deadline = monotonic() + _REQUEST_TIMEOUT
        connection = HTTPConnection(self._host, self._port, timeout=_REQUEST_TIMEOUT)
        watchdog = None
        try:
            connection.connect()
            remaining = deadline - monotonic()
            if remaining <= 0 or connection.sock is None:
                raise CommuteProviderUnavailable()
            # Socket inactivity timeouts restart on every received chunk.
            watchdog = Timer(remaining, _interrupt_exchange, args=(connection.sock,))
            watchdog.daemon = True
            watchdog.start()
            connection.request(
                "POST",
                _PATH,
                body=json.dumps({"query": _QUERY, "variables": variables}),
                headers={
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                    "Connection": "close",
                },
            )
            with connection.getresponse() as response:
                if response.status != 200:
                    raise CommuteProviderUnavailable()
                body = response.read(_MAX_BYTES + 1)
                if len(body) > _MAX_BYTES or monotonic() >= deadline:
                    raise CommuteProviderUnavailable()
                payload = _Payload.model_validate_json(body, strict=True)
        except (HTTPException, OSError, ValueError):
            raise CommuteProviderUnavailable() from None
        finally:
            if watchdog is not None:
                watchdog.cancel()
            connection.close()
        if monotonic() >= deadline or payload.errors or payload.data is None:
            raise CommuteProviderUnavailable()
        return payload.data.planConnection

    def plan(
        self,
        *,
        origin_stop_id: str,
        latitude: float,
        longitude: float,
        departure: datetime,
    ) -> CommuteResult:
        requested_departure = departure.astimezone(_BERLIN)
        if (
            not self.source.service_start
            <= requested_departure.date()
            <= self.source.service_end
        ):
            return CommuteNoPlan(status="outside_service")
        plan = self._read_plan(
            {
                "originStopId": origin_stop_id,
                "latitude": latitude,
                "longitude": longitude,
                "departure": requested_departure.isoformat(),
            }
        )
        codes = {error.code for error in plan.routingErrors}
        if "OUTSIDE_SERVICE_PERIOD" in codes:
            return CommuteNoPlan(status="outside_service")
        if "OUTSIDE_BOUNDS" in codes:
            return CommuteNoPlan(status="outside_graph")
        if "LOCATION_NOT_FOUND" in codes:
            return CommuteNoPlan(status="location_not_found")

        requested_instant = requested_departure.astimezone(UTC)
        estimates = []
        booking_required = False
        for edge in plan.edges:
            itinerary = edge.node
            access_rules = tuple(itinerary.boarding_and_alighting_rules())
            if not access_rules:
                continue
            start = itinerary.start.astimezone(UTC)
            end = itinerary.end.astimezone(UTC)
            if not requested_instant <= start < end:
                raise CommuteProviderUnavailable()
            if any(rule == "NONE" for rule, _ in access_rules):
                continue
            if any(
                rule != "SCHEDULED" or booking is not None
                for rule, booking in access_rules
            ):
                booking_required = True
                continue
            estimates.append(
                CommutePlanned(
                    requested_at=requested_departure,
                    departure_at=start.astimezone(_BERLIN),
                    arrival_at=end.astimezone(_BERLIN),
                    elapsed_seconds=ceil((end - requested_instant).total_seconds()),
                    modes=tuple(leg.mode for leg in itinerary.legs),
                )
            )
        if estimates:
            return min(
                estimates, key=lambda estimate: estimate.arrival_at.astimezone(UTC)
            )
        if booking_required:
            return CommuteNoPlan(status="booking_required")
        if "NO_STOPS_IN_RANGE" in codes:
            return CommuteNoPlan(status="no_stop_access")
        if "WALKING_BETTER_THAN_TRANSIT" in codes:
            return CommuteNoPlan(status="walking_preferred")
        if "NO_TRANSIT_CONNECTION_IN_SEARCH_WINDOW" in codes:
            return CommuteNoPlan(status="outside_search_window")
        return CommuteNoPlan(status="no_transit")


def create_otp_commute_provider_from_env() -> CommuteProvider | None:
    config_path = os.environ.get("TRACER_COMMUTE_CONFIG")
    if config_path is None:
        return None
    try:
        path = Path(config_path)
        if not path.is_file():
            raise ValueError()
        with path.open("rb") as manifest:
            payload = manifest.read(_MAX_BYTES + 1)
        if len(payload) > _MAX_BYTES:
            raise ValueError()
        config = _Manifest.model_validate_json(payload)
    except (OSError, ValueError):
        raise ValueError("Invalid local commute configuration.") from None
    url = urlsplit(config.otp_url)
    assert url.hostname is not None and url.port is not None
    return _OtpCommuteProvider(config.source, url.hostname, url.port)
