import json
import sqlite3
from contextlib import closing
from hashlib import sha256
from shutil import copyfile
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tests.api.factories import make_card_update_request
from tracer.api.app import create_app
from tracer.market.store import MarketObservationStore
from tracer.workspace_archive import export_workspace, restore_workspace


OBSERVATION = "/market/observation"
RELINK = f"{OBSERVATION}/relink"
CARD_ORIGIN = f"{OBSERVATION}/card-origin"
CARD_HISTORY = f"{OBSERVATION}/card-history"
CARDS = "/posting/card"
IMPORTS = "/posting/import"
JSON_HEADERS = {"content-type": "application/json"}
CARD_WORKSPACE_HEADER = "Tracer-Card-Edit-Workspace-File"
EXPECTED_CARD_WORKSPACE_HEADER = "Tracer-Expected-Card-Edit-Workspace-File"
ORIGIN_WORKSPACE_CHANGED = (409, {"detail": {"code": "market.card_origin_workspace_changed"}})
SOURCE_URL = "https://jobs.example.test/berlin-students"
RECORDS_URL = "https://bulletin.example.test/records"


@pytest.fixture
def database_path(tmp_path):
    return tmp_path / "tracer.sqlite3"


@pytest.fixture
def client(database_path):
    with TestClient(create_app(database_path=database_path)) as api:
        yield api


@pytest.fixture
def batch():
    return {
        "schema_version": 1,
        "observed_on": "2026-11-29",
        "source": {
            "name": "Synthetic licensed bulletin",
            "url": "https://bulletin.example.test/jobs",
            "reuse_basis": "licensed",
            "license_url": "https://bulletin.example.test/license",
            "attribution": "Synthetic publisher",
            "posting_id_namespace": "demo:students:v1",
        },
        "cohort": {
            "label": "Berlin student transport roles",
            "method_version": "1",
            "country_code": "DE",
        },
        "previous": {
            "start_on": "2026-11-15",
            "end_before": "2026-11-22",
            "complete": True,
        },
        "current": {
            "start_on": "2026-11-22",
            "end_before": "2026-11-29",
            "complete": True,
        },
        "jobs": [
            {
                "source_posting_id": posting_id,
                "title": title,
                "role": "Werkstudent",
                "employer": "Example Institute",
                "source_url": SOURCE_URL,
                "source_record_url": f"{RECORDS_URL}/{posting_id}",
                "published_on": "2026-11-24",
                "region": "DE-BE",
                "work_mode": "onsite",
                "posted_workplace_address": "Musterstraße 24, 10115 Berlin",
                "workplace": {
                    "latitude": 52.52,
                    "longitude": 13.41,
                    "label": "Berlin",
                    "precision": "city",
                    "source_url": "https://bulletin.example.test/places/berlin",
                },
            }
            for posting_id, title in [
                ("mobility", "Werkstudent Verkehrsdaten"),
                ("accessibility", "Werkstudent Barrierefreiheit"),
            ]
        ],
    }


def import_batch(client, batch, *, indent=None):
    raw = json.dumps(batch, indent=indent, ensure_ascii=False).encode()
    response = client.put(OBSERVATION, content=raw, headers=JSON_HEADERS)
    assert response.status_code == 200, response.text
    digest = sha256(raw).hexdigest()
    assert response.json()["file_sha256"] == digest
    return digest, raw


def create_observed_card(client, digest, posting_id):
    observed = {"file_sha256": digest, "posting_id": posting_id}
    draft = client.get(f"{OBSERVATION}/card-draft", params=observed)
    assert draft.status_code == 200, draft.text
    source_import = client.post(IMPORTS, json={"kind": "url", "url": SOURCE_URL})
    assert source_import.status_code == 201, source_import.text
    request = {
        "creation_id": str(uuid4()),
        "import_key": source_import.json()["import_key"],
        "observed_posting": observed,
        "posting": draft.json()["draft"]["postings"][0]["details"],
    }
    created = client.post(CARDS, json=request)
    assert created.status_code == 201, created.text
    card = created.json()
    assert created.headers["Tracer-Card-Creation-Id"] == request["creation_id"]
    assert created.headers["Tracer-Card-Creation-Key"] == card["card_key"]
    return card, request


def current_links(client):
    response = client.get(OBSERVATION)
    assert response.status_code == 200, response.text
    jobs = response.json()["jobs"]
    return {row["source_posting_id"]: row["card_key"] for row in jobs}


def market_state(client, cards):
    paths = [
        CARDS,
        IMPORTS,
        "/home/activity?from=2000-01-01T00:00:00Z&to=2100-01-01T00:00:00Z",
        *(f"{CARDS}/{card['card_key']}/source-receipt" for card in cards),
    ]
    state = []
    for path in paths:
        response = client.get(path)
        assert response.status_code == 200, response.text
        state.append(response.json())
    return state


def card_origin(client, card_key):
    response = client.get(f"{CARD_ORIGIN}/{card_key}")
    assert response.status_code == 200, response.text
    assert response.headers["Cache-Control"] == "no-store"
    return response.json()


def test_card_origin_resolves_only_the_exact_current_direct_or_relinked_card(
    client, database_path, batch,
):
    assert card_origin(client, uuid4()) is None
    # The common displayed name and URL cannot identify the exact observation.
    batch["jobs"][1]["title"] = batch["jobs"][0]["title"]
    original, _ = import_batch(client, batch)
    first, _ = create_observed_card(client, original, "mobility")
    sibling, _ = create_observed_card(client, original, "accessibility")
    first_key, sibling_key = first["card_key"], sibling["card_key"]
    before = database_path.read_bytes()
    assert card_origin(client, first_key) == {
        "file_sha256": original, "posting_id": "mobility", "card_key": first_key,
    }
    assert card_origin(client, sibling_key) == {
        "file_sha256": original, "posting_id": "accessibility", "card_key": sibling_key,
    }
    assert card_origin(client, uuid4()) is None
    assert database_path.read_bytes() == before

    active, _ = import_batch(client, batch, indent=2)
    assert active != original
    assert card_origin(client, first_key) is None
    assert card_origin(client, sibling_key) is None
    relinked = client.put(RELINK, params={
        "file_sha256": active, "posting_id": "mobility",
        "original_file_sha256": original, "card_key": first_key,
    })
    assert relinked.status_code == 200, relinked.text
    with TestClient(create_app(database_path=database_path)) as reopened:
        assert card_origin(reopened, first_key) == {
            "file_sha256": active, "posting_id": "mobility", "card_key": first_key,
        }
        assert card_origin(reopened, sibling_key) is None
        assert reopened.delete(f"{CARDS}/{first_key}").status_code == 204
        assert card_origin(reopened, first_key) is None


def test_card_origin_ignores_a_live_card_hint_in_an_uploaded_observation(client, batch):
    original, _ = import_batch(client, batch)
    card, _ = create_observed_card(client, original, "mobility")
    card_key = card["card_key"]
    batch["jobs"][1]["card_key"] = card_key
    active, _ = import_batch(client, batch)
    assert active != original
    assert current_links(client)["accessibility"] == card_key
    assert card_origin(client, card_key) is None


def test_scoped_card_origin_does_not_read_a_replacement_file_and_retries_the_original(
    client, database_path, batch,
):
    digest, _ = import_batch(client, batch)
    card, _ = create_observed_card(client, digest, "mobility")
    key = card["card_key"]
    path = f"{CARD_ORIGIN}/{key}"
    saved = client.get(f"{CARDS}/{key}")
    assert (saved.status_code, saved.json()) == (200, card)
    scope = saved.headers[CARD_WORKSPACE_HEADER]
    expected = {EXPECTED_CARD_WORKSPACE_HEADER: scope, "Origin": "http://localhost:5173"}
    before = database_path.read_bytes()
    displaced = database_path.with_name("original.sqlite3")
    replacement = database_path.with_name("replacement.sqlite3")
    copyfile(database_path, replacement)
    assert replacement.read_bytes() == before
    database_path.replace(displaced)
    replacement.replace(database_path)
    try:
        rejected = client.get(path, headers=expected)
        assert database_path.read_bytes() == displaced.read_bytes() == before
    finally:
        database_path.replace(replacement)
        displaced.replace(database_path)

    assert (rejected.status_code, rejected.json()) == ORIGIN_WORKSPACE_CHANGED
    assert rejected.headers["Cache-Control"] == "no-store"
    assert CARD_WORKSPACE_HEADER not in rejected.headers
    returned = client.get(path, headers=expected)
    assert (returned.status_code, returned.json()) == (200, {
        "file_sha256": digest, "posting_id": "mobility", "card_key": key,
    })
    assert returned.headers[CARD_WORKSPACE_HEADER] == scope
    assert returned.headers["Cache-Control"] == "no-store"
    assert CARD_WORKSPACE_HEADER in returned.headers["Access-Control-Expose-Headers"]
    assert database_path.read_bytes() == replacement.read_bytes() == before


def test_scoped_card_source_reads_and_records_stay_with_the_original_database(client, database_path, batch):
    digest, _ = import_batch(client, batch)
    card, _ = create_observed_card(client, digest, "mobility")
    key = card["card_key"]
    card_path = f"{CARDS}/{key}"
    checks_path = f"{card_path}/source-checks"
    source_paths = (f"{card_path}/source-receipt", f"{CARD_HISTORY}/{key}", checks_path)
    scope = client.get(card_path).headers[CARD_WORKSPACE_HEADER]
    expected = {EXPECTED_CARD_WORKSPACE_HEADER: scope, "Origin": "http://localhost:5173"}
    before = database_path.read_bytes()
    replacement = database_path.with_name("copy.sqlite3")
    displaced = database_path.with_name("original.sqlite3")
    copyfile(database_path, replacement)
    copied_check = {"check_id": str(uuid4()), "result": "not_listed"}
    with TestClient(create_app(database_path=replacement)) as copy:
        other_card = copy.get(card_path)
        assert other_card.json() == card
        assert other_card.headers[CARD_WORKSPACE_HEADER] != scope
        assert copy.post(checks_path, json=copied_check).status_code == 201
    copy_before = replacement.read_bytes()

    check = {"check_id": str(uuid4()), "result": "listed"}
    mutation_path = f"{checks_path}/workspace-record"
    assert client.post(mutation_path, json=check).status_code == 422
    assert client.post(checks_path, headers=expected, json=check).status_code == 409
    database_path.replace(displaced)
    replacement.replace(database_path)
    try:
        for response in (
            *(client.get(path, headers=expected) for path in source_paths),
            client.post(mutation_path, json=check, headers=expected),
        ):
            assert response.status_code == 409, response.text
            assert response.json() == {"detail": "posting.card_edit_workspace_changed"}
            assert CARD_WORKSPACE_HEADER not in response.headers
        assert database_path.read_bytes() == copy_before
        assert displaced.read_bytes() == before
    finally:
        database_path.replace(replacement)
        displaced.replace(database_path)

    receipt, history, checks = [client.get(path, headers=expected) for path in source_paths]
    for response in (receipt, history, checks):
        assert response.status_code == 200, response.text
        assert response.headers[CARD_WORKSPACE_HEADER] == scope
        assert CARD_WORKSPACE_HEADER in response.headers["Access-Control-Expose-Headers"]
    assert receipt.json()["card_key"] == key
    assert receipt.json()["import_key"] == card["import_key"]
    assert "import_key" not in client.get(source_paths[0]).json()
    assert history.json()["file_sha256"] == digest
    assert checks.json() == []

    recorded = client.post(mutation_path, json=check, headers=expected)
    assert recorded.status_code == 201, recorded.text
    assert recorded.headers[CARD_WORKSPACE_HEADER] == scope
    replay = client.post(mutation_path, json=check, headers=expected)
    assert replay.status_code == 200, replay.text
    assert replay.json() == recorded.json()
    assert client.get(checks_path, headers=expected).json() == [recorded.json()]
    saved_ids = []
    for database in (database_path, replacement):
        with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as connection:
            saved_ids.append(connection.execute("SELECT check_id, result FROM posting_source_checks").fetchall())
    assert saved_ids == [[(check["check_id"], "listed")], [(copied_check["check_id"], "not_listed")]]
    assert replacement.read_bytes() == copy_before


def test_card_origin_rejects_a_wrong_scope_and_preserves_the_unscoped_contract(client, batch):
    digest, _ = import_batch(client, batch)
    card, _ = create_observed_card(client, digest, "mobility")
    key = card["card_key"]
    path = f"{CARD_ORIGIN}/{key}"
    scope = client.get(f"{CARDS}/{key}").headers[CARD_WORKSPACE_HEADER]
    wrong_scope = ("b" if scope.startswith("a") else "a") * 64
    assert card_origin(client, key) == {
        "file_sha256": digest, "posting_id": "mobility", "card_key": key,
    }
    rejected = client.get(path, headers={EXPECTED_CARD_WORKSPACE_HEADER: wrong_scope})
    assert (rejected.status_code, rejected.json()) == ORIGIN_WORKSPACE_CHANGED
    assert rejected.headers["Cache-Control"] == "no-store"
    assert CARD_WORKSPACE_HEADER not in rejected.headers
    absent = client.get(f"{CARD_ORIGIN}/{uuid4()}", headers={EXPECTED_CARD_WORKSPACE_HEADER: scope})
    assert (absent.status_code, absent.json()) == (200, None)
    assert absent.headers[CARD_WORKSPACE_HEADER] == scope
    assert absent.headers["Cache-Control"] == "no-store"


def test_scoped_destination_rechecks_workspace_after_a_verified_card_origin(client, database_path, batch):
    digest, _ = import_batch(client, batch)
    card, _ = create_observed_card(client, digest, "mobility")
    key = card["card_key"]
    scope = client.get(f"{CARDS}/{key}").headers[CARD_WORKSPACE_HEADER]
    headers = {EXPECTED_CARD_WORKSPACE_HEADER: scope, "Origin": "http://localhost:5173"}
    origin = client.get(f"{CARD_ORIGIN}/{key}", headers=headers)
    assert (origin.status_code, origin.json()) == (200, {
        "file_sha256": digest, "posting_id": "mobility", "card_key": key,
    })
    assert origin.headers[CARD_WORKSPACE_HEADER] == scope
    unscoped = client.get(OBSERVATION)
    assert unscoped.status_code == 200
    assert CARD_WORKSPACE_HEADER not in unscoped.headers
    batch_before = unscoped.json()
    assert batch_before["jobs"][0]["card_key"] == key

    before = database_path.read_bytes()
    displaced = database_path.with_name("verified-original.sqlite3")
    replacement = database_path.with_name("copy-before-market.sqlite3")
    copyfile(database_path, replacement)
    assert replacement.read_bytes() == before
    database_path.replace(displaced)
    replacement.replace(database_path)
    try:
        rejected = client.get(OBSERVATION, headers=headers)
        assert database_path.read_bytes() == displaced.read_bytes() == before
    finally:
        database_path.replace(replacement)
        displaced.replace(database_path)

    assert (rejected.status_code, rejected.json()) == (
        409, {"detail": {"code": "market.observation_workspace_changed"}},
    )
    assert rejected.headers["Cache-Control"] == "no-store"
    assert CARD_WORKSPACE_HEADER not in rejected.headers
    retried = client.get(OBSERVATION, headers=headers)
    assert (retried.status_code, retried.json()) == (200, batch_before)
    assert retried.headers[CARD_WORKSPACE_HEADER] == scope
    assert retried.headers["Cache-Control"] == "no-store"
    assert CARD_WORKSPACE_HEADER in retried.headers["Access-Control-Expose-Headers"]
    assert database_path.read_bytes() == replacement.read_bytes() == before


def test_card_origin_returns_null_when_two_current_rows_claim_one_card(client, batch, monkeypatch):
    import_batch(client, batch)
    card_key = uuid4()
    links = {"mobility": card_key, "accessibility": card_key}
    monkeypatch.setattr(
        MarketObservationStore, "linked_cards", staticmethod(lambda _connection, _digest: links),
    )
    assert card_origin(client, card_key) is None


def test_card_origin_hides_invalid_parameters_and_observation_read_errors(client, database_path, batch):
    invalid = client.get(f"{CARD_ORIGIN}/not-a-card")
    assert invalid.status_code == 422
    assert invalid.json() == {"detail": {"code": "market.card_origin_invalid_request"}}
    assert invalid.headers["Cache-Control"] == "no-store"

    import_batch(client, batch)
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute("UPDATE market_observation SET payload_json = '{}'")
    unavailable = client.get(f"{CARD_ORIGIN}/{uuid4()}")
    assert unavailable.status_code == 503
    assert unavailable.json() == {"detail": {"code": "market.storage_unavailable"}}
    assert unavailable.headers["Cache-Control"] == "no-store"


def card_history(client, card_key):
    response = client.get(f"{CARD_HISTORY}/{card_key}")
    assert response.status_code == 200, response.text
    assert response.headers["Cache-Control"] == "no-store"
    return response.json()


def test_card_history_reads_exact_original_evidence_after_active_batch_changes(client, database_path, batch):
    batch["jobs"][1]["title"] = batch["jobs"][0]["title"]
    batch["jobs"][1]["published_on"] = None
    original, _ = import_batch(client, batch)
    first, _ = create_observed_card(client, original, "mobility")
    sibling, _ = create_observed_card(client, original, "accessibility")
    active, _ = import_batch(client, batch, indent=4)
    assert active != original
    aliased = client.put(RELINK, params={
        "file_sha256": active, "posting_id": "mobility",
        "original_file_sha256": original, "card_key": first["card_key"],
    })
    assert aliased.status_code == 200, aliased.text
    assert card_history(client, first["card_key"])["file_sha256"] == original

    batch["observed_on"] = "2026-11-30"
    batch["source"]["name"] = "Synthetic bulletin, replacement"
    batch["jobs"][0]["source_record_url"] = f"{RECORDS_URL}/replacement"
    latest, _ = import_batch(client, batch)
    assert len({original, active, latest}) == 3
    with TestClient(create_app(database_path=database_path)) as reopened:
        before = database_path.read_bytes()
        for card, posting_id, published_on in (
            (first, "mobility", "2026-11-24"), (sibling, "accessibility", None),
        ):
            card_key = card["card_key"]
            assert card_origin(reopened, card_key) is None
            assert card_history(reopened, card_key) == {
                "file_sha256": original,
                "posting_id": posting_id,
                "card_key": card_key,
                "evidence": {
                    "observed_on": "2026-11-29",
                    "published_on": published_on,
                    "source_name": "Synthetic licensed bulletin",
                    "source_url": "https://bulletin.example.test/jobs",
                    "source_record_url": f"{RECORDS_URL}/{posting_id}",
                    "posting_url": SOURCE_URL,
                },
            }
        assert database_path.read_bytes() == before
        assert reopened.delete(f"{CARDS}/{sibling['card_key']}").status_code == 204
        assert card_history(reopened, sibling["card_key"]) is None


def test_card_history_reads_retained_legacy_observation_without_writing(client, database_path, batch):
    assert card_history(client, uuid4()) is None
    original, _ = import_batch(client, batch)
    observed_card, body = create_observed_card(client, original, "mobility")
    ordinary = {key: value for key, value in body.items() if key != "observed_posting"}
    ordinary["creation_id"] = str(uuid4())
    created = client.post(CARDS, json=ordinary)
    assert created.status_code == 201, created.text
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute("DROP TABLE market_observation_relink_evidence")

    observed_key = observed_card["card_key"]
    with TestClient(create_app(database_path=database_path)) as reopened:
        before = database_path.read_bytes()
        assert card_origin(reopened, observed_key)["file_sha256"] == original
        assert card_history(reopened, observed_key) == {
            "file_sha256": original,
            "posting_id": "mobility",
            "card_key": observed_key,
            "evidence": {
                "observed_on": batch["observed_on"],
                "published_on": batch["jobs"][0]["published_on"],
                "source_name": batch["source"]["name"],
                "source_url": batch["source"]["url"],
                "source_record_url": batch["jobs"][0]["source_record_url"],
                "posting_url": SOURCE_URL,
            },
        }
        assert card_history(reopened, created.json()["card_key"]) is None
        assert database_path.read_bytes() == before


def test_card_history_does_not_use_unrelated_active_observation_as_legacy_evidence(client, database_path, batch):
    original, _ = import_batch(client, batch)
    card, _ = create_observed_card(client, original, "mobility")
    batch["observed_on"] = "2026-11-30"
    batch["source"]["name"] = "Other synthetic source"
    active, _ = import_batch(client, batch)
    assert active != original
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute(
            "DELETE FROM market_observation_relink_evidence WHERE file_sha256 = ?",
            (original,),
        )
    before = database_path.read_bytes()
    assert card_history(client, card["card_key"]) == {
        "file_sha256": original,
        "posting_id": "mobility",
        "card_key": card["card_key"],
        "evidence": None,
    }
    assert database_path.read_bytes() == before


@pytest.mark.parametrize(
    ("path", "value"),
    [("$.file_sha256", "0" * 64), ("$.jobs[0].title", "Unverified title (DEMO)")],
    ids=["digest-mismatch", "frozen-card-mismatch"],
)
def test_card_history_rejects_inconsistent_legacy_observation(client, database_path, batch, path, value):
    original, _ = import_batch(client, batch)
    card, _ = create_observed_card(client, original, "mobility")
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute("DROP TABLE market_observation_relink_evidence")
        connection.execute(
            "UPDATE market_observation SET payload_json = json_set(payload_json, ?, ?)",
            (path, value),
        )
    before = database_path.read_bytes()
    unavailable = client.get(f"{CARD_HISTORY}/{card['card_key']}")
    assert_relink_error(unavailable, 503, "market.storage_unavailable")
    assert unavailable.headers["Cache-Control"] == "no-store"
    assert database_path.read_bytes() == before


@pytest.mark.parametrize("corruption", [
    "UPDATE market_observation_relink_evidence SET raw_json = X'7B7D'",
    "UPDATE posting_card_creation_receipts SET request_hash = 'incorrect'",
    "UPDATE posting_cards SET original_payload_json = '{}'",
    "UPDATE market_observation_card_links SET posting_id = 'different'",
], ids=["raw-evidence", "receipt-hash", "original-card", "posting-id"])
def test_card_history_fails_closed_when_original_record_is_inconsistent(client, database_path, batch, corruption):
    original, _ = import_batch(client, batch)
    card, _ = create_observed_card(client, original, "mobility")
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute(corruption)
    before = database_path.read_bytes()
    unavailable = client.get(f"{CARD_HISTORY}/{card['card_key']}")
    assert unavailable.status_code == 503
    assert unavailable.json() == {"detail": {"code": "market.storage_unavailable"}}
    assert unavailable.headers["Cache-Control"] == "no-store"
    assert database_path.read_bytes() == before


def test_card_history_rejects_an_invalid_uuid_without_caching(client):
    invalid = client.get(f"{CARD_HISTORY}/not-a-card")
    assert invalid.status_code == 422
    assert invalid.json() == {"detail": {"code": "market.card_history_invalid_request"}}
    assert invalid.headers["Cache-Control"] == "no-store"


def test_relink_reformatted_observation_preserves_exact_same_url_cards_and_receipts(
    client, database_path, batch
):
    original, _ = import_batch(client, batch)
    mobility, mobility_request = create_observed_card(client, original, "mobility")
    accessibility, accessibility_request = create_observed_card(
        client, original, "accessibility"
    )
    cards = [mobility, accessibility]
    state = market_state(client, cards)
    assert len(state[0]) == len(state[1]) == 2
    assert [event["kind"] for event in state[2]["events"]] == ["card_saved"] * 2
    assert mobility["card_key"] != accessibility["card_key"]
    active, _ = import_batch(client, batch, indent=4)
    assert active != original
    assert current_links(client) == {"mobility": None, "accessibility": None}

    candidates = {}
    for row, card in zip(batch["jobs"], cards, strict=True):
        params = {"file_sha256": active, "posting_id": row["source_posting_id"]}
        review = client.get(RELINK, params=params)
        assert review.status_code == 200, review.text
        assert review.json() == {
            **params,
            "original_file_sha256": original,
            "card_key": card["card_key"],
            "observed_on": batch["observed_on"],
            "original_observed_on": batch["observed_on"],
            "card_title": row["title"],
            "equivalence": "formatting_only",
        }
        candidates[row["source_posting_id"]] = review.json()
    assert current_links(client) == {"mobility": None, "accessibility": None}
    assert market_state(client, cards) == state

    mobility_link = {
        "file_sha256": active,
        "posting_id": "mobility",
        "original_file_sha256": original,
        "card_key": mobility["card_key"],
    }
    assert_relink_error(
        client.put(
            RELINK, params={**mobility_link, "card_key": accessibility["card_key"]}
        ),
        409,
        "market.relink_unavailable",
    )
    linked = client.put(RELINK, params=mobility_link)
    assert linked.status_code == 200, linked.text
    assert linked.json() == candidates["mobility"]
    assert current_links(client) == {
        "mobility": mobility["card_key"],
        "accessibility": None,
    }
    with TestClient(create_app(database_path=database_path)) as reopened:
        replay = reopened.put(RELINK, params=mobility_link)
        assert replay.status_code == 200, replay.text
        assert replay.json() == linked.json()
        accessibility_link = {
            **mobility_link,
            "posting_id": "accessibility",
            "card_key": accessibility["card_key"],
        }
        other = reopened.put(RELINK, params=accessibility_link)
        assert other.status_code == 200, other.text
        assert other.json() == candidates["accessibility"]
        expected = {
            posting_id: value["card_key"] for posting_id, value in candidates.items()
        }
        assert current_links(reopened) == expected
        for original_request, card in [
            (mobility_request, mobility),
            (accessibility_request, accessibility),
        ]:
            replay = reopened.post(CARDS, json=original_request)
            assert replay.status_code == 200, replay.text
            assert replay.json() == card
            assert (
                replay.headers["Tracer-Card-Creation-Id"]
                == original_request["creation_id"]
            )
            assert replay.headers["Tracer-Card-Creation-Key"] == card["card_key"]
        assert market_state(reopened, cards) == state

        reactivated, _ = import_batch(reopened, batch)
        assert reactivated == original
        assert current_links(reopened) == expected
        reactivated, _ = import_batch(reopened, batch, indent=4)
        assert reactivated == active
        assert current_links(reopened) == expected

        third, _ = import_batch(reopened, batch, indent=8)
        third_params = {"file_sha256": third, "posting_id": "mobility"}
        review = reopened.get(RELINK, params=third_params)
        assert review.status_code == 200, review.text
        assert review.json() == {**candidates["mobility"], **third_params}
        assert current_links(reopened) == {"mobility": None, "accessibility": None}

        deleted = reopened.delete(f"{CARDS}/{mobility['card_key']}")
        assert deleted.status_code == 204, deleted.text
        delete_replay = reopened.post(CARDS, json=mobility_request)
        assert delete_replay.status_code == 410, delete_replay.text
        assert delete_replay.json() == {"detail": "posting.card_creation_gone"}
        for indent in (None, 4):
            import_batch(reopened, batch, indent=indent)
            assert current_links(reopened) == {
                "mobility": None,
                "accessibility": accessibility["card_key"],
            }


def test_relink_reordered_jobs_retains_exact_notes_receipts_and_archive(
    client, database_path, tmp_path, batch,
):
    batch["jobs"][1]["title"] = batch["jobs"][0]["title"]
    original, original_raw = import_batch(client, batch)
    first, first_request = create_observed_card(client, original, "mobility")
    sibling, _ = create_observed_card(client, original, "accessibility")
    first_path = f"{CARDS}/{first['card_key']}"
    notes = "Vor der Bewerbung nach den Aufgaben fragen."
    noted = client.patch(first_path, json=make_card_update_request(
        changed_fields=["user_notes"], expected_revision=0, user_notes=notes,
    ))
    assert noted.status_code == 200, noted.text
    assert noted.json()["user_notes"] == notes
    cards = [first, sibling]
    state = market_state(client, cards)

    batch["jobs"].reverse()
    active, active_raw = import_batch(client, batch)
    assert active != original
    assert list(current_links(client)) == ["accessibility", "mobility"]
    assert current_links(client) == {"accessibility": None, "mobility": None}

    for posting_id, card in zip(("mobility", "accessibility"), cards, strict=True):
        params = {"file_sha256": active, "posting_id": posting_id}
        reviewed = client.get(RELINK, params=params)
        assert reviewed.status_code == 200, reviewed.text
        assert reviewed.json() == {
            **params,
            "original_file_sha256": original,
            "card_key": card["card_key"],
            "card_title": batch["jobs"][0]["title"],
            "original_observed_on": batch["observed_on"],
            "observed_on": batch["observed_on"],
            "equivalence": "same_accepted_facts",
        }
        assert current_links(client)[posting_id] is None
        confirmed = client.put(RELINK, params={
            **params, "original_file_sha256": original, "card_key": card["card_key"],
        })
        assert confirmed.status_code == 200, confirmed.text
        assert confirmed.json() == reviewed.json()
    assert market_state(client, cards) == state

    archive = tmp_path / "reordered.tracer-workspace"
    destination = tmp_path / "restored"
    export_workspace(database_path, archive)
    restore_workspace(archive, destination)
    moved = destination / "tracer.sqlite3"
    with TestClient(create_app(database_path=moved)) as reopened:
        assert current_links(reopened) == {
            "accessibility": sibling["card_key"], "mobility": first["card_key"],
        }
        assert reopened.get(f"{first_path}/original").json() == first
        replay = reopened.post(CARDS, json=first_request)
        assert replay.status_code == 200, replay.text
        assert replay.json() == noted.json()
        assert card_history(reopened, first["card_key"])["evidence"]["source_record_url"] == f"{RECORDS_URL}/mobility"
        assert market_state(reopened, cards) == state
    with closing(sqlite3.connect(moved)) as connection:
        assert dict(connection.execute(
            "SELECT file_sha256, raw_json FROM market_observation_relink_evidence",
        )) == {original: original_raw, active: active_raw}

    # Reordering must not ignore evidence changes in a same-URL sibling.
    batch["jobs"][0]["source_record_url"] = f"{RECORDS_URL}/changed"
    altered, _ = import_batch(client, batch)
    assert client.get(RELINK, params={"file_sha256": altered, "posting_id": "mobility"}).json() is None
    assert market_state(client, cards) == state


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("posted_workplace_address", "Andere Straße 7, 10115 Berlin"),
        ("source_record_url", "https://bulletin.example.test/records/new-source"),
    ],
)
def test_relink_rejects_changed_workplace_or_source_evidence(
    client, batch, field, value
):
    original, original_raw = import_batch(client, batch)
    card, _ = create_observed_card(client, original, "mobility")
    state = market_state(client, [card])
    batch["jobs"][0][field] = value
    active, _ = import_batch(client, batch)
    review_params = {"file_sha256": active, "posting_id": "mobility"}
    review = client.get(RELINK, params=review_params)
    assert review.status_code == 200, review.text
    assert review.json() is None
    review = client.post(
        RELINK, params=review_params, content=original_raw, headers=JSON_HEADERS
    )
    assert review.status_code == 200, review.text
    assert review.json() is None
    refused = client.put(
        RELINK,
        params={
            **review_params,
            "original_file_sha256": original,
            "card_key": card["card_key"],
        },
        content=original_raw,
        headers=JSON_HEADERS,
    )
    assert_relink_error(refused, 409, "market.relink_unavailable")
    assert current_links(client) == {"mobility": None, "accessibility": None}
    assert market_state(client, [card]) == state


def assert_relink_error(response, status, code):
    assert response.status_code == status, response.text
    assert response.json() == {"detail": {"code": code}}


def test_relink_legacy_review_requires_original_bytes_without_saving_until_link(
    client, database_path, batch
):
    original, original_raw = import_batch(client, batch)
    card, request = create_observed_card(client, original, "mobility")
    observed_state = market_state(client, [card])
    active, active_raw = import_batch(client, batch, indent=4)

    # Reproduce an older workspace that retained original links but no proof.
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute(
            "DELETE FROM market_observation_relink_evidence WHERE file_sha256 = ?",
            (original,),
        )

    params = {"file_sha256": active, "posting_id": "mobility"}
    review = client.get(RELINK, params=params)
    assert review.status_code == 200, review.text
    assert review.json() is None
    for raw in (active_raw, b" " + original_raw):
        wrong_checksum = client.post(
            RELINK, params=params, content=raw, headers=JSON_HEADERS
        )
        assert wrong_checksum.status_code == 200, wrong_checksum.text
        assert wrong_checksum.json() is None
    correct_file = client.post(
        RELINK, params=params, content=original_raw, headers=JSON_HEADERS
    )
    assert correct_file.status_code == 200, correct_file.text
    assert correct_file.json() == {
        **params,
        "original_file_sha256": original,
        "card_key": card["card_key"],
        "original_observed_on": batch["observed_on"],
        "observed_on": batch["observed_on"],
        "card_title": batch["jobs"][0]["title"],
        "equivalence": "formatting_only",
    }
    assert client.get(RELINK, params=params).json() is None
    assert current_links(client) == {"mobility": None, "accessibility": None}
    assert market_state(client, [card]) == observed_state

    link = {**params, "original_file_sha256": original, "card_key": card["card_key"]}
    assert_relink_error(
        client.put(RELINK, params=link, content=active_raw, headers=JSON_HEADERS),
        409,
        "market.relink_unavailable",
    )
    confirmed = client.put(
        RELINK, params=link, content=original_raw, headers=JSON_HEADERS
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json() == correct_file.json()
    with TestClient(create_app(database_path=database_path)) as reopened:
        assert current_links(reopened) == {
            "mobility": card["card_key"],
            "accessibility": None,
        }
        replay = reopened.put(RELINK, params=link)
        assert replay.status_code == 200, replay.text
        assert replay.json() == confirmed.json()
        replay = reopened.post(CARDS, json=request)
        assert replay.status_code == 200, replay.text
        assert replay.json() == card
        assert market_state(reopened, [card]) == observed_state


def test_relink_rechecks_stale_occupied_and_deleted_targets(client, batch):
    original, _ = import_batch(client, batch)
    prior, _ = create_observed_card(client, original, "mobility")
    before, _ = import_batch(client, batch, indent=2)
    params = {"file_sha256": before, "posting_id": "mobility"}
    link = {**params, "original_file_sha256": original, "card_key": prior["card_key"]}
    review = client.get(RELINK, params=params)
    assert review.status_code == 200, review.text
    assert review.json()["card_key"] == prior["card_key"]

    active, _ = import_batch(client, batch, indent=4)
    assert_relink_error(client.get(RELINK, params=params), 409, "market.relink_stale")
    assert_relink_error(client.put(RELINK, params=link), 409, "market.relink_stale")
    assert_relink_error(
        client.get(RELINK, params={"file_sha256": active, "posting_id": "missing"}),
        404,
        "market.relink_posting_missing",
    )
    link["file_sha256"] = active
    occupant, _ = create_observed_card(client, active, "mobility")
    state = market_state(client, [prior, occupant])
    assert_relink_error(client.put(RELINK, params=link), 409, "market.relink_occupied")
    assert current_links(client) == {
        "mobility": occupant["card_key"],
        "accessibility": None,
    }
    assert market_state(client, [prior, occupant]) == state

    for card in (occupant, prior):
        deleted = client.delete(f"{CARDS}/{card['card_key']}")
        assert deleted.status_code == 204, deleted.text
    assert_relink_error(
        client.put(RELINK, params=link), 409, "market.relink_unavailable"
    )
    assert current_links(client) == {"mobility": None, "accessibility": None}
    assert client.get(CARDS).json() == []


def test_relink_marks_equal_accepted_facts_when_raw_json_values_differ(client, batch):
    original, _ = import_batch(client, batch)
    card, _ = create_observed_card(client, original, "mobility")

    # Both an omitted industry and an explicit null accept as an unknown industry.
    batch["jobs"][0]["industry"] = None
    active, _ = import_batch(client, batch)
    params = {"file_sha256": active, "posting_id": "mobility"}
    review = client.get(RELINK, params=params)
    assert review.status_code == 200, review.text
    assert review.json() == {
        **params,
        "original_file_sha256": original,
        "card_key": card["card_key"],
        "observed_on": batch["observed_on"],
        "original_observed_on": batch["observed_on"],
        "card_title": batch["jobs"][0]["title"],
        "equivalence": "same_accepted_facts",
    }
    assert current_links(client) == {"mobility": None, "accessibility": None}


def test_relink_refuses_two_equivalent_original_cards_for_one_posting(client, batch):
    original, original_raw = import_batch(client, batch)
    first, _ = create_observed_card(client, original, "mobility")
    second_digest, _ = import_batch(client, batch, indent=2)
    second, _ = create_observed_card(client, second_digest, "mobility")
    active, _ = import_batch(client, batch, indent=4)
    expected = market_state(client, [first, second])
    params = {"file_sha256": active, "posting_id": "mobility"}
    review = client.get(RELINK, params=params)
    assert review.status_code == 200, review.text
    assert review.json() is None
    review = client.post(
        RELINK, params=params, content=original_raw, headers=JSON_HEADERS
    )
    assert review.status_code == 200, review.text
    assert review.json() is None
    for digest, card in [(original, first), (second_digest, second)]:
        assert_relink_error(
            client.put(
                RELINK,
                params={
                    **params,
                    "original_file_sha256": digest,
                    "card_key": card["card_key"],
                },
            ),
            409,
            "market.relink_unavailable",
        )
    assert current_links(client) == {"mobility": None, "accessibility": None}
    assert market_state(client, [first, second]) == expected
