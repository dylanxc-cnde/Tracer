import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from shutil import copyfile
from threading import Barrier
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tests.api.factories import make_card_update_request, make_posting_details
from tracer.api.app import create_app
from tracer.home.store import HomeStore
from tracer.workspace_archive import (
    DATABASE_FILENAME,
    export_workspace,
    restore_workspace,
)


@pytest.fixture
def database(tmp_path):
    return tmp_path / "tracer.db"


WORKSPACE_PATH = "/posting/card-creation-workspace"
RECEIPT_PATH = "/posting/card/creation-receipt"
WORKSPACE_FILE_HEADER = "Tracer-Card-Creation-Workspace-File"
EDIT_WORKSPACE_FILE_HEADER = "Tracer-Card-Edit-Workspace-File"


def create_request(client, *, bind_workspace=False, bind_file=False):
    imported = client.post(
        "/posting/import",
        json={"kind": "text", "text": "Werkstudent:in Verkehr (DEMO)"},
        headers={"Origin": "http://127.0.0.1:5173"}
        if bind_workspace or bind_file
        else None,
    )
    assert imported.status_code == 201, imported.text
    request = {
        "import_key": imported.json()["import_key"],
        "posting": make_posting_details().model_dump(mode="json"),
        "creation_id": str(uuid4()),
    }
    if bind_workspace:
        workspace_header = "Tracer-Card-Creation-Workspace"
        assert workspace_header in imported.headers["Access-Control-Expose-Headers"]
        request["expected_workspace_id"] = imported.headers[workspace_header]
        settings = client.get("/settings")
        assert (
            request["expected_workspace_id"]
            == settings.headers["X-Tracer-Profile-Workspace"]
        )
    if bind_file:
        assert (
            WORKSPACE_FILE_HEADER in imported.headers["Access-Control-Expose-Headers"]
        )
        request["expected_workspace_file"] = imported.headers[WORKSPACE_FILE_HEADER]
        identity = client.get(WORKSPACE_PATH)
        assert identity.status_code == 200, identity.text
        assert identity.headers["Cache-Control"] == "no-store"
        assert identity.json() == {
            "workspace_id": imported.headers["Tracer-Card-Creation-Workspace"],
            "workspace_file": request["expected_workspace_file"],
        }
        assert (
            identity.json()["workspace_file"]
            == client.get("/settings").headers["X-Tracer-Profile-Workspace-File"]
        )
    return request


def saved_activity(client):
    response = client.get(
        "/home/activity",
        params={"from": "2000-01-01T00:00:00Z", "to": "2100-01-01T00:00:00Z"},
    )
    assert response.status_code == 200, response.text
    return [
        row["card_key"]
        for row in response.json()["events"]
        if row["kind"] == "card_saved"
    ]


def test_card_attempt_replays_after_restart_without_changing_current_card(database):
    with TestClient(create_app(database_path=database)) as client:
        request = create_request(client)
        created = client.post("/posting/card", json=request)
        assert created.status_code == 201, created.text
        first = created.json()
        route = f"/posting/card/{first['card_key']}"
        edit_workspace = created.headers[EDIT_WORKSPACE_FILE_HEADER]
        assert edit_workspace == client.get(route).headers[EDIT_WORKSPACE_FILE_HEADER]
        changed = client.patch(
            route,
            json=make_card_update_request(
                expected_revision=0,
                changed_fields=["user_notes"],
                user_notes="Beim Gespräch Arbeitszeit nachfragen.",
            ),
        )
        assert changed.status_code == 200, changed.text
        assert (
            client.delete(f"/posting/import/{request['import_key']}").status_code == 204
        )

    with TestClient(create_app(database_path=database)) as client:
        replay = client.post(
            "/posting/card",
            json={**request, "posting_alias": None, "user_notes": None, "tags": []},
        )
        assert replay.status_code == 200, replay.text
        assert replay.headers[EDIT_WORKSPACE_FILE_HEADER] == edit_workspace
        assert replay.json() == changed.json()
        assert client.get(f"{route}/original").json() == first
        assert saved_activity(client) == [first["card_key"]]
        assert client.get("/posting/card").json() == [changed.json()]


def test_create_and_replay_responses_identify_their_own_attempt(database):
    header = "Tracer-Card-Creation-Id"
    key_header = "Tracer-Card-Creation-Key"
    with TestClient(create_app(database_path=database)) as client:
        first = create_request(client)
        second = {**first, "creation_id": str(uuid4()), "tags": ["second"]}
        origin = {"Origin": "http://127.0.0.1:5173"}
        saved = [
            client.post("/posting/card", json=request, headers=origin)
            for request in (first, second)
        ]
        assert [response.status_code for response in saved] == [201, 201]
        assert saved[0].json()["card_key"] != saved[1].json()["card_key"]
        for request, response in zip((first, second), saved, strict=True):
            assert response.headers[header] == request["creation_id"]
            assert header in response.headers["Access-Control-Expose-Headers"]
            assert key_header in response.headers["Access-Control-Expose-Headers"]
            assert response.headers[key_header] == response.json()["card_key"]
            replay = client.post("/posting/card", json=request, headers=origin)
            assert replay.status_code == 200, replay.text
            assert replay.headers[header] == request["creation_id"]
            assert replay.headers[key_header] == response.json()["card_key"]
            assert replay.json()["card_key"] == response.json()["card_key"]


def test_workspace_bound_creation_replays_once_in_the_same_app(database):
    with TestClient(create_app(database_path=database)) as client:
        request = create_request(client, bind_workspace=True)
        created = client.post("/posting/card", json=request)
        replay = client.post("/posting/card", json=request)
        unbound_request = {
            key: value
            for key, value in request.items()
            if key != "expected_workspace_id"
        }
        unbound_replay = client.post("/posting/card", json=unbound_request)

        assert created.status_code == 201, created.text
        card = created.json()
        for response in (replay, unbound_replay):
            assert response.status_code == 200, response.text
            assert response.json() == card
        for response in (created, replay, unbound_replay):
            assert response.headers["Tracer-Card-Creation-Id"] == request["creation_id"]
            assert response.headers["Tracer-Card-Creation-Key"] == card["card_key"]
        assert client.get("/posting/card").json() == [card]
        assert saved_activity(client) == [card["card_key"]]


def test_workspace_bound_creation_rejects_a_restored_app_before_writes(database):
    with TestClient(create_app(database_path=database)) as original:
        request = create_request(original, bind_workspace=True)

    archive = database.parent / "original.tracer-workspace"
    restored = database.parent / "restored"
    export_workspace(database, archive)
    restore_workspace(archive, restored)

    with TestClient(create_app(database_path=restored / DATABASE_FILENAME)) as client:
        current_workspace = client.get("/settings").headers[
            "X-Tracer-Profile-Workspace"
        ]
        assert current_workspace != request["expected_workspace_id"]
        assert client.get(f"/posting/import/{request['import_key']}").status_code == 200

        conflict = client.post("/posting/card", json=request)
        assert (conflict.status_code, conflict.json()) == (
            409,
            {"detail": "posting.card_creation_workspace_changed"},
        )
        assert conflict.headers["Tracer-Card-Creation-Id"] == request["creation_id"]
        assert "Tracer-Card-Creation-Key" not in conflict.headers

        without_receipt = {
            key: value for key, value in request.items() if key != "creation_id"
        }
        missing_import = client.post(
            "/posting/card", json={**without_receipt, "import_key": str(uuid4())}
        )
        assert (missing_import.status_code, missing_import.json()) == (
            409,
            {"detail": "posting.card_creation_workspace_changed"},
        )
        assert "Tracer-Card-Creation-Id" not in missing_import.headers
        assert client.get("/posting/card").json() == []
        assert saved_activity(client) == []

        retried = client.post(
            "/posting/card",
            json={**request, "expected_workspace_id": current_workspace},
        )
        assert retried.status_code == 201, retried.text
        assert saved_activity(client) == [retried.json()["card_key"]]


@pytest.mark.parametrize("deleted", [False, True])
def test_file_scoped_creation_replays_same_physical_database_after_restart(
    database, deleted
):
    with TestClient(create_app(database_path=database)) as first:
        request = create_request(first, bind_workspace=True, bind_file=True)
        request["posting"]["compensation"]["entries"] = [
            {
                "origin": "user_defined",
                "compensation_type": "base_salary",
                "minimum_amount": 21.5,
                "maximum_amount": 25.25,
                "currency": "EUR",
                "period": "hour",
                "pay_basis": "gross",
                "applicable_groups": [],
                "payment_conditions": None,
            }
        ]
        created = first.post("/posting/card", json=request)
        assert created.status_code == 201, created.text
        card = created.json()
        assert (
            card["posting"]["compensation"]["entries"]
            == request["posting"]["compensation"]["entries"]
        )
        if deleted:
            assert first.delete(f"/posting/card/{card['card_key']}").status_code == 204

    with TestClient(create_app(database_path=database)) as restarted:
        identity = restarted.get(WORKSPACE_PATH).json()
        assert identity["workspace_id"] != request["expected_workspace_id"]
        assert identity["workspace_file"] == request["expected_workspace_file"]
        before = database.read_bytes()
        replay = restarted.post("/posting/card", json=request)
        assert replay.headers["Tracer-Card-Creation-Id"] == request["creation_id"]
        if deleted:
            assert (replay.status_code, replay.json()) == (
                410,
                {"detail": "posting.card_creation_gone"},
            )
            assert "Tracer-Card-Creation-Key" not in replay.headers
            assert restarted.get("/posting/card").json() == []
        else:
            assert (replay.status_code, replay.json()) == (200, card)
            assert replay.headers["Tracer-Card-Creation-Key"] == card["card_key"]
            assert restarted.get("/posting/card").json() == [card]
        assert saved_activity(restarted) == [card["card_key"]]
        assert database.read_bytes() == before


@pytest.mark.parametrize("restore", [False, True], ids=["byte-copy", "archive-restore"])
def test_file_scoped_confirmation_and_proof_reject_copied_workspaces(database, restore):
    with TestClient(create_app(database_path=database)) as original:
        request = create_request(original, bind_workspace=True, bind_file=True)
        saved = original.post("/posting/card", json=request)
        assert saved.status_code == 201, saved.text
        card = saved.json()

    if restore:
        archive = database.parent / "original.tracer-workspace"
        restored = database.parent / "restored"
        export_workspace(database, archive)
        restore_workspace(archive, restored)
        replacement = restored / DATABASE_FILENAME
    else:
        replacement = database.parent / "byte-copy.db"
        copyfile(database, replacement)
        assert database.read_bytes() == replacement.read_bytes()

    with TestClient(create_app(database_path=replacement)) as copied:
        current = copied.get(WORKSPACE_PATH).json()
        assert current["workspace_file"] != request["expected_workspace_file"]
        before = replacement.read_bytes()
        for route, body in (
            ("/posting/card", request),
            ("/posting/card", {**request, "creation_id": str(uuid4())}),
            (RECEIPT_PATH, request),
        ):
            rejected = copied.post(route, json=body)
            assert (rejected.status_code, rejected.json()) == (
                409,
                {"detail": "posting.card_creation_workspace_changed"},
            )
            assert rejected.headers["Tracer-Card-Creation-Id"] == body["creation_id"]
            assert "Tracer-Card-Creation-Key" not in rejected.headers
        assert copied.get("/posting/card").json() == [card]
        assert saved_activity(copied) == [card["card_key"]]
        assert replacement.read_bytes() == before


def test_live_workspace_replacement_rejects_card_and_origin_import_before_writes(
    database,
):
    with TestClient(create_app(database_path=database)) as running:
        request = create_request(running, bind_workspace=True, bind_file=True)
        replacement = database.parent / "replacement.db"
        copyfile(database, replacement)
        replacement.replace(database)
        before = database.read_bytes()
        for rejected in (
            running.get(WORKSPACE_PATH),
            running.post("/posting/card", json=request),
            running.post(RECEIPT_PATH, json=request),
            running.post(
                "/posting/import",
                json={"kind": "text", "text": "Second synthetic role"},
            ),
        ):
            assert (rejected.status_code, rejected.json()) == (
                409,
                {"detail": "posting.card_creation_workspace_changed"},
            )
        assert database.read_bytes() == before


def test_card_activity_cannot_write_to_a_workspace_replaced_after_card_commit(
    database, monkeypatch
):
    original_path = database.parent / "original-after-card.db"
    replacement = database.parent / "replacement-before-card.db"
    record_activity = HomeStore.record_card_activity

    def replace_before_activity(store, kind, card, *args, **kwargs):
        assert kind == "card_saved"
        with closing(
            sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)
        ) as connection:
            assert connection.execute(
                "SELECT card_key FROM posting_cards"
            ).fetchall() == [(str(card.card_key),)]
        database.replace(original_path)
        replacement.replace(database)
        return record_activity(store, kind, card, *args, **kwargs)

    monkeypatch.setattr(HomeStore, "record_card_activity", replace_before_activity)
    with TestClient(create_app(database_path=database)) as running:
        request = create_request(running, bind_workspace=True, bind_file=True)
        copyfile(database, replacement)
        before = replacement.read_bytes()
        created = running.post("/posting/card", json=request)
        assert created.status_code == 201, created.text
        card_key = created.json()["card_key"]
        assert created.headers["Tracer-Card-Creation-Key"] == card_key

    with closing(
        sqlite3.connect(original_path.as_uri() + "?mode=ro", uri=True)
    ) as original:
        assert original.execute("SELECT card_key FROM posting_cards").fetchall() == [
            (card_key,)
        ]
        assert original.execute(
            "SELECT creation_id, card_key FROM posting_card_creation_receipts"
        ).fetchall() == [
            (request["creation_id"], card_key),
        ]
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as copied:
        assert copied.execute("SELECT card_key FROM posting_cards").fetchall() == []
        home_tables = {
            name
            for (name,) in copied.execute(
                "SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'home_%'"
            )
        }
        foreign_activity = (
            copied.execute("SELECT subject_key FROM home_activity_events").fetchall()
            if "home_activity_events" in home_tables
            else []
        )
        assert (home_tables, foreign_activity) == (set(), [])
    assert database.read_bytes() == before


def test_read_only_card_receipt_confirms_legacy_attempts_without_recreating(database):
    with TestClient(create_app(database_path=database)) as first:
        request = create_request(first, bind_workspace=True)
        saved = first.post("/posting/card", json=request)
        assert saved.status_code == 201, saved.text
        card = saved.json()

    with TestClient(create_app(database_path=database)) as restarted:
        assert restarted.post("/posting/card", json=request).status_code == 409
        scope = restarted.get(WORKSPACE_PATH).json()["workspace_file"]
        verified = {**request, "expected_workspace_file": scope}
        before = database.read_bytes()
        proof = restarted.post(RECEIPT_PATH, json=verified)
        assert (proof.status_code, proof.json()) == (200, card)
        assert proof.headers["Cache-Control"] == "no-store"
        assert proof.headers["Tracer-Card-Creation-Id"] == request["creation_id"]
        assert proof.headers["Tracer-Card-Creation-Key"] == card["card_key"]
        assert proof.headers[EDIT_WORKSPACE_FILE_HEADER] == scope
        mismatch = restarted.post(
            RECEIPT_PATH, json={**verified, "user_notes": "Different draft"}
        )
        assert (mismatch.status_code, mismatch.json()) == (
            409,
            {"detail": "posting.card_creation_conflict"},
        )
        missing = restarted.post(
            RECEIPT_PATH, json={**verified, "creation_id": str(uuid4())}
        )
        assert (missing.status_code, missing.json()) == (
            404,
            {"detail": "posting.card_creation_receipt_not_found"},
        )
        assert restarted.get("/posting/card").json() == [card]
        assert saved_activity(restarted) == [card["card_key"]]
        assert database.read_bytes() == before
        assert restarted.delete(f"/posting/card/{card['card_key']}").status_code == 204
        deleted = restarted.post(RECEIPT_PATH, json=verified)
        assert (deleted.status_code, deleted.json()) == (
            410,
            {"detail": "posting.card_creation_gone"},
        )
        assert deleted.headers["Tracer-Card-Creation-Id"] == request["creation_id"]
        assert "Tracer-Card-Creation-Key" not in deleted.headers


def test_no_receipt_lookup_creates_neither_storage_nor_card_and_hides_invalid_scope(
    database,
):
    with TestClient(create_app(database_path=database)) as client:
        request = create_request(client, bind_file=True)
        before = database.read_bytes()
        for route in ("/posting/card", RECEIPT_PATH):
            malformed = client.post(
                route,
                json={**request, "expected_workspace_file": "Private invalid input"},
            )
            assert (malformed.status_code, malformed.json()) == (
                422,
                {"detail": "posting.card_content_invalid"},
            )
            assert (
                malformed.headers["Tracer-Card-Creation-Id"] == request["creation_id"]
            )
        missing = client.post(RECEIPT_PATH, json=request)
        assert (missing.status_code, missing.json()) == (
            404,
            {"detail": "posting.card_creation_receipt_not_found"},
        )
        with closing(sqlite3.connect(database)) as connection:
            assert (
                connection.execute(
                    "SELECT 1 FROM sqlite_schema WHERE name='posting_card_creation_receipts'",
                ).fetchone()
                is None
            )
        assert client.get("/posting/card").json() == []
        assert saved_activity(client) == []
        assert database.read_bytes() == before


def test_attempt_mismatch_and_deleted_receipt_never_create_another_card(database):
    with TestClient(create_app(database_path=database)) as client:
        request = create_request(client)
        created = client.post("/posting/card", json=request)
        assert created.status_code == 201, created.text
        first = created.json()
        mismatch = client.post("/posting/card", json={**request, "tags": ["changed"]})
        assert (mismatch.status_code, mismatch.json()) == (
            409,
            {"detail": "posting.card_creation_conflict"},
        )
        assert mismatch.headers["Tracer-Card-Creation-Id"] == request["creation_id"]
        assert client.delete(f"/posting/card/{first['card_key']}").status_code == 204
        replay = client.post("/posting/card", json=request)
        assert (replay.status_code, replay.json()) == (
            410,
            {"detail": "posting.card_creation_gone"},
        )
        assert replay.headers["Tracer-Card-Creation-Id"] == request["creation_id"]
        assert client.get("/posting/card").json() == []
        assert saved_activity(client) == [first["card_key"]]

        second = client.post(
            "/posting/card", json={**request, "creation_id": str(uuid4())}
        )
        assert second.status_code == 201, second.text
        assert second.json()["card_key"] != first["card_key"]
        assert sorted(saved_activity(client)) == sorted(
            [first["card_key"], second.json()["card_key"]]
        )


def test_concurrent_card_attempts_share_the_receipt_and_activity(database):
    first_app = create_app(database_path=database)
    second_app = create_app(database_path=database)
    with TestClient(first_app) as first, TestClient(second_app) as second:
        request = create_request(first)
        start = Barrier(2)

        def save(client):
            start.wait(timeout=5)
            return client.post("/posting/card", json=request)

        with ThreadPoolExecutor(max_workers=2) as pool:
            one, other = pool.map(save, (first, second))
        assert sorted((one.status_code, other.status_code)) == [200, 201]
        assert one.json() == other.json()
        assert first.get("/posting/card").json() == [one.json()]
        assert saved_activity(first) == [one.json()["card_key"]]


def test_missing_import_and_intentional_legacy_duplicates_keep_existing_behavior(
    database,
):
    with TestClient(create_app(database_path=database)) as client:
        request = create_request(client)
        missing = client.post(
            "/posting/card", json={**request, "import_key": str(uuid4())}
        )
        assert (missing.status_code, missing.json()) == (
            404,
            {"detail": "Posting import not found"},
        )
        assert missing.headers["Tracer-Card-Creation-Id"] == request["creation_id"]
        legacy = {key: value for key, value in request.items() if key != "creation_id"}
        one = client.post("/posting/card", json=legacy)
        other = client.post("/posting/card", json=legacy)
        assert [one.status_code, other.status_code] == [201, 201]
        assert "Tracer-Card-Creation-Id" not in one.headers
        assert "Tracer-Card-Creation-Key" not in one.headers
        assert one.json()["card_key"] != other.json()["card_key"]
        assert client.post("/posting/card", json=request).status_code == 201


def test_card_validation_failure_identifies_a_well_formed_attempt(database):
    header = "Tracer-Card-Creation-Id"
    with TestClient(create_app(database_path=database)) as client:
        request = create_request(client)
        invalid = {**request, "posting": None}
        rejected = client.post("/posting/card", json=invalid)
        assert rejected.status_code == 422
        assert rejected.json() == {"detail": "posting.card_content_invalid"}
        assert rejected.headers[header] == request["creation_id"]
        malformed = client.post(
            "/posting/card", json={**invalid, "creation_id": "not-a-uuid"}
        )
        assert malformed.status_code == 422
        assert header not in malformed.headers
        assert client.get("/posting/card").json() == []
        assert saved_activity(client) == []


@pytest.mark.parametrize("deleted", [False, True])
def test_workspace_archive_preserves_save_receipts_and_tombstones(database, deleted):
    with TestClient(create_app(database_path=database)) as client:
        request = create_request(client)
        created = client.post("/posting/card", json=request)
        assert created.status_code == 201, created.text
        card = created.json()
        if deleted:
            assert client.delete(f"/posting/card/{card['card_key']}").status_code == 204

    archive = database.parent / "receipt.tracer-workspace"
    restored = database.parent / "restored"
    export_workspace(database, archive)
    restore_workspace(archive, restored)
    with TestClient(create_app(database_path=restored / DATABASE_FILENAME)) as client:
        response = client.post("/posting/card", json=request)
        if deleted:
            assert (response.status_code, response.json()) == (
                410,
                {"detail": "posting.card_creation_gone"},
            )
            assert client.get("/posting/card").json() == []
        else:
            assert (response.status_code, response.json()) == (200, card)
            assert client.get("/posting/card").json() == [card]
        assert saved_activity(client) == [card["card_key"]]


def test_failed_receipt_insert_rolls_back_the_new_card_and_can_be_retried(database):
    app = create_app(database_path=database)
    with TestClient(app, raise_server_exceptions=False) as client:
        original_request = create_request(client)
        original = client.post("/posting/card", json=original_request)
        assert original.status_code == 201, original.text
        next_request = {**original_request, "creation_id": str(uuid4())}

        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute(
                "CREATE TRIGGER fail_test_receipt BEFORE INSERT "
                "ON posting_card_creation_receipts BEGIN "
                "SELECT RAISE(ABORT, 'synthetic receipt failure'); END"
            )
        failed = client.post("/posting/card", json=next_request)
        assert failed.status_code == 500
        assert "Tracer-Card-Creation-Id" not in failed.headers
        assert client.get("/posting/card").json() == [original.json()]
        assert saved_activity(client) == [original.json()["card_key"]]

        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute("DROP TRIGGER fail_test_receipt")
        retried = client.post("/posting/card", json=next_request)
        assert retried.status_code == 201, retried.text
        assert retried.json()["card_key"] != original.json()["card_key"]
