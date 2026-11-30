import json
import socket
import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from tracer.api.app import create_app
from tracer.postings.services.resolve_posting_parser import (
    ResolvePostingParserService,
)


PATH = "/market/observation"
CARD_DRAFT = f"{PATH}/card-draft"
JSON_HEADERS = {"content-type": "application/json"}
MAX_FILE_BYTES = 1024 * 1024


def job(row_id, **fields):
    return {
        "source_posting_id": row_id,
        "title": f"Synthetic student role {row_id}",
        "role": "Werkstudent",
        "source_url": f"https://example.test/jobs/{row_id}",
        **fields,
    }


@pytest.fixture
def observation():
    return {
        "schema_version": 1,
        "observed_on": "2024-01-29",
        "source": {
            "name": "Synthetic licensed bulletin",
            "url": "https://example.test/bulletin",
            "reuse_basis": "licensed",
            "license_url": "https://example.test/license",
            "attribution": "Synthetic publisher",
        },
        "cohort": {
            "label": "Student data roles",
            "method_version": "1",
            "country_code": "DE",
        },
        "previous": {
            "start_on": "2024-01-01",
            "end_before": "2024-01-15",
            "complete": True,
        },
        "current": {
            "start_on": "2024-01-15",
            "end_before": "2024-01-29",
            "complete": True,
        },
        "jobs": [
            job(
                "previous",
                published_on="2024-01-01",
                employer="Example Institute",
                industry="Research",
            ),
            job(
                "current",
                published_on="2024-01-15",
                region="DE-BE",
                work_mode="hybrid",
                source_record_url="https://example.test/bulletin/records/current",
                workplace={
                    "latitude": 52.52,
                    "longitude": 13.41,
                    "label": "Berlin",
                    "precision": "city",
                    "source_url": "https://example.test/locations/berlin",
                },
                card_key="1c4dd17e-4ea0-4b95-8a1a-1402d8624051",
            ),
            job("historical", published_on="2023-12-31"),
            job("end", published_on="2024-01-29"),
            job("unknown", source_record_url=None),
        ],
    }


@pytest.fixture
def database_path(tmp_path):
    return tmp_path / "tracer.sqlite3"


@pytest.fixture
def client(database_path):
    with TestClient(create_app(database_path=database_path)) as test_client:
        yield test_client


def test_market_read_without_an_observation_preserves_empty_database(
    client, database_path
):
    result = client.get(PATH)
    assert result.status_code == 200
    assert result.json() is None
    with closing(sqlite3.connect(database_path)) as connection:
        assert (
            connection.execute(
                "SELECT 1 FROM sqlite_master WHERE name = 'market_observation'"
            ).fetchone()
            is None
        )


def test_market_import_persists_provenance_and_replays_exact_file(
    client, database_path, observation
):
    raw = json.dumps(observation, ensure_ascii=False, indent=2).encode()
    response = client.put(
        PATH, content=raw, headers={"content-type": "application/json; charset=utf-8"}
    )
    assert response.status_code == 200, response.text
    accepted = response.json()
    assert accepted["file_sha256"] == sha256(raw).hexdigest()
    assert datetime.fromisoformat(accepted["imported_at"]).utcoffset() == timedelta(0)
    assert accepted["comparable"] is True
    for key in (
        "schema_version",
        "observed_on",
        "source",
        "cohort",
        "previous",
        "current",
    ):
        assert accepted[key] == observation[key]
    assert [row["period"] for row in accepted["jobs"]] == [
        "previous",
        "current",
        "outside",
        "outside",
        "unknown",
    ]
    assert accepted["jobs"][1]["workplace"] == observation["jobs"][1]["workplace"]
    assert accepted["jobs"][1]["source_url"] == observation["jobs"][1]["source_url"]
    assert (
        accepted["jobs"][1]["source_record_url"]
        == observation["jobs"][1]["source_record_url"]
    )
    assert all("source_record_url" not in row for row in accepted["jobs"][2:])
    assert all("workplaces" not in row for row in accepted["jobs"])
    assert UUID(accepted["jobs"][1]["card_key"]) == UUID(
        observation["jobs"][1]["card_key"]
    )
    assert accepted["jobs"][0]["workplace"] is None
    assert accepted["jobs"][0]["region"] is None
    assert client.put(PATH, content=raw, headers=JSON_HEADERS).json() == accepted
    with TestClient(create_app(database_path=database_path)) as reopened:
        assert reopened.get(PATH).json() == accepted
        other_file = {**observation, "jobs": []}
        replacement = reopened.put(PATH, json=other_file)
        assert replacement.status_code == 200
        assert replacement.json()["jobs"] == []
        assert replacement.json()["file_sha256"] != accepted["file_sha256"]
        assert reopened.get(PATH).json() == replacement.json()


def test_market_preserves_multiple_workplaces_without_repeating_a_posting(
    client, database_path, observation
):
    grouped = observation["jobs"][1]
    legacy = grouped["workplace"]
    berlin = {**legacy, "region": "DE-BE"}
    hamburg = {
        "latitude": 53.55,
        "longitude": 9.99,
        "label": "Hamburg-Mitte",
        "precision": "worksite",
        "source_url": "https://example.test/locations/hamburg",
        "region": "DE-HH",
    }
    second_source_at_same_coordinates = {
        **legacy,
        "label": "Campus Berlin",
        "source_url": "https://example.test/locations/campus-berlin",
    }
    grouped.update(
        workplace=None, workplaces=[berlin, hamburg, second_source_at_same_coordinates]
    )
    observation["jobs"][0]["workplace"] = legacy
    observation["jobs"][2]["workplaces"] = [berlin]
    raw = json.dumps(observation, ensure_ascii=False, indent=2).encode()

    result = client.put(PATH, content=raw, headers=JSON_HEADERS)
    assert result.status_code == 200, result.text
    accepted = result.json()
    assert accepted["file_sha256"] == sha256(raw).hexdigest()
    assert accepted["comparable"] is True
    assert [row["source_posting_id"] for row in accepted["jobs"]] == [
        row["source_posting_id"] for row in observation["jobs"]
    ]
    assert [row["period"] for row in accepted["jobs"]] == [
        "previous",
        "current",
        "outside",
        "outside",
        "unknown",
    ]
    assert accepted["jobs"][0]["workplace"] == legacy
    assert "workplaces" not in accepted["jobs"][0]
    assert accepted["jobs"][1]["workplace"] is None
    assert accepted["jobs"][1]["workplaces"] == grouped["workplaces"]
    assert accepted["jobs"][2]["workplaces"] == [berlin]

    with TestClient(create_app(database_path=database_path)) as reopened:
        assert reopened.get(PATH).json() == accepted
        assert reopened.put(PATH, content=raw, headers=JSON_HEADERS).json() == accepted


@pytest.mark.parametrize(
    ("previous", "current", "observed_on"),
    [
        ({}, {"complete": False}, "2024-01-29"),
        ({}, {"end_before": "2024-01-28"}, "2024-01-29"),
        ({}, {"start_on": "2024-01-16", "end_before": "2024-01-30"}, "2024-01-30"),
        ({}, {}, "2024-01-28"),
        ({"complete": False}, {}, "2024-01-29"),
    ],
    ids=[
        "current-incomplete",
        "unequal",
        "gap",
        "outside-observation",
        "previous-incomplete",
    ],
)
def test_individually_valid_windows_remain_visible_without_declaring_comparison(
    client, observation, previous, current, observed_on
):
    observation["previous"].update(previous)
    observation["current"].update(current)
    observation["observed_on"] = observed_on
    observation["source"] = {
        "name": "Synthetic file",
        "url": "https://example.test/local-export",
        "reuse_basis": "user-provided",
    }
    response = client.put(PATH, json=observation)
    assert response.status_code == 200, response.text
    assert response.json()["comparable"] is False
    assert response.json()["source"]["reuse_basis"] == "user-provided"
    assert response.json()["source"]["license_url"] is None
    assert response.json()["source"]["attribution"] is None


def test_market_retains_later_publications_outside_observed_period_counts(
    client, database_path, observation
):
    observation["observed_on"] = "2024-01-15"
    observation["previous"] = {
        "start_on": "2024-01-01",
        "end_before": "2024-01-11",
        "complete": True,
    }
    observation["current"] = {
        "start_on": "2024-01-11",
        "end_before": "2024-01-21",
        "complete": False,
    }
    observation["jobs"] = [
        job("previous", published_on="2024-01-10"),
        job("on-observation", published_on="2024-01-15"),
        job("later-in-window", published_on="2024-01-20"),
        job("later-outside-window", published_on="2024-01-21"),
        job("undated"),
    ]
    response = client.put(PATH, json=observation)
    assert response.status_code == 200, response.text
    accepted = response.json()
    assert accepted["comparable"] is False
    assert [row["period"] for row in accepted["jobs"]] == [
        "previous",
        "current",
        "after_observation",
        "after_observation",
        "unknown",
    ]
    assert [row["source_posting_id"] for row in accepted["jobs"]] == [
        row["source_posting_id"] for row in observation["jobs"]
    ]

    old_payload = response.json()
    old_payload["jobs"][2]["period"] = "current"
    old_payload["jobs"][3]["period"] = "outside"
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute(
            "UPDATE market_observation SET payload_json = ?",
            (json.dumps(old_payload),),
        )

    assert client.get(PATH).json() == accepted
    assert client.put(PATH, json=observation).json() == accepted


def invalid_batch(observation, case):
    if case == "missing-license":
        observation["source"].pop("license_url")
    elif case == "missing-attribution":
        observation["source"].pop("attribution")
    elif case == "backwards-window":
        observation["previous"]["end_before"] = "2023-12-31"
    elif case == "overlap":
        observation["current"]["start_on"] = "2024-01-14"
    elif case == "duplicate":
        observation["jobs"].append(observation["jobs"][0])
    elif case == "latitude":
        observation["jobs"][1]["workplace"]["latitude"] = 91
    elif case == "two-location-shapes":
        observation["jobs"][1]["workplaces"] = [observation["jobs"][1]["workplace"]]
    elif case == "empty-workplaces":
        observation["jobs"][1]["workplace"] = None
        observation["jobs"][1]["workplaces"] = []
    elif case == "duplicate-workplace":
        workplace = observation["jobs"][1].pop("workplace")
        observation["jobs"][1]["workplaces"] = [workplace, workplace.copy()]
    elif case == "workplace-region":
        workplace = observation["jobs"][1].pop("workplace")
        observation["jobs"][1]["workplaces"] = [{**workplace, "region": "DE-SECRET"}]
    elif case == "region":
        observation["jobs"][1]["region"] = "DE-SECRET"
    elif case == "url-credentials":
        observation["jobs"][1]["source_url"] = "https://SECRET@example.test/path"
    elif case == "record-url-credentials":
        observation["jobs"][1]["source_record_url"] = (
            "https://SECRET@example.test/records/current"
        )
    elif case == "record-url-scheme":
        observation["jobs"][1]["source_record_url"] = "javascript:SECRET"
    elif case == "extra":
        observation["jobs"][1]["SECRET"] = "SECRET"
    elif case == "country":
        observation["cohort"]["country_code"] = "SECRET"
    elif case == "date":
        observation["jobs"][1]["published_on"] = 1700000000
    elif case == "future":
        observation["observed_on"] = (
            datetime.now(UTC).date() + timedelta(days=1)
        ).isoformat()


@pytest.mark.parametrize(
    ("case", "path", "code"),
    [
        ("missing-license", ["source", "license_url"], "market.license_url_required"),
        (
            "missing-attribution",
            ["source", "attribution"],
            "market.attribution_required",
        ),
        ("backwards-window", ["previous", "end_before"], "market.period_end"),
        ("overlap", ["current"], "market.period_overlap"),
        ("duplicate", ["jobs", 5, "source_posting_id"], "market.duplicate_posting_id"),
        ("latitude", ["jobs", 1, "workplace", "latitude"], "less_than_equal"),
        (
            "two-location-shapes",
            ["jobs", 1, "workplaces"],
            "market.workplace_shapes_conflict",
        ),
        ("empty-workplaces", ["jobs", 1, "workplaces"], "market.workplaces_empty"),
        (
            "duplicate-workplace",
            ["jobs", 1, "workplaces", 1],
            "market.duplicate_workplace",
        ),
        ("workplace-region", ["jobs", 1, "workplaces", 0, "region"], "literal_error"),
        ("region", ["jobs", 1, "region"], "literal_error"),
        ("url-credentials", ["jobs", 1, "source_url"], "market.url_credentials"),
        (
            "record-url-credentials",
            ["jobs", 1, "source_record_url"],
            "market.url_credentials",
        ),
        ("record-url-scheme", ["jobs", 1, "source_record_url"], "url_scheme"),
        ("extra", ["jobs", 1], "extra_forbidden"),
        ("country", ["cohort", "country_code"], "literal_error"),
        ("date", ["jobs", 1, "published_on"], "date_type"),
        ("future", ["observed_on"], "market.future_observation"),
    ],
)
def test_rejected_market_batch_keeps_previously_accepted_file(
    client, observation, case, path, code
):
    original = client.put(PATH, json=observation)
    assert original.status_code == 200, original.text
    invalid_batch(observation, case)
    rejected = client.put(PATH, json=observation)
    assert rejected.status_code == 422
    assert rejected.json() == {
        "detail": {
            "code": "market.invalid_observation",
            "issues": [{"path": path, "code": code}],
        }
    }
    assert "SECRET" not in rejected.text
    assert client.get(PATH).json() == original.json()


def test_market_upload_checks_media_json_syntax_and_streamed_byte_limit(
    client, observation
):
    raw = json.dumps(observation).encode().ljust(MAX_FILE_BYTES, b" ")
    original = client.put(PATH, content=raw, headers=JSON_HEADERS)
    assert original.status_code == 200
    oversized = client.put(PATH, content=iter((raw, b" ")), headers=JSON_HEADERS)
    assert oversized.status_code == 413
    assert oversized.json() == {"detail": {"code": "market.observation_too_large"}}
    wrong_type = client.put(PATH, content=b"{}", headers={"content-type": "text/plain"})
    assert wrong_type.status_code == 415
    assert wrong_type.json() == {"detail": {"code": "market.unsupported_media_type"}}
    malformed = client.put(PATH, content=b'{"secret":', headers=JSON_HEADERS)
    assert malformed.status_code == 422
    assert malformed.json() == {
        "detail": {
            "code": "market.invalid_observation",
            "issues": [{"path": [], "code": "json_invalid"}],
        }
    }
    assert client.get(PATH).json() == original.json()


def test_market_import_storage_failure_does_not_replace_accepted_file(
    client, database_path, observation
):
    original = client.put(PATH, json=observation)
    assert original.status_code == 200
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute("""
            CREATE TRIGGER reject_market_replacement BEFORE UPDATE ON market_observation
            BEGIN
                SELECT RAISE(ABORT, 'Private storage detail');
            END
        """)

    observation["jobs"] = []
    failed = client.put(PATH, json=observation)
    assert failed.status_code == 503
    assert failed.json() == {"detail": {"code": "market.storage_unavailable"}}
    assert client.get(PATH).json() == original.json()


def assert_card_draft_error(response, status, code):
    assert response.status_code == status, response.text
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {"detail": {"code": code}}


def test_market_card_draft_projects_only_evidenced_facts_without_writes(
    client, database_path, observation, monkeypatch
):
    selected = observation["jobs"][1]
    selected.update(
        source_posting_id="Stelle/Ä 42 + 7?&=ß%#",
        title="Werkstudentin für öffentlichen Nahverkehr",
        employer="Synthetische Berliner Verkehrsgesellschaft",
        source_url="https://example.test/jobs/original?lang=de&posting=42",
        card_key=None,
    )
    imported = client.put(PATH, json=observation)
    assert imported.status_code == 200, imported.text
    database_before = database_path.read_bytes()

    def unexpected_io(*args, **kwargs):
        pytest.fail("The Market draft attempted model or network access")

    monkeypatch.setattr(ResolvePostingParserService, "resolve", unexpected_io)
    monkeypatch.setattr(socket.socket, "connect", unexpected_io)
    monkeypatch.setattr(socket.socket, "connect_ex", unexpected_io)
    response = client.get(
        CARD_DRAFT,
        params={
            "file_sha256": imported.json()["file_sha256"],
            "posting_id": selected["source_posting_id"],
        },
    )
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    assert database_path.read_bytes() == database_before
    body = response.json()
    assert body["file_sha256"] == imported.json()["file_sha256"]
    assert body["posting_id"] == selected["source_posting_id"]
    assert body["source_url"] == selected["source_url"]
    draft = body["draft"]
    assert draft["status"] == "complete"
    assert draft["refinement_reason"] is None
    assert draft["refinement_suggestions"] == []
    (candidate,) = draft["postings"]
    assert candidate["parse_ambiguities"] == []
    details = candidate["details"]
    source = {
        "excerpts": [],
        "source_urls": [selected["source_record_url"], selected["source_url"]],
    }
    assert details["identity"] == {
        "source": source,
        "company_name": {"value": selected["employer"], "origin": "source"},
        "position_title": {"value": selected["title"], "origin": "source"},
        "canonical_posting_url": {"value": selected["source_url"], "origin": "source"},
        "published_on": {"value": selected["published_on"], "origin": "source"},
        "department_name": None,
        "external_job_id": None,
        "source_platform": None,
        "posting_language": None,
    }
    assert details["work_conditions"] == {
        "source": source,
        "primary_address": None,
        "address_candidates": [],
        "work_modes": {"value": ["hybrid"], "origin": "source"},
        "weekly_hours": None,
        "schedule": None,
        "travel_requirement": None,
        "start_on": None,
        "duration": None,
    }
    assert details["classification"]["role_families"] is None
    assert details["classification"]["eligibility"] is None
    assert details["role_content"]["role_summary"] is None
    assert details["role_content"]["responsibilities"] == []
    assert details["requirements"]["groups"] == []
    assert details["compensation"]["entries"] == []
    assert details["application_instructions"]["application_url"] is None
    assert details["contact"] is None


@pytest.mark.parametrize(
    ("work_mode", "address", "precision"),
    [
        ("hybrid", "  Musterstraße 24, 10115 Berlin  ", "city"),
        (None, "Musterstraße 24, 10115 Berlin", None),
        ("hybrid", None, "worksite"),
        ("remote", None, "city"),
        (None, None, "city"),
    ],
    ids=["mode-and-address", "address-only", "coordinates-only", "remote", "city-only"],
)
def test_market_card_draft_projects_only_verified_posted_address(
    client, database_path, observation, work_mode, address, precision
):
    selected = observation["jobs"][1]
    selected.update(work_mode=work_mode, posted_workplace_address=address)
    if precision is None:
        selected["workplace"] = None
    else:
        selected["workplace"]["precision"] = precision
        selected["workplace"]["label"] = "Kartenmarkerallee 99 (synthetische Karte)"
    imported = client.put(PATH, json=observation)
    assert imported.status_code == 200, imported.text
    accepted = imported.json()
    saved_job = accepted["jobs"][1]
    assert saved_job["workplace"] == selected["workplace"]
    if address is not None:
        assert saved_job["posted_workplace_address"] == address.strip()
    else:
        assert "posted_workplace_address" not in saved_job

    with TestClient(create_app(database_path=database_path)) as reopened:
        assert reopened.get(PATH).json() == accepted
        draft = reopened.get(
            CARD_DRAFT,
            params={
                "file_sha256": accepted["file_sha256"],
                "posting_id": selected["source_posting_id"],
            },
        )
        assert draft.status_code == 200, draft.text
        details = draft.json()["draft"]["postings"][0]["details"]
        conditions = details["work_conditions"]
        assert conditions["primary_address"] == (
            {"value": address.strip(), "origin": "source"}
            if address is not None
            else None
        )
        assert conditions["address_candidates"] == []
        assert conditions["work_modes"] == (
            {"value": [work_mode], "origin": "source"}
            if work_mode is not None
            else None
        )
        if work_mode is not None:
            source_urls = [selected["source_record_url"], selected["source_url"]]
        else:
            source_urls = [selected["source_url"]] if address is not None else []
        assert conditions["source"] == {"excerpts": [], "source_urls": source_urls}


@pytest.mark.parametrize(
    ("address", "work_mode", "code"),
    [
        ("", "hybrid", "market.posted_workplace_address_invalid"),
        (" \u200b\u2800 ", "hybrid", "market.posted_workplace_address_invalid"),
        ("SECRET\nMusterstraße", "hybrid", "market.posted_workplace_address_invalid"),
        (
            "SECRET Musterstraße\u2028",
            "hybrid",
            "market.posted_workplace_address_invalid",
        ),
        (
            "SECRET Musterstraße\x00",
            "hybrid",
            "market.posted_workplace_address_invalid",
        ),
        ("A" * 321, "hybrid", "string_too_long"),
        (42, "hybrid", "string_type"),
        ("SECRET Musterstraße 24", "remote", "market.remote_posted_workplace_address"),
    ],
)
def test_market_observation_rejects_invalid_posted_address(
    client, observation, address, work_mode, code
):
    existing = client.put(PATH, json=observation)
    assert existing.status_code == 200, existing.text
    observation["jobs"][1].update(posted_workplace_address=address, work_mode=work_mode)
    rejected = client.put(PATH, json=observation)
    assert rejected.status_code == 422, rejected.text
    assert rejected.json() == {
        "detail": {
            "code": "market.invalid_observation",
            "issues": [{"path": ["jobs", 1, "posted_workplace_address"], "code": code}],
        }
    }
    assert "SECRET" not in rejected.text
    assert client.get(PATH).json() == existing.json()


def test_market_card_draft_reuses_explicit_keyed_card_confirmation(client, observation):
    address = "Musterstraße 24, 10115 Berlin"
    observation["jobs"][0]["posted_workplace_address"] = address
    accepted = client.put(PATH, json=observation)
    assert accepted.status_code == 200, accepted.text
    prepared = client.get(
        CARD_DRAFT,
        params={
            "file_sha256": accepted.json()["file_sha256"],
            "posting_id": "previous",
        },
    )
    assert prepared.status_code == 200, prepared.text
    candidate = prepared.json()
    assert client.get("/posting/import").json() == []
    assert client.get("/posting/card").json() == []

    source = {"kind": "url", "url": candidate["source_url"]}
    imported = client.post("/posting/import", json=source)
    assert imported.status_code == 201, imported.text
    request = {
        "creation_id": str(uuid4()),
        "import_key": imported.json()["import_key"],
        "posting": candidate["draft"]["postings"][0]["details"],
    }
    saved = client.post("/posting/card", json=request)
    assert saved.status_code == 201, saved.text
    assert saved.headers["Tracer-Card-Creation-Id"] == request["creation_id"]
    card = saved.json()
    read = client.get(f"/posting/card/{card['card_key']}")
    assert read.json() == card
    assert card["posting"] == request["posting"]
    assert card["posting"]["work_conditions"]["primary_address"] == {
        "value": address,
        "origin": "source",
    }
    receipt = client.get(f"/posting/card/{card['card_key']}/source-receipt")
    assert receipt.json()["source_url"] == candidate["source_url"]

    replay = client.post("/posting/card", json=request)
    assert replay.status_code == 200, replay.text
    assert replay.json() == card
    assert client.get("/posting/import").json() == [imported.json()]
    assert client.get("/posting/card").json() == [card]


def test_market_card_draft_resolves_legacy_and_deduplicated_urls(
    client, database_path, observation
):
    legacy = observation["jobs"][-1]
    direct = observation["jobs"][1]
    direct["source_record_url"] = direct["source_url"]
    saved = client.put(PATH, json=observation)
    assert saved.status_code == 200, saved.text
    digest = saved.json()["file_sha256"]
    with TestClient(create_app(database_path=database_path)) as reopened:
        for row in (legacy, direct):
            response = reopened.get(
                CARD_DRAFT,
                params={
                    "file_sha256": digest,
                    "posting_id": row["source_posting_id"],
                },
            )
            assert response.status_code == 200, response.text
            assert response.headers["cache-control"] == "no-store"
            details = response.json()["draft"]["postings"][0]["details"]
            if row is direct:
                assert details["identity"]["source"]["source_urls"] == [
                    direct["source_url"]
                ]
                assert details["work_conditions"]["source"]["source_urls"] == [
                    direct["source_url"]
                ]
            else:
                assert details["identity"]["source"]["source_urls"] == [
                    observation["source"]["url"],
                    legacy["source_url"],
                ]
                assert details["identity"]["company_name"] is None
                assert details["identity"]["published_on"] is None
                assert details["work_conditions"]["work_modes"] is None
                assert details["work_conditions"]["source"]["source_urls"] == []


def test_market_card_draft_binds_each_row_even_when_the_employer_url_matches(
    client, observation
):
    first, second = observation["jobs"][:2]
    second["source_url"] = first["source_url"]
    imported = client.put(PATH, json=observation)
    assert imported.status_code == 200, imported.text
    digest = imported.json()["file_sha256"]
    for row in (first, second):
        response = client.get(
            CARD_DRAFT,
            params={
                "file_sha256": digest,
                "posting_id": row["source_posting_id"],
            },
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["file_sha256"] == digest
        assert body["posting_id"] == row["source_posting_id"]
        assert body["source_url"] == first["source_url"]
        posting = body["draft"]["postings"][0]["details"]
        assert posting["identity"]["position_title"]["value"] == row["title"]


def test_market_card_draft_rejects_stale_snapshots_and_requires_exact_posting_ids(
    client, observation
):
    original = {"file_sha256": "0" * 64, "posting_id": "current"}
    assert_card_draft_error(
        client.get(CARD_DRAFT, params=original), 409, "market.card_draft_stale"
    )
    accepted = client.put(PATH, json=observation)
    assert accepted.status_code == 200, accepted.text
    original["file_sha256"] = accepted.json()["file_sha256"]
    assert_card_draft_error(
        client.get(CARD_DRAFT, params={**original, "posting_id": "Current"}),
        404,
        "market.card_draft_posting_missing",
    )
    observation["jobs"][1]["title"] = "Neue synthetische Stelle"
    replaced = client.put(PATH, json=observation)
    assert replaced.status_code == 200, replaced.text
    assert_card_draft_error(
        client.get(CARD_DRAFT, params=original), 409, "market.card_draft_stale"
    )
    current = client.get(
        CARD_DRAFT,
        params={**original, "file_sha256": replaced.json()["file_sha256"]},
    )
    assert current.status_code == 200, current.text
    current_draft = current.json()
    assert current_draft["file_sha256"] == replaced.json()["file_sha256"]
    assert current_draft["posting_id"] == original["posting_id"]
    identity = current_draft["draft"]["postings"][0]["details"]["identity"]
    assert identity["position_title"]["value"] == observation["jobs"][1]["title"]


@pytest.mark.parametrize(
    "params",
    [
        {"file_sha256": "PRIVATE malformed SHA", "posting_id": "PRIVATE input"},
        {"file_sha256": "A" * 64, "posting_id": "PRIVATE input"},
        {"posting_id": "PRIVATE posting only"},
        {"file_sha256": "0" * 64},
        {"file_sha256": "0" * 64, "posting_id": ""},
    ],
)
def test_market_card_draft_validation_does_not_echo_query(client, params):
    assert_card_draft_error(
        client.get(CARD_DRAFT, params=params), 422, "market.card_draft_invalid_request"
    )


def test_market_card_draft_does_not_recreate_a_removed_database(client, database_path):
    database_path.unlink()
    assert_card_draft_error(
        client.get(CARD_DRAFT, params={"file_sha256": "0" * 64, "posting_id": "demo"}),
        409,
        "market.card_draft_stale",
    )
    assert not database_path.exists()


def test_market_card_draft_corrupt_storage_preserves_safe_response(
    client, database_path, observation
):
    accepted = client.put(PATH, json=observation)
    assert accepted.status_code == 200, accepted.text
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute(
            "UPDATE market_observation SET payload_json = ?", ('{"PRIVATE":',)
        )
    assert_card_draft_error(
        client.get(
            CARD_DRAFT,
            params={
                "file_sha256": accepted.json()["file_sha256"],
                "posting_id": "current",
            },
        ),
        503,
        "market.storage_unavailable",
    )
