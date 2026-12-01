import json
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from time import monotonic, sleep

import pytest
from pydantic import ValidationError

from tracer.market.commute_models import CommutePlanned, CommuteProviderUnavailable
from tracer.market.commute_otp import create_otp_commute_provider_from_env


def _manifest(url):
    timetable = {
        "name": "Synthetic timetable",
        "url": "https://example.test/timetable",
        "license_url": "https://example.test/license",
        "attribution": "Synthetic fixtures",
        "released_on": "2026-11-29",
    }
    return {
        "schema_version": 1,
        "otp_url": url,
        "source": {
            "id": "synthetic-winter",
            "service_start": "2026-11-29",
            "service_end": "2026-12-12",
            "stations": [{"id": "1:demo-origin", "label": "Synthetic station"}],
            "timetable": timetable,
            "street_graph": {**timetable, "name": "Synthetic street network"},
        },
    }


def _provider(tmp_path, monkeypatch, manifest):
    path = tmp_path / "commute.json"
    path.write_text(json.dumps(manifest), encoding="utf-8")
    monkeypatch.setenv("TRACER_COMMUTE_CONFIG", str(path))
    return create_otp_commute_provider_from_env()


def _edge(start, end, *modes):
    legs = [
        {
            "mode": mode,
            "interlineWithPreviousLeg": False,
            "pickupType": "SCHEDULED",
            "dropoffType": "SCHEDULED",
            "pickupBookingInfo": None,
            "dropOffBookingInfo": None,
        }
        for mode in modes
    ]
    return {"node": {"start": start, "end": end, "legs": legs}}


def _response(edges=(), errors=(), *, next_cursor=None):
    return {
        "data": {
            "planConnection": {
                "edges": list(edges),
                "pageInfo": {
                    "hasNextPage": next_cursor is not None,
                    "endCursor": next_cursor,
                },
                "routingErrors": [{"code": code} for code in errors],
            }
        }
    }


@pytest.fixture
def otp_server():
    requests = []
    reply = {"status": 200, "document": _response()}

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            requests.append((self.path, request))
            cursor = request["variables"].get("after")
            if "pages" in reply:
                body = reply["pages"].get(cursor)
                if body is None:
                    self.send_error(502)
                    return
            else:
                body = reply["document"]
            if delay := reply.get("page_delays", {}).get(cursor):
                sleep(delay)
            self.send_response(reply["status"])
            if "redirect" in reply:
                self.send_header("Location", reply["redirect"])
            if not isinstance(body, bytes):
                body = json.dumps(body).encode()
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Content-Type", "application/json")
            try:
                if reply.get("slow_stage") == "headers":
                    self.flush_headers()
                    for _ in range(8):
                        sleep(0.14)
                        self.wfile.write(b"X-Synthetic-Header: slow\r\n")
                    self.wfile.write(b"\r\n")
                else:
                    self.end_headers()
                if reply.get("slow_stage") == "body":
                    for offset in range(8):
                        sleep(0.14)
                        self.wfile.write(body[offset : offset + 1])
                    body = body[8:]
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def do_GET(self):
            requests.append((self.path, None))
            self.send_error(404)

        def log_message(self, *_args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        server.daemon_threads = False
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        try:
            origin = f"http://127.0.0.1:{server.server_port}"
            yield origin, reply, requests
        finally:
            server.shutdown()
            thread.join(timeout=1)


def test_provider_is_explicitly_optional(monkeypatch):
    monkeypatch.delenv("TRACER_COMMUTE_CONFIG", raising=False)
    assert create_otp_commute_provider_from_env() is None


@pytest.mark.parametrize(
    "origin",
    [
        "https://127.0.0.1:4490/otp/gtfs/v1",
        "http://localhost:4490/otp/gtfs/v1",
        "http://127.0.0.1.example.test:4490/otp/gtfs/v1",
        "http://127.0.0.1:0/otp/gtfs/v1",
        "http://127.0.0.1:99999/otp/gtfs/v1",
        "http://127.0.0.1:4490/otp/gtfs/v1/elsewhere",
        "http://127.0.0.1:4490/otp/gtfs/v1?extra",
    ],
)
def test_manifest_rejects_any_other_route(tmp_path, monkeypatch, origin):
    with pytest.raises(ValueError, match="local commute configuration"):
        _provider(tmp_path, monkeypatch, _manifest(origin))


@pytest.mark.parametrize(
    "violation", ["inverted-coverage", "duplicate-stop", "missing-license"]
)
def test_manifest_requires_distinct_verified_station_and_source_fields(
    tmp_path, monkeypatch, violation
):
    manifest = _manifest("http://127.0.0.1:4490/otp/gtfs/v1")
    source = manifest["source"]
    if violation == "inverted-coverage":
        source["service_end"] = "2026-11-28"
    elif violation == "duplicate-stop":
        source["stations"] *= 2
    else:
        del source["street_graph"]["license_url"]
    with pytest.raises(ValueError, match="local commute configuration"):
        _provider(tmp_path, monkeypatch, manifest)


def test_route_uses_exact_stop_and_dated_schedule_and_includes_waiting(
    tmp_path, monkeypatch, otp_server
):
    origin, reply, requests = otp_server
    reply["document"] = _response(
        [
            _edge("2026-12-01T09:02:00+01:00", "2026-12-01T09:23:00+01:00", "BUS"),
            _edge(
                "2026-12-01T09:05:00+01:00", "2026-12-01T09:14:00+01:00", "BUS", "WALK"
            ),
        ]
    )
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    estimate = provider.plan(
        origin_stop_id="1:demo-origin",
        latitude=52.54,
        longitude=13.40,
        departure=datetime.fromisoformat("2026-12-01T09:00:00+01:00"),
    )
    assert provider.source.timetable.name == "Synthetic timetable"
    assert estimate.model_dump(mode="json") == {
        "status": "planned",
        "requested_at": "2026-12-01T09:00:00+01:00",
        "departure_at": "2026-12-01T09:05:00+01:00",
        "arrival_at": "2026-12-01T09:14:00+01:00",
        "elapsed_seconds": 840,
        "modes": ["BUS", "WALK"],
    }
    [(path, request)] = requests
    assert path == "/otp/gtfs/v1"
    assert request["variables"] == {
        "originStopId": "1:demo-origin",
        "latitude": 52.54,
        "longitude": 13.40,
        "departure": "2026-12-01T09:00:00+01:00",
    }
    assert "stopLocationId: $originStopId" in request["query"]
    assert "$latitude: CoordinateValue!" in request["query"]
    assert "$longitude: CoordinateValue!" in request["query"]
    assert "latitude: $latitude, longitude: $longitude" in request["query"]
    assert "excludeRealTimeUpdates: true" in request["query"]
    assert "transitOnly: true" in request["query"]
    assert "pickupType" in request["query"]
    assert "interlineWithPreviousLeg" in request["query"]
    assert "dropoffType" in request["query"]
    assert "pickupBookingInfo { __typename }" in request["query"]
    assert "dropOffBookingInfo { __typename }" in request["query"]


def _plan_winter_commute(provider):
    return provider.plan(
        origin_stop_id="1:demo-origin",
        latitude=52.54,
        longitude=13.40,
        departure=datetime.fromisoformat("2026-12-01T09:00:00+01:00"),
    )


def _booking_page(*, next_cursor=None):
    arranged = [
        _edge(
            f"2026-12-01T09:{minute:02d}:00+01:00",
            f"2026-12-01T09:{minute + 10:02d}:00+01:00",
            "BUS",
        )
        for minute in range(5)
    ]
    for edge in arranged:
        edge["node"]["legs"][0]["pickupType"] = "CALL_AGENCY"
    return _response(arranged, next_cursor=next_cursor)


def test_otp_finds_the_sixth_ordinary_transit_option_through_the_cursor(
    tmp_path, monkeypatch, otp_server
):
    origin, reply, requests = otp_server
    reply["pages"] = {
        None: _booking_page(next_cursor="after-page+1/="),
        "after-page+1/=": _response(
            [
                _edge(
                    "2026-12-01T09:18:00+01:00",
                    "2026-12-01T09:28:00+01:00",
                    "RAIL",
                    "WALK",
                )
            ],
            next_cursor="not-needed",
        ),
    }
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    assert _plan_winter_commute(provider).model_dump(mode="json") == {
        "status": "planned",
        "requested_at": "2026-12-01T09:00:00+01:00",
        "departure_at": "2026-12-01T09:18:00+01:00",
        "arrival_at": "2026-12-01T09:28:00+01:00",
        "elapsed_seconds": 1680,
        "modes": ["RAIL", "WALK"],
    }
    [(first_path, first), (second_path, second)] = requests
    assert first_path == second_path == "/otp/gtfs/v1"
    assert first["query"] == second["query"]
    assert all(
        fragment in first["query"]
        for fragment in (
            "first: 5",
            'searchWindow: "PT2H"',
            "after: $after",
            "pageInfo",
        )
    )
    assert "after" not in first["variables"]
    assert second["variables"] == {**first["variables"], "after": "after-page+1/="}


def test_otp_reports_booking_only_after_a_terminal_page(
    tmp_path, monkeypatch, otp_server
):
    origin, reply, requests = otp_server
    terminal = _response()
    terminal["data"]["planConnection"]["pageInfo"]["endCursor"] = "terminal-end"
    reply["pages"] = {
        None: _booking_page(next_cursor="first"),
        "first": _booking_page(next_cursor="second"),
        "second": terminal,
    }
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    assert _plan_winter_commute(provider).model_dump() == {"status": "booking_required"}
    assert [request["variables"].get("after") for _, request in requests] == [
        None,
        "first",
        "second",
    ]


@pytest.mark.parametrize(
    ("page_info", "count"),
    [
        (None, 2),
        ({"hasNextPage": True}, 2),
        ({"hasNextPage": True, "endCursor": None}, 2),
        ({"hasNextPage": True, "endCursor": ""}, 2),
        ({"hasNextPage": "true", "endCursor": "second"}, 2),
        ({"hasNextPage": True, "endCursor": "first"}, 2),
        ({"hasNextPage": True, "endCursor": "second"}, 3),
    ],
    ids=[
        "missing-page-info",
        "missing-cursor",
        "null-cursor",
        "empty-cursor",
        "bad-flag",
        "repeat",
        "cycle",
    ],
)
def test_otp_cannot_report_booking_only_from_invalid_pagination(
    tmp_path, monkeypatch, otp_server, page_info, count
):
    origin, reply, requests = otp_server
    broken = _booking_page()
    plan = broken["data"]["planConnection"]
    if page_info is None:
        del plan["pageInfo"]
    else:
        plan["pageInfo"] = page_info
    reply["pages"] = {
        None: _booking_page(next_cursor="first"),
        "first": broken,
        "second": _booking_page(next_cursor="first"),
    }
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    with pytest.raises(CommuteProviderUnavailable):
        _plan_winter_commute(provider)
    assert len(requests) == count


def test_otp_requires_exhaustion_within_the_page_bound(
    tmp_path, monkeypatch, otp_server
):
    origin, reply, requests = otp_server
    reply["pages"] = {
        cursor: _booking_page(next_cursor=f"page-{index + 1}")
        for index, cursor in enumerate([None, "page-1", "page-2", "page-3", "page-4"])
    }
    reply["pages"]["page-5"] = _booking_page()
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    with pytest.raises(CommuteProviderUnavailable):
        _plan_winter_commute(provider)
    assert [request["variables"].get("after") for _, request in requests] == [
        None,
        "page-1",
        "page-2",
        "page-3",
        "page-4",
    ]


@pytest.mark.parametrize(
    ("departure", "expected"),
    [
        ("10:59:59", "planned"),
        ("11:00:00", "booking_required"),
        ("11:00:01", "booking_required"),
    ],
)
def test_otp_pages_keep_the_original_two_hour_departure_cutoff(
    tmp_path, monkeypatch, otp_server, departure, expected
):
    origin, reply, requests = otp_server
    reply["pages"] = {
        None: _booking_page(next_cursor="first"),
        "first": _response(
            [
                _edge(
                    f"2026-12-01T{departure}+01:00", "2026-12-01T11:20:00+01:00", "RAIL"
                )
            ]
        ),
    }
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    result = _plan_winter_commute(provider)
    assert result.status == expected
    if expected == "planned":
        assert result.elapsed_seconds == 8400
    assert len(requests) == 2
    assert {request["variables"]["departure"] for _, request in requests} == {
        "2026-12-01T09:00:00+01:00"
    }


@pytest.mark.parametrize(
    ("late_connection", "outcome"),
    [(True, "outside_search_window"), (False, "no_stop_access")],
    ids=["verified-late-connection", "empty-late-page"],
)
def test_otp_requires_evidence_to_report_a_connection_outside_the_original_window(
    tmp_path, monkeypatch, otp_server, late_connection, outcome
):
    origin, reply, requests = otp_server
    edges = (
        [_edge("2026-12-01T11:00:01+01:00", "2026-12-01T11:20:00+01:00", "RAIL")]
        if late_connection
        else []
    )
    late = _response(
        edges,
        ["OUTSIDE_SERVICE_PERIOD"],
        next_cursor="later-still",
    )
    late["data"]["planConnection"]["searchDateTime"] = "2026-12-01T11:00:00+01:00"
    reply["pages"] = {
        None: _response(errors=["NO_STOPS_IN_RANGE"], next_cursor="first"),
        "first": late,
    }
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    expected = {"status": outcome}
    if late_connection:
        expected["later_connection_found"] = True
    assert _plan_winter_commute(provider).model_dump() == expected
    assert len(requests) == 2


@pytest.mark.parametrize(
    ("code", "outcome"),
    [
        ("NO_STOPS_IN_RANGE", "no_stop_access"),
        ("NO_TRANSIT_CONNECTION_IN_SEARCH_WINDOW", "outside_search_window"),
    ],
)
def test_otp_later_request_failure_retains_a_known_original_window(
    tmp_path, monkeypatch, otp_server, code, outcome
):
    origin, reply, requests = otp_server
    reply["pages"] = {None: _response(errors=[code], next_cursor="later")}
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    assert _plan_winter_commute(provider).model_dump() == {"status": outcome}
    assert [request["variables"].get("after") for _, request in requests] == [None, "later"]


def test_otp_cursor_pages_share_one_absolute_response_budget(
    tmp_path, monkeypatch, otp_server
):
    origin, reply, requests = otp_server
    reply["pages"] = {
        None: _booking_page(next_cursor="first"),
        "first": _response(
            [_edge("2026-12-01T09:18:00+01:00", "2026-12-01T09:28:00+01:00", "RAIL")]
        ),
    }
    reply["page_delays"] = {None: 0.30, "first": 0.30}
    monkeypatch.setattr("tracer.market.commute_otp._REQUEST_TIMEOUT", 0.50)
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    with pytest.raises(CommuteProviderUnavailable):
        _plan_winter_commute(provider)
    assert [request["variables"].get("after") for _, request in requests] == [
        None,
        "first",
    ]


@pytest.mark.parametrize(
    ("field", "rule"),
    [
        ("pickupType", "CALL_AGENCY"),
        ("pickupType", "COORDINATE_WITH_DRIVER"),
        ("dropoffType", "CALL_AGENCY"),
        ("dropoffType", "COORDINATE_WITH_DRIVER"),
        ("pickupBookingInfo", {"__typename": "BookingInfo"}),
        ("dropOffBookingInfo", {"__typename": "BookingInfo"}),
    ],
)
@pytest.mark.parametrize(
    "ordinary_available", [True, False], ids=["mixed", "booking-only"]
)
def test_booking_rules_distinguish_ordinary_and_arranged_transit(
    tmp_path, monkeypatch, otp_server, field, rule, ordinary_available
):
    origin, reply, _ = otp_server
    arranged = _edge(
        "2026-12-01T09:00:00+01:00", "2026-12-01T09:08:00+01:00", "WALK", "BUS"
    )
    arranged["node"]["legs"][1][field] = rule
    walking = _edge("2026-12-01T09:00:00+01:00", "2026-12-01T09:54:00+01:00", "WALK")
    walking["node"]["legs"][0].update(pickupType=None, dropoffType=None)
    ordinary = _edge(
        "2026-12-01T09:05:00+01:00", "2026-12-01T09:14:00+01:00", "RAIL", "WALK"
    )
    reply["document"] = _response(
        [arranged, walking, ordinary] if ordinary_available else [arranged, walking]
    )
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    estimate = _plan_winter_commute(provider)
    if ordinary_available:
        assert estimate.status == "planned"
        assert estimate.elapsed_seconds == 840
        assert estimate.modes == ("RAIL", "WALK")
    else:
        assert estimate.model_dump() == {"status": "booking_required"}


@pytest.mark.parametrize("impermissible", ["pickupType", "dropoffType"])
def test_no_boarding_or_alighting_cannot_count_as_a_booking_option(
    tmp_path, monkeypatch, otp_server, impermissible
):
    origin, reply, _ = otp_server
    impossible = _edge(
        "2026-12-01T09:00:00+01:00", "2026-12-01T09:08:00+01:00", "BUS", "RAIL"
    )
    impossible["node"]["legs"][0][impermissible] = "NONE"
    impossible["node"]["legs"][1]["pickupType"] = "CALL_AGENCY"
    reply["document"] = _response([impossible])
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    assert _plan_winter_commute(provider).model_dump() == {"status": "no_transit"}


def test_interlined_through_service_ignores_intermediate_boarding_and_alighting(
    tmp_path, monkeypatch, otp_server
):
    origin, reply, _ = otp_server
    through = _edge(
        "2026-12-01T09:00:00+01:00",
        "2026-12-01T09:08:00+01:00",
        "WALK",
        "BUS",
        "BUS",
        "BUS",
        "WALK",
    )
    legs = through["node"]["legs"]
    legs[1].update(dropoffType="NONE", dropOffBookingInfo={"__typename": "BookingInfo"})
    legs[2].update(
        interlineWithPreviousLeg=True, pickupType="CALL_AGENCY", dropoffType=None
    )
    legs[3].update(interlineWithPreviousLeg=True, pickupType="NONE")
    slower = _edge("2026-12-01T09:05:00+01:00", "2026-12-01T09:14:00+01:00", "RAIL")
    reply["document"] = _response([through, slower])
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    result = _plan_winter_commute(provider)
    assert result.status == "planned"
    assert result.elapsed_seconds == 480
    assert result.modes == ("WALK", "BUS", "BUS", "BUS", "WALK")


@pytest.mark.parametrize(
    ("index", "field", "rule", "outcome"),
    [
        (1, "pickupType", "NONE", "no_transit"),
        (1, "pickupType", "CALL_AGENCY", "booking_required"),
        (1, "pickupBookingInfo", {"__typename": "BookingInfo"}, "booking_required"),
        (2, "dropoffType", "NONE", "no_transit"),
        (2, "dropoffType", "COORDINATE_WITH_DRIVER", "booking_required"),
        (2, "dropOffBookingInfo", {"__typename": "BookingInfo"}, "booking_required"),
    ],
)
def test_interlined_through_service_still_checks_first_boarding_and_final_alighting(
    tmp_path, monkeypatch, otp_server, index, field, rule, outcome
):
    origin, reply, _ = otp_server
    through = _edge(
        "2026-12-01T09:00:00+01:00",
        "2026-12-01T09:08:00+01:00",
        "WALK",
        "RAIL",
        "RAIL",
        "WALK",
    )
    legs = through["node"]["legs"]
    legs[1]["dropoffType"] = "NONE"
    legs[2].update(interlineWithPreviousLeg=True, pickupType="CALL_AGENCY")
    legs[index][field] = rule
    reply["document"] = _response([through])
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    assert _plan_winter_commute(provider).model_dump() == {"status": outcome}


@pytest.mark.parametrize(
    "walk_between", [False, True], ids=["direct-reboard", "walking-transfer"]
)
@pytest.mark.parametrize(
    "no_alighting", [False, True], ids=["call-agency", "no-alighting"]
)
def test_actual_transfers_still_require_alighting_and_boarding(
    tmp_path, monkeypatch, otp_server, walk_between, no_alighting
):
    origin, reply, _ = otp_server
    modes = ("BUS", "WALK", "BUS") if walk_between else ("BUS", "BUS")
    transfer = _edge("2026-12-01T09:00:00+01:00", "2026-12-01T09:08:00+01:00", *modes)
    legs = transfer["node"]["legs"]
    if no_alighting:
        legs[0]["dropoffType"] = "NONE"
    legs[-1]["pickupType"] = "CALL_AGENCY"
    reply["document"] = _response([transfer])
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    assert _plan_winter_commute(provider).model_dump() == {
        "status": "no_transit" if no_alighting else "booking_required"
    }


@pytest.mark.parametrize(
    ("modes", "index", "flag"),
    [
        (("BUS",), 0, True),
        (("WALK", "BUS"), 1, True),
        (("BUS", "WALK"), 1, True),
        (("BUS", "BUS"), 1, None),
        (("BUS", "BUS"), 1, "true"),
    ],
)
def test_invalid_interline_metadata_cannot_certify_transit(
    tmp_path, monkeypatch, otp_server, modes, index, flag
):
    origin, reply, _ = otp_server
    invalid = _edge("2026-12-01T09:00:00+01:00", "2026-12-01T09:08:00+01:00", *modes)
    invalid["node"]["legs"][index]["interlineWithPreviousLeg"] = flag
    reply["document"] = _response([invalid])
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    with pytest.raises(CommuteProviderUnavailable):
        _plan_winter_commute(provider)


@pytest.mark.parametrize(
    "field",
    [
        "pickupType",
        "dropoffType",
        "pickupBookingInfo",
        "dropOffBookingInfo",
        "interlineWithPreviousLeg",
    ],
)
def test_missing_booking_metadata_is_not_assumed_ordinary(
    tmp_path, monkeypatch, otp_server, field
):
    origin, reply, _ = otp_server
    incomplete = _edge("2026-12-01T09:00:00+01:00", "2026-12-01T09:08:00+01:00", "BUS")
    del incomplete["node"]["legs"][0][field]
    reply["document"] = _response([incomplete])
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    with pytest.raises(CommuteProviderUnavailable):
        _plan_winter_commute(provider)


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("pickupType", None),
        ("dropoffType", None),
        ("pickupType", "UNKNOWN"),
        ("pickupBookingInfo", {}),
        ("dropOffBookingInfo", {"__typename": "UnexpectedType"}),
    ],
)
def test_invalid_boarding_metadata_cannot_certify_transit(
    tmp_path, monkeypatch, otp_server, field, value
):
    origin, reply, _ = otp_server
    incomplete = _edge("2026-12-01T09:00:00+01:00", "2026-12-01T09:08:00+01:00", "RAIL")
    incomplete["node"]["legs"][0][field] = value
    reply["document"] = _response([incomplete])
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    with pytest.raises(CommuteProviderUnavailable):
        _plan_winter_commute(provider)


def test_arranged_itinerary_must_have_valid_times_before_reporting_booking(
    tmp_path, monkeypatch, otp_server
):
    origin, reply, _ = otp_server
    impossible = _edge("2026-12-01T08:59:00+01:00", "2026-12-01T09:08:00+01:00", "BUS")
    impossible["node"]["legs"][0]["pickupType"] = "CALL_AGENCY"
    reply["document"] = _response([impossible])
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    with pytest.raises(CommuteProviderUnavailable):
        _plan_winter_commute(provider)


def test_no_reported_itineraries_still_returns_no_transit(
    tmp_path, monkeypatch, otp_server
):
    origin, _, _ = otp_server
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    assert _plan_winter_commute(provider).model_dump() == {"status": "no_transit"}


@pytest.mark.parametrize(
    ("errors", "outcome"),
    [
        (("OUTSIDE_SERVICE_PERIOD",), "outside_service"),
        (("OUTSIDE_SERVICE_PERIOD", "OUTSIDE_BOUNDS"), "outside_service"),
        (("OUTSIDE_BOUNDS",), "outside_graph"),
        (("LOCATION_NOT_FOUND",), "location_not_found"),
        (("LOCATION_NOT_FOUND", "OUTSIDE_BOUNDS"), "outside_graph"),
        (("NO_STOPS_IN_RANGE",), "no_stop_access"),
        (("WALKING_BETTER_THAN_TRANSIT",), "walking_preferred"),
        (
            ("WALKING_BETTER_THAN_TRANSIT", "NO_STOPS_IN_RANGE"),
            "no_stop_access",
        ),
        (("NO_TRANSIT_CONNECTION_IN_SEARCH_WINDOW",), "outside_search_window"),
        (
            ("NO_TRANSIT_CONNECTION_IN_SEARCH_WINDOW", "NO_STOPS_IN_RANGE"),
            "no_stop_access",
        ),
        (("NO_TRANSIT_CONNECTION",), "no_transit"),
        ((), "no_transit"),
    ],
)
def test_coverage_errors_win_and_walking_only_is_not_transit(
    tmp_path, monkeypatch, otp_server, errors, outcome
):
    origin, reply, _requests = otp_server
    reply["document"] = _response(
        [
            _edge("2026-12-01T09:00:00+01:00", "2026-12-01T09:54:55+01:00", "WALK"),
        ],
        errors,
    )
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    estimate = provider.plan(
        origin_stop_id="1:demo-origin",
        latitude=52.54,
        longitude=13.40,
        departure=datetime.fromisoformat("2026-12-01T09:00:00+01:00"),
    )
    assert estimate.model_dump() == {"status": outcome}


@pytest.mark.parametrize(
    ("error", "outcome"),
    [
        ("NO_STOPS_IN_RANGE", "planned"),
        ("WALKING_BETTER_THAN_TRANSIT", "planned"),
        ("NO_TRANSIT_CONNECTION_IN_SEARCH_WINDOW", "planned"),
        ("OUTSIDE_SERVICE_PERIOD", "outside_service"),
        ("OUTSIDE_BOUNDS", "outside_graph"),
        ("LOCATION_NOT_FOUND", "location_not_found"),
    ],
)
def test_valid_transit_yields_only_to_authoritative_coverage(
    tmp_path, monkeypatch, otp_server, error, outcome
):
    origin, reply, _requests = otp_server
    reply["document"] = _response(
        [_edge("2026-12-01T09:05:00+01:00", "2026-12-01T09:14:00+01:00", "BUS")],
        [error],
    )
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    estimate = provider.plan(
        origin_stop_id="1:demo-origin",
        latitude=52.54,
        longitude=13.40,
        departure=datetime.fromisoformat("2026-12-01T09:00:00+01:00"),
    )
    assert estimate.status == outcome


def test_outside_the_source_window_never_calls_otp(tmp_path, monkeypatch, otp_server):
    origin, _reply, requests = otp_server
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    estimate = provider.plan(
        origin_stop_id="1:demo-origin",
        latitude=52.54,
        longitude=13.40,
        departure=datetime.fromisoformat("2026-12-12T23:05:00+00:00"),
    )
    assert estimate.model_dump() == {"status": "outside_service"}
    assert not requests


def test_fall_back_duration_uses_instants_instead_of_local_clock(
    tmp_path, monkeypatch, otp_server
):
    origin, reply, _requests = otp_server
    reply["document"] = _response(
        [
            _edge("2026-10-25T02:05:00+01:00", "2026-10-25T02:10:00+01:00", "RAIL"),
        ]
    )
    manifest = _manifest(f"{origin}/otp/gtfs/v1")
    manifest["source"]["service_start"] = "2026-10-23"
    manifest["source"]["service_end"] = "2026-10-30"
    provider = _provider(tmp_path, monkeypatch, manifest)
    estimate = provider.plan(
        origin_stop_id="1:demo-origin",
        latitude=52.54,
        longitude=13.40,
        departure=datetime.fromisoformat("2026-10-25T02:15:00+02:00"),
    )
    assert estimate.model_dump(mode="json") == {
        "status": "planned",
        "requested_at": "2026-10-25T02:15:00+02:00",
        "departure_at": "2026-10-25T02:05:00+01:00",
        "arrival_at": "2026-10-25T02:10:00+01:00",
        "elapsed_seconds": 3300,
        "modes": ["RAIL"],
    }


@pytest.mark.parametrize(
    ("requested", "elapsed", "reason"),
    [
        ("2026-12-01T09:06:00+01:00", 480, "Journey times must be ordered"),
        ("2026-12-01T09:00:00+01:00", 841, "Elapsed time must match"),
    ],
)
def test_planned_result_rejects_a_contradictory_request_instant(
    requested, elapsed, reason
):
    with pytest.raises(ValidationError, match=reason):
        CommutePlanned(
            requested_at=datetime.fromisoformat(requested),
            departure_at=datetime.fromisoformat("2026-12-01T09:05:00+01:00"),
            arrival_at=datetime.fromisoformat("2026-12-01T09:14:00+01:00"),
            elapsed_seconds=elapsed,
            modes=("BUS",),
        )


@pytest.mark.parametrize("failure", ["redirect", "graphql", "oversize", "wrong-order"])
def test_unreadable_or_invalid_engine_results_are_retryable(
    tmp_path, monkeypatch, otp_server, failure
):
    origin, reply, requests = otp_server
    if failure == "redirect":
        reply.update(status=302, redirect=f"{origin}/unexpected")
    elif failure == "graphql":
        reply["document"] = {"errors": [{"message": "Synthetic unavailable"}]}
    elif failure == "oversize":
        reply["document"] = b" " * 300_000
    else:
        reply["document"] = _response(
            [
                _edge("2026-12-01T08:50:00+01:00", "2026-12-01T09:04:00+01:00", "BUS"),
            ]
        )
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    with pytest.raises(CommuteProviderUnavailable):
        provider.plan(
            origin_stop_id="1:demo-origin",
            latitude=52.54,
            longitude=13.40,
            departure=datetime.fromisoformat("2026-12-01T09:00:00+01:00"),
        )
    assert len(requests) == 1
    assert requests[0][0] == "/otp/gtfs/v1"


@pytest.mark.parametrize("stage", ["headers", "body"])
def test_otp_deadline_is_not_extended_by_response_chunks(
    tmp_path, monkeypatch, otp_server, stage
):
    origin, reply, _requests = otp_server
    reply["slow_stage"] = stage
    reply["document"] = _response(
        [
            _edge("2026-12-01T09:05:00+01:00", "2026-12-01T09:14:00+01:00", "BUS"),
        ]
    )
    monkeypatch.setattr("tracer.market.commute_otp._REQUEST_TIMEOUT", 0.35)
    provider = _provider(tmp_path, monkeypatch, _manifest(f"{origin}/otp/gtfs/v1"))
    started = monotonic()
    with pytest.raises(CommuteProviderUnavailable):
        provider.plan(
            origin_stop_id="1:demo-origin",
            latitude=52.54,
            longitude=13.40,
            departure=datetime.fromisoformat("2026-12-01T09:00:00+01:00"),
        )
    assert monotonic() - started < 0.85
