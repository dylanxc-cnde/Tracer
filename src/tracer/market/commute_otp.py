import json
import os
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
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
_MAX_PLAN_PAGES = 5
_DEPARTURE_WINDOW = timedelta(hours=2)
_QUERY = """
query TracerCommute(
  $originStopId: String!,
  $latitude: CoordinateValue!, $longitude: CoordinateValue!,
  $departure: OffsetDateTime!, $after: String
) {
  planConnection(
    first: 5,
    after: $after,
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
    searchDateTime
    pageInfo { hasNextPage endCursor }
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


class _PageInfo(BaseModel):
    has_next_page: bool = Field(alias="hasNextPage")
    end_cursor: str | None = Field(default=None, alias="endCursor", max_length=4096)


class _Plan(BaseModel):
    edges: Annotated[tuple[_Edge, ...], Field(max_length=5)]
    routingErrors: tuple[_RoutingError, ...]
    page_info: _PageInfo = Field(alias="pageInfo")
    search_datetime: AwareDatetime | None = Field(default=None, alias="searchDateTime")


class _Data(BaseModel):
    planConnection: _Plan


class _Payload(BaseModel):
    data: _Data | None = None
    errors: list[object] | None = None


@dataclass
class _PageOptions:
    ordinary: list[CommutePlanned]
    booking_required: bool = False
    later_transit: bool = False


def _page_options(
    page: _Plan, requested_departure: datetime, requested_instant: datetime, window_end: datetime,
) -> _PageOptions:
    options = _PageOptions(ordinary=[])
    for edge in page.edges:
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
        requires_booking = any(rule != "SCHEDULED" or booking is not None for rule, booking in access_rules)
        if start >= window_end:
            options.later_transit |= not requires_booking
            continue
        if requires_booking:
            options.booking_required = True
            continue
        options.ordinary.append(
            CommutePlanned(
                requested_at=requested_departure,
                departure_at=start.astimezone(_BERLIN),
                arrival_at=end.astimezone(_BERLIN),
                elapsed_seconds=ceil((end - requested_instant).total_seconds()),
                modes=tuple(leg.mode for leg in itinerary.legs),
            )
        )
    return options


def _original_window_outcome(codes: set[str]) -> CommuteNoPlan | None:
    if "NO_STOPS_IN_RANGE" in codes:
        return CommuteNoPlan(status="no_stop_access")
    if "WALKING_BETTER_THAN_TRANSIT" in codes:
        return CommuteNoPlan(status="walking_preferred")
    if "NO_TRANSIT_CONNECTION_IN_SEARCH_WINDOW" in codes:
        return CommuteNoPlan(status="outside_search_window")
    return None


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

    def _read_plan(self, variables: dict[str, str | float], deadline: float) -> _Plan:
        remaining = deadline - monotonic()
        if remaining <= 0:
            raise CommuteProviderUnavailable()
        connection = HTTPConnection(self._host, self._port, timeout=remaining)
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

    def _plan_pages(
        self, variables: dict[str, str | float], deadline: float,
    ) -> Iterator[_Plan]:
        cursors: set[str] = set()
        for _ in range(_MAX_PLAN_PAGES):
            page = self._read_plan(variables, deadline)
            yield page
            if not page.page_info.has_next_page:
                return
            cursor = page.page_info.end_cursor
            if not cursor or not cursor.strip() or cursor in cursors:
                raise CommuteProviderUnavailable()
            cursors.add(cursor)
            variables = {**variables, "after": cursor}
        raise CommuteProviderUnavailable()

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
        deadline = monotonic() + _REQUEST_TIMEOUT
        pages = self._plan_pages(
            {
                "originStopId": origin_stop_id,
                "latitude": latitude,
                "longitude": longitude,
                "departure": requested_departure.isoformat(),
            },
            deadline,
        )
        requested_instant = requested_departure.astimezone(UTC)
        window_end = requested_instant + _DEPARTURE_WINDOW
        codes: set[str] = set()
        booking_required = False
        later_transit = False
        while True:
            try:
                page = next(pages, None)
            except CommuteProviderUnavailable:
                # An optional look-ahead may fail after OTP already answered the
                # original window. A partial list of booked trips proves less.
                original = _original_window_outcome(codes)
                if original is None or booking_required:
                    raise
                return CommuteNoPlan(status="outside_search_window", later_connection_found=True) if later_transit else original
            if page is None:
                break
            # OTP advances its search and can change the window on each cursor.
            past_window = (
                page.search_datetime is not None
                and page.search_datetime.astimezone(UTC) >= window_end
            )
            if not past_window:
                codes.update(error.code for error in page.routingErrors)
                if "OUTSIDE_SERVICE_PERIOD" in codes:
                    return CommuteNoPlan(status="outside_service")
                if "OUTSIDE_BOUNDS" in codes:
                    return CommuteNoPlan(status="outside_graph")
                if "LOCATION_NOT_FOUND" in codes:
                    return CommuteNoPlan(status="location_not_found")
            options = _page_options(page, requested_departure, requested_instant, window_end)
            if monotonic() >= deadline:
                raise CommuteProviderUnavailable()
            later_transit = later_transit or options.later_transit
            if past_window:
                if options.ordinary or options.booking_required:
                    raise CommuteProviderUnavailable()
                break
            if options.ordinary:
                return min(
                    options.ordinary, key=lambda estimate: estimate.arrival_at.astimezone(UTC)
                )
            booking_required = booking_required or options.booking_required
        if booking_required:
            return CommuteNoPlan(status="booking_required")
        if later_transit:
            return CommuteNoPlan(status="outside_search_window", later_connection_found=True)
        return _original_window_outcome(codes) or CommuteNoPlan(status="no_transit")


def create_otp_commute_provider_from_env() -> CommuteProvider | None:
    config_path = os.environ.get("TRACER_COMMUTE_CONFIG")
    if config_path is None:
        return None
    return load_otp_commute_provider(Path(config_path))


def load_otp_commute_provider(path: Path) -> CommuteProvider:
    try:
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
