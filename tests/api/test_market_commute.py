import json
import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from tracer.api.app import create_app
from tracer.market.commute_models import (
    CommuteNoPlan,
    CommutePlanned,
    CommuteProviderUnavailable,
    CommuteSource,
)
from tracer.market.service import MarketObservationService
from tracer.market.store import MarketObservationStore


SOURCE = "/market/commute/source"
ESTIMATE = "/market/commute/estimate"
OBSERVATION = "/market/observation"
ROUTE_SOURCE = {
    "id": "demo-graph-2026",
    "service_start": "2026-01-01",
    "service_end": "2026-12-31",
    "stations": [{"id": "1:demo-origin", "label": "Synthetic origin station"}],
    "timetable": {
        "name": "Synthetic timetable",
        "url": "https://example.test/timetable",
        "license_url": "https://example.test/timetable-license",
        "attribution": "Synthetic transit publisher",
        "released_on": "2025-12-28",
    },
    "street_graph": {
        "name": "Synthetic street graph",
        "url": "https://example.test/streets",
        "license_url": "https://example.test/street-license",
        "attribution": "Synthetic street publisher",
        "released_on": "2025-12-29",
    },
}


@pytest.fixture(autouse=True)
def default_commute_environment(monkeypatch):
    monkeypatch.delenv("TRACER_COMMUTE_CONFIG", raising=False)


def read_sqlite(database):
    with closing(sqlite3.connect(database)) as connection:
        return tuple(connection.iterdump())


def estimate_request(digest, **changes):
    return {
        "observation_sha256": digest,
        "source_posting_id": "synthetic-hybrid",
        "workplace_index": 1,
        "route_source_id": "demo-graph-2026",
        "origin_stop_id": "1:demo-origin",
        "departure_local": "2026-07-01T09:00",
        "workplace_confirmed": True,
        **changes,
    }


def observed_job(job_id, **fields):
    return {
        "source_posting_id": job_id,
        "title": f"Synthetic role {job_id}",
        "role": "Werkstudent",
        "source_url": f"https://example.test/jobs/{job_id}",
        **fields,
    }


@pytest.fixture
def observation():
    first_site = {
        "latitude": 52.51,
        "longitude": 13.41,
        "label": "Campus",
        "precision": "worksite",
        "source_url": "https://example.test/workplaces/first",
    }
    second_site = {
        **first_site,
        "latitude": 52.53,
        "longitude": 13.44,
        "source_url": "https://example.test/workplaces/second",
    }
    return {
        "schema_version": 1,
        "observed_on": "2026-01-29",
        "source": {
            "name": "Synthetic jobs bulletin",
            "url": "https://example.test/bulletin",
            "reuse_basis": "user-provided",
        },
        "cohort": {
            "label": "Student roles",
            "method_version": "1",
            "country_code": "DE",
        },
        "previous": {
            "start_on": "2026-01-01",
            "end_before": "2026-01-15",
            "complete": True,
        },
        "current": {
            "start_on": "2026-01-15",
            "end_before": "2026-01-29",
            "complete": True,
        },
        "jobs": [
            observed_job(
                "synthetic-hybrid",
                work_mode="hybrid",
                workplaces=[first_site, second_site],
            ),
            observed_job("synthetic-remote", work_mode="remote", workplace=first_site),
            observed_job(
                "synthetic-approximate", workplace={**first_site, "precision": "city"}
            ),
            observed_job("synthetic-unknown"),
            observed_job("synthetic-mode-unknown", workplace=first_site),
        ],
    }


class SyntheticCommuteProvider:
    def __init__(self):
        self.source = CommuteSource.model_validate_json(json.dumps(ROUTE_SOURCE))
        self.calls = []
        self.no_plan = None
        self.failure = False
        self.on_plan = None
        self.receipt_shift = timedelta()
        self.receipt_timezone = None

    def plan(self, *, origin_stop_id, latitude, longitude, departure):
        self.calls.append((origin_stop_id, latitude, longitude, departure))
        if self.on_plan:
            self.on_plan()
        if self.failure:
            raise CommuteProviderUnavailable("synthetic internal provider message")
        if self.no_plan:
            return CommuteNoPlan(status=self.no_plan)
        requested_at = departure + self.receipt_shift
        if self.receipt_timezone is not None:
            requested_at = requested_at.astimezone(self.receipt_timezone)
        return CommutePlanned(
            requested_at=requested_at,
            departure_at=requested_at + timedelta(minutes=5),
            arrival_at=requested_at + timedelta(minutes=14),
            elapsed_seconds=840,
            modes=("BUS", "WALK"),
        )


@pytest.fixture
def configured(tmp_path, observation):
    database = tmp_path / "tracer.sqlite3"
    provider = SyntheticCommuteProvider()
    with TestClient(
        create_app(database_path=database, commute_provider=provider)
    ) as client:
        imported = client.put(OBSERVATION, json=observation)
        assert imported.status_code == 200, imported.text
        yield client, database, provider, imported.json()["file_sha256"]


def assert_commute_error(response, status, code):
    assert response.status_code == status, response.text
    assert response.json() == {"detail": {"code": code}}
    assert response.headers["cache-control"] == "no-store"


def test_market_commute_is_unconfigured_by_default_and_preserves_sqlite(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        before = read_sqlite(database)
        source = client.get(SOURCE)

        assert source.status_code == 200
        assert source.json() is None
        assert source.headers["cache-control"] == "no-store"
        assert_commute_error(
            client.post(ESTIMATE, json=estimate_request("f" * 64)),
            503,
            "market.commute_not_configured",
        )
        assert read_sqlite(database) == before


def test_market_commute_source_reports_exact_provenance_without_storing_routes(
    configured,
):
    client, database, provider, digest = configured
    before = read_sqlite(database)

    source = client.get(SOURCE)
    assert source.status_code == 200
    assert source.json() == ROUTE_SOURCE
    assert source.headers["cache-control"] == "no-store"
    reply = client.post(ESTIMATE, json=estimate_request(digest))

    assert reply.status_code == 200, reply.text
    assert reply.headers["cache-control"] == "no-store"
    assert reply.json() == {
        "status": "planned",
        "requested_at": "2026-07-01T09:00:00+02:00",
        "departure_at": "2026-07-01T09:05:00+02:00",
        "arrival_at": "2026-07-01T09:14:00+02:00",
        "elapsed_seconds": 840,
        "modes": ["BUS", "WALK"],
    }
    assert len(provider.calls) == 1
    station, latitude, longitude, departure = provider.calls[0]
    assert (station, latitude, longitude) == ("1:demo-origin", 52.53, 13.44)
    assert departure.isoformat() == "2026-07-01T09:00:00+02:00"
    assert read_sqlite(database) == before


def test_legacy_exact_workplace_is_eligible_without_a_known_work_mode(configured):
    client, _, provider, digest = configured
    body = estimate_request(
        digest, source_posting_id="synthetic-mode-unknown", workplace_index=0
    )
    reply = client.post(ESTIMATE, json=body)
    assert reply.status_code == 200, reply.text
    assert reply.json()["status"] == "planned"
    assert len(provider.calls) == 1
    assert provider.calls[0][1:3] == (52.51, 13.41)


@pytest.mark.parametrize(
    ("changed", "status", "code"),
    [
        ({"workplace_confirmed": False}, 422, "invalid_request"),
        ({"workplace_confirmed": 1}, 422, "invalid_request"),
        ({"workplace_index": True}, 422, "invalid_request"),
        ({"workplace_index": 2}, 422, "invalid_workplace"),
        ({"source_posting_id": "synthetic-other"}, 422, "invalid_workplace"),
        (
            {"source_posting_id": "synthetic-remote", "workplace_index": 0},
            422,
            "invalid_workplace",
        ),
        (
            {"source_posting_id": "synthetic-approximate", "workplace_index": 0},
            422,
            "invalid_workplace",
        ),
        (
            {"source_posting_id": "synthetic-unknown", "workplace_index": 0},
            422,
            "invalid_workplace",
        ),
        ({"origin_stop_id": "1:unknown-station"}, 422, "invalid_station"),
        ({"observation_sha256": "f" * 64}, 409, "observation_changed"),
        ({"route_source_id": "demo-graph-earlier"}, 409, "source_changed"),
        ({"departure_local": "2026-03-29T02:30"}, 422, "invalid_departure"),
        ({"departure_local": "2026-10-25T02:30"}, 422, "invalid_departure"),
        ({"departure_local": "2026-02-30T09:00"}, 422, "invalid_departure"),
    ],
)
def test_invalid_or_stale_commute_requests_never_query_provider(
    configured, changed, status, code
):
    client, _, provider, digest = configured
    response = client.post(ESTIMATE, json=estimate_request(digest, **changed))
    assert_commute_error(response, status, f"market.commute_{code}")
    assert provider.calls == []


@pytest.mark.parametrize(
    ("local_time", "expected_departure", "expected_arrival"),
    [
        ("2026-01-01T07:40", "2026-01-01T07:40:00+01:00", "2026-01-01T07:54:00+01:00"),
        ("2026-12-31T23:55", "2026-12-31T23:55:00+01:00", "2027-01-01T00:09:00+01:00"),
    ],
)
def test_commute_source_service_days_include_first_and_last_departures(
    configured, local_time, expected_departure, expected_arrival
):
    client, _, provider, digest = configured
    reply = client.post(
        ESTIMATE, json=estimate_request(digest, departure_local=local_time)
    )
    assert reply.status_code == 200, reply.text
    assert len(provider.calls) == 1
    assert provider.calls[0][-1].isoformat() == expected_departure
    assert (
        datetime.fromisoformat(reply.json()["arrival_at"]).isoformat()
        == expected_arrival
    )


@pytest.mark.parametrize("local_time", ["2025-12-31T23:59", "2027-01-01T00:00"])
def test_commute_outside_source_dates_returns_no_estimate(configured, local_time):
    client, _, provider, digest = configured
    reply = client.post(
        ESTIMATE, json=estimate_request(digest, departure_local=local_time)
    )
    assert reply.status_code == 200, reply.text
    assert reply.json() == {"status": "outside_service"}
    assert reply.headers["cache-control"] == "no-store"
    assert provider.calls == []


@pytest.mark.parametrize(
    "outcome",
    [
        "outside_graph",
        "location_not_found",
        "outside_service",
        "no_stop_access",
        "walking_preferred",
        "outside_search_window",
        "no_transit",
    ],
)
def test_commute_no_plan_has_no_duration(configured, outcome):
    client, _, provider, digest = configured
    provider.no_plan = outcome
    reply = client.post(ESTIMATE, json=estimate_request(digest))
    assert reply.status_code == 200, reply.text
    assert reply.json() == {"status": outcome}
    assert reply.headers["cache-control"] == "no-store"
    assert len(provider.calls) == 1


def test_commute_provider_failure_is_recognizable_and_retryable(configured):
    client, database, provider, digest = configured
    before = read_sqlite(database)
    request_body = estimate_request(digest)
    provider.failure = True
    failure = client.post(ESTIMATE, json=request_body)
    assert_commute_error(failure, 503, "market.commute_unavailable")
    provider.failure = False
    retry = client.post(ESTIMATE, json=request_body)
    assert retry.status_code == 200
    assert retry.json()["status"] == "planned"
    assert len(provider.calls) == 2
    assert read_sqlite(database) == before


def test_commute_rejects_a_valid_provider_receipt_for_a_different_start(configured):
    client, database, provider, digest = configured
    before = read_sqlite(database)
    provider.receipt_shift = timedelta(minutes=20)

    failure = client.post(ESTIMATE, json=estimate_request(digest))

    assert_commute_error(failure, 503, "market.commute_unavailable")
    assert len(provider.calls) == 1
    assert read_sqlite(database) == before


def test_commute_accepts_receipt_for_same_instant_at_another_offset(configured):
    client, _, provider, digest = configured
    provider.receipt_timezone = UTC

    result = client.post(ESTIMATE, json=estimate_request(digest))

    assert result.status_code == 200, result.text
    assert result.headers["cache-control"] == "no-store"
    assert (
        datetime.fromisoformat(result.json()["requested_at"]) == provider.calls[0][-1]
    )


def test_commute_hides_invalid_bodies_and_bounds_request_size(configured):
    client, _, provider, digest = configured
    invalid = client.post(
        ESTIMATE, json=estimate_request(digest, unknown="synthetic marker")
    )
    assert_commute_error(invalid, 422, "market.commute_invalid_request")
    unconfirmed = estimate_request(digest)
    del unconfirmed["workplace_confirmed"]
    assert_commute_error(
        client.post(ESTIMATE, json=unconfirmed), 422, "market.commute_invalid_request"
    )
    malformed = client.post(
        ESTIMATE,
        content='{"synthetic marker":',
        headers={"content-type": "application/json"},
    )
    assert_commute_error(malformed, 422, "market.commute_invalid_request")
    wrong_type = client.post(ESTIMATE, content="synthetic marker")
    assert_commute_error(wrong_type, 415, "market.unsupported_media_type")
    oversized = client.post(
        ESTIMATE,
        content=b"x" * (1024 * 1024 + 1),
        headers={"content-type": "application/json"},
    )
    assert_commute_error(oversized, 413, "market.commute_request_too_large")
    assert provider.calls == []


@pytest.mark.parametrize("provider_failure", [False, True])
def test_commute_discards_result_when_the_saved_observation_changes_during_query(
    configured, observation, provider_failure
):
    client, database, provider, digest = configured
    observation["jobs"][0]["workplaces"][1]["latitude"] = 52.58
    replacement = json.dumps(observation).encode()
    service = MarketObservationService(MarketObservationStore(database))
    provider.on_plan = lambda: service.import_json(replacement)
    provider.failure = provider_failure

    stale = client.post(ESTIMATE, json=estimate_request(digest))
    assert_commute_error(stale, 409, "market.commute_observation_changed")
    assert len(provider.calls) == 1
    current = client.get(OBSERVATION).json()
    assert current["file_sha256"] != digest
    assert current["jobs"][0]["workplaces"][1]["latitude"] == 52.58


def test_commute_discards_result_when_source_evidence_changes_during_query(configured):
    client, _, provider, digest = configured
    changed_source = CommuteSource.model_validate_json(
        json.dumps({**ROUTE_SOURCE, "id": "demo-graph-replaced"})
    )

    def replace_route_source():
        provider.source = changed_source

    provider.on_plan = replace_route_source
    reply = client.post(ESTIMATE, json=estimate_request(digest))

    assert_commute_error(reply, 409, "market.commute_source_changed")
    assert len(provider.calls) == 1
    assert client.get(SOURCE).json()["id"] == "demo-graph-replaced"
