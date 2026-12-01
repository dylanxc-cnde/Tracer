import json
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

import pytest


@pytest.fixture
def commute_check(tmp_path, monkeypatch):
    requests = []
    reply = {"status": 200, "edges": [], "errors": []}

    class Engine(BaseHTTPRequestHandler):
        def do_POST(self):
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            requests.append((self.path, payload))
            body = json.dumps(
                {
                    "data": {
                        "planConnection": {
                            "edges": reply["edges"],
                            "pageInfo": {"hasNextPage": False, "endCursor": None},
                            "routingErrors": [
                                {"code": code} for code in reply["errors"]
                            ],
                        }
                    }
                }
            ).encode()
            self.send_response(reply["status"])
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Engine) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        source = {
            "id": "fixture-winter",
            "service_start": "2026-11-29",
            "service_end": "2026-12-12",
            "stations": [{"id": "1:demo-origin", "label": "Example Central"}],
            "timetable": {
                "name": "Synthetic timetable",
                "url": "https://example.test/timetable",
                "license_url": "https://example.test/timetable-license",
                "attribution": "Synthetic Transit",
                "released_on": "2026-11-29",
            },
            "street_graph": {
                "name": "Synthetic streets",
                "url": "https://example.test/streets",
                "license_url": "https://example.test/streets-license",
                "attribution": "Synthetic Map",
                "released_on": "2026-11-28",
            },
        }
        manifest = {
            "schema_version": 1,
            "otp_url": f"http://127.0.0.1:{server.server_port}/otp/gtfs/v1",
            "source": source,
        }
        config = tmp_path / "commute.json"
        config.write_text(json.dumps(manifest), encoding="utf-8")
        monkeypatch.setenv("TRACER_COMMUTE_CONFIG", str(tmp_path / "other.json"))

        def run(**changes):
            arguments = {
                "config": config,
                "origin": "1:demo-origin",
                "latitude": "52.54",
                "longitude": "13.40",
                "departure": "2026-12-01T09:00",
                **changes,
            }
            options = []
            for name, value in arguments.items():
                options.extend((f"--{name}", str(value)))
            return subprocess.run(
                [
                    sys.executable,
                    "-W",
                    "error",
                    "-m",
                    "tracer.workspace",
                    "check-commute",
                    *options,
                ],
                cwd=tmp_path,
                capture_output=True,
                text=True,
                timeout=10,
            )

        try:
            yield run, manifest, reply, requests, config
        finally:
            server.shutdown()
            thread.join()


def test_check_reports_local_transit_without_touching_workspace(commute_check):
    run, manifest, reply, requests, config = commute_check
    reply["edges"] = [
        {
            "node": {
                "start": "2026-12-01T09:05:00+01:00",
                "end": "2026-12-01T09:14:00+01:00",
                "legs": [
                    {
                        "mode": "BUS",
                        "pickupType": "SCHEDULED",
                        "dropoffType": "SCHEDULED",
                        "interlineWithPreviousLeg": False,
                        "pickupBookingInfo": None,
                        "dropOffBookingInfo": None,
                    }
                ],
            }
        }
    ]
    checked = run()

    assert checked.returncode == 0, checked.stderr
    assert checked.stderr == ""
    assert json.loads(checked.stdout) == {
        "source": {
            name: value
            for name, value in manifest["source"].items()
            if name != "stations"
        },
        "origin": {"id": "1:demo-origin", "label": "Example Central"},
        "destination": {"latitude": 52.54, "longitude": 13.4},
        "requested_at": "2026-12-01T09:00:00+01:00",
        "result": {
            "status": "planned",
            "requested_at": "2026-12-01T09:00:00+01:00",
            "departure_at": "2026-12-01T09:05:00+01:00",
            "arrival_at": "2026-12-01T09:14:00+01:00",
            "elapsed_seconds": 840,
            "modes": ["BUS"],
        },
    }
    [(path, request)] = requests
    assert path == "/otp/gtfs/v1"
    assert request["variables"] == {
        "originStopId": "1:demo-origin",
        "latitude": 52.54,
        "longitude": 13.4,
        "departure": "2026-12-01T09:00:00+01:00",
    }
    assert "planConnection" in request["query"]
    assert list(config.parent.iterdir()) == [config]
    assert json.loads(config.read_text(encoding="utf-8")) == manifest


@pytest.mark.parametrize(
    ("engine_code", "status"),
    [("OUTSIDE_BOUNDS", "outside_graph"), ("NO_TRANSIT_CONNECTION", "no_transit")],
)
def test_check_reports_an_authoritative_non_route(commute_check, engine_code, status):
    run, _, reply, requests, _ = commute_check
    reply["errors"] = [engine_code]

    checked = run()

    assert checked.returncode == 1, checked.stderr
    assert checked.stderr == ""
    assert json.loads(checked.stdout)["result"] == {"status": status}
    assert len(requests) == 1


def test_check_does_not_contact_engine_outside_manifest_dates(commute_check):
    run, _, _, requests, _ = commute_check

    checked = run(departure="2026-12-13T09:00")

    assert checked.returncode == 1, checked.stderr
    assert json.loads(checked.stdout)["result"] == {"status": "outside_service"}
    assert requests == []


def test_check_distinguishes_a_retryable_engine_failure(commute_check):
    run, _, reply, requests, _ = commute_check
    reply["status"] = 503

    checked = run()

    assert checked.returncode == 3
    assert "retry" in checked.stderr
    assert json.loads(checked.stdout)["result"] == {"status": "unavailable"}
    assert len(requests) == 1


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"origin": "1:unknown"}, "starting station"),
        ({"latitude": "nan"}, "Latitude"),
        ({"longitude": "inf"}, "Longitude"),
        ({"latitude": "90.1"}, "Latitude"),
        ({"longitude": "-180.1"}, "Longitude"),
        ({"departure": "2026-03-29T02:30"}, "unambiguous Berlin departure"),
        ({"departure": "2026-10-25T02:30"}, "unambiguous Berlin departure"),
        ({"departure": "2026-12-01T09:00+01:00"}, "unambiguous Berlin departure"),
    ],
)
def test_check_rejects_invalid_input_before_a_request(commute_check, changes, message):
    run, _, _, requests, _ = commute_check

    checked = run(**changes)

    assert checked.returncode == 2
    assert message in checked.stderr
    assert checked.stdout == ""
    assert requests == []


def test_check_validates_the_manifest_loopback_contract(commute_check):
    run, manifest, _, requests, config = commute_check
    manifest["otp_url"] = "http://example.test:4490/otp/gtfs/v1"
    config.write_text(json.dumps(manifest), encoding="utf-8")

    checked = run()

    assert checked.returncode == 2
    assert "Invalid local commute configuration" in checked.stderr
    assert checked.stdout == ""
    assert requests == []
