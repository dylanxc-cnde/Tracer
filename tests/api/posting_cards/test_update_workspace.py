import json
import sqlite3
from contextlib import closing
from re import fullmatch
from shutil import copyfile
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tests.api.factories import make_card_update_request, make_posting_details
from tracer.api.app import create_app
from tracer.home.store import HomeStore
from tracer.postings import PostingCard
from tracer.postings.stores.posting_card_store import PostingCardStore


EDIT_WORKSPACE = "Tracer-Card-Edit-Workspace-File"
EXPECTED_EDIT_WORKSPACE = "Tracer-Expected-Card-Edit-Workspace-File"
WORKSPACE_CHANGED = (409, {"detail": "posting.card_edit_workspace_changed"})


@pytest.fixture
def card_workspace(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    card = PostingCard(import_key=uuid4(), posting=make_posting_details())
    PostingCardStore(database).add(card)
    return database, card, f"/posting/card/{card.card_key}"


def persisted_card_and_updates(database, card_key):
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as connection:
        current, original = connection.execute(
            "SELECT payload_json, original_payload_json FROM posting_cards WHERE card_key=?",
            (str(card_key),),
        ).fetchone()
        has_activity = connection.execute(
            "SELECT 1 FROM sqlite_schema WHERE name='home_activity_events'"
        ).fetchone()
        updates = (
            [json.loads(payload) for (payload,) in connection.execute(
                "SELECT payload_json FROM home_activity_events WHERE subject_key LIKE 'card_updated:%'"
            )]
            if has_activity else []
        )
        return json.loads(current), json.loads(original), updates


def test_legacy_patch_rejects_live_replacement_with_same_key_and_revision(card_workspace):
    database, card, route = card_workspace
    original = database.with_name("original.sqlite3")
    replacement = database.with_name("replacement.sqlite3")
    with TestClient(create_app(database_path=database)) as client:
        baseline = client.get(route).json()
        copyfile(database, replacement)
        assert replacement.read_bytes() == database.read_bytes()
        database.replace(original)
        replacement.replace(database)
        before = database.read_bytes()

        rejected = client.patch(
            route, json=make_card_update_request(expected_revision=0, user_notes="A draft only")
        )
        original_state = persisted_card_and_updates(original, card.card_key)
        replacement_state = persisted_card_and_updates(database, card.card_key)

    assert (
        rejected.status_code, database.read_bytes() == before,
        original_state[0]["revision"], replacement_state[0]["revision"],
        len(original_state[2]), len(replacement_state[2]),
    ) == (409, True, 0, 0, 0, 0)
    assert rejected.json() == WORKSPACE_CHANGED[1]
    assert original_state == replacement_state == (baseline, baseline, [])


def test_scoped_edit_and_same_scope_read_work_across_app_restart(card_workspace):
    database, card, route = card_workspace
    with TestClient(create_app(database_path=database)) as first:
        baseline = first.get(route, headers={"Origin": "http://localhost:5173"})
        scope = baseline.headers[EDIT_WORKSPACE]
        assert fullmatch(r"[a-f0-9]{64}", scope)
        assert baseline.headers["Cache-Control"] == "no-store"
        assert EDIT_WORKSPACE in baseline.headers["Access-Control-Expose-Headers"]

    headers = {EXPECTED_EDIT_WORKSPACE: scope}
    request = make_card_update_request(expected_revision=0, user_notes="Eigene Notiz")
    with TestClient(create_app(database_path=database)) as restarted:
        repeated_read = restarted.get(route, headers=headers)
        assert (repeated_read.status_code, repeated_read.json()) == (200, baseline.json())
        assert repeated_read.headers[EDIT_WORKSPACE] == scope
        missing = restarted.get(f"/posting/card/{uuid4()}", headers=headers)
        assert missing.status_code == 404
        assert missing.headers[EDIT_WORKSPACE] == scope
        assert missing.headers["Cache-Control"] == "no-store"

        for invalid_headers in ({}, {EXPECTED_EDIT_WORKSPACE: "malformed value"}):
            invalid = restarted.patch(f"{route}/workspace-edit", headers=invalid_headers, json=request)
            assert (invalid.status_code, invalid.json()) == (
                422, {"detail": "posting.card_edit_invalid_request"},
            )
            assert invalid.headers["Cache-Control"] == "no-store"
        for legacy_headers in (headers, {EXPECTED_EDIT_WORKSPACE: "legacy-unscoped"}):
            incompatible = restarted.patch(route, headers=legacy_headers, json=request)
            assert (incompatible.status_code, incompatible.json()) == WORKSPACE_CHANGED
        assert persisted_card_and_updates(database, card.card_key) == (
            baseline.json(), baseline.json(), [],
        )

        accepted = restarted.patch(f"{route}/workspace-edit", headers=headers, json=request)
        assert accepted.status_code == 200, accepted.text
        assert accepted.headers[EDIT_WORKSPACE] == scope
        assert accepted.headers["Cache-Control"] == "no-store"
        assert accepted.json() == {
            **baseline.json(), "revision": 1, "user_notes": request["user_notes"],
        }
        before_noop = database.read_bytes()
        noop = restarted.patch(
            f"{route}/workspace-edit", headers=headers, json={**request, "expected_revision": 1},
        )
        assert (noop.status_code, noop.json()) == (200, accepted.json())
        assert database.read_bytes() == before_noop

    current, original, updates = persisted_card_and_updates(database, card.card_key)
    assert (current, original) == (accepted.json(), baseline.json())
    assert [(event["kind"], event["card_key"]) for event in updates] == [
        ("card_updated", str(card.card_key)),
    ]


def test_scoped_edit_and_read_reject_replacement_after_app_restart(card_workspace):
    database, card, route = card_workspace
    original = database.with_name("original.sqlite3")
    replacement = database.with_name("replacement.sqlite3")
    with TestClient(create_app(database_path=database)) as first:
        baseline = first.get(route)
    copyfile(database, replacement)
    assert replacement.read_bytes() == database.read_bytes()
    database.replace(original)
    replacement.replace(database)

    with TestClient(create_app(database_path=database)) as restarted:
        assert restarted.get(route).headers[EDIT_WORKSPACE] != baseline.headers[EDIT_WORKSPACE]
        before = database.read_bytes()
        headers = {EXPECTED_EDIT_WORKSPACE: baseline.headers[EDIT_WORKSPACE]}
        for response in (
            restarted.get(route, headers=headers),
            restarted.patch(f"{route}/workspace-edit", headers=headers, json=make_card_update_request(
                expected_revision=0, user_notes="Only the original workspace",
            )),
        ):
            assert (response.status_code, response.json()) == WORKSPACE_CHANGED
            assert EDIT_WORKSPACE not in response.headers
            assert response.headers["Cache-Control"] == "no-store"
        assert database.read_bytes() == before

    assert persisted_card_and_updates(original, card.card_key) == (baseline.json(), baseline.json(), [])
    assert persisted_card_and_updates(database, card.card_key) == (baseline.json(), baseline.json(), [])


def test_swap_after_writing_card_and_activity_rolls_back_both(card_workspace, monkeypatch):
    database, card, route = card_workspace
    original = database.with_name("original.sqlite3")
    replacement = database.with_name("replacement.sqlite3")
    record_activity = HomeStore.record_card_activity_on

    def replace_after_activity(connection, updated, *, kind):
        assert kind == "card_updated"
        record_activity(connection, updated, kind=kind)
        assert connection.execute("SELECT json_extract(payload_json, '$.revision') FROM posting_cards").fetchone() == (1,)
        assert connection.execute("SELECT count(*) FROM home_activity_events").fetchone() == (1,)
        database.replace(original)
        replacement.replace(database)

    monkeypatch.setattr(HomeStore, "record_card_activity_on", staticmethod(replace_after_activity))
    with TestClient(create_app(database_path=database)) as running:
        baseline = running.get(route)
        copyfile(database, replacement)
        before = replacement.read_bytes()
        rejected = running.patch(
            f"{route}/workspace-edit",
            headers={EXPECTED_EDIT_WORKSPACE: baseline.headers[EDIT_WORKSPACE]},
            json=make_card_update_request(expected_revision=0, user_notes="Uncommitted note"),
        )
        assert (rejected.status_code, rejected.json()) == WORKSPACE_CHANGED
    assert original.exists()
    assert database.read_bytes() == before
    assert persisted_card_and_updates(original, card.card_key) == (baseline.json(), baseline.json(), [])
    assert persisted_card_and_updates(database, card.card_key) == (baseline.json(), baseline.json(), [])


def test_swap_after_commit_keeps_edit_and_activity_only_in_original(card_workspace, monkeypatch):
    database, card, route = card_workspace
    original = database.with_name("original.sqlite3")
    replacement = database.with_name("replacement.sqlite3")
    update = PostingCardStore.update_current

    def replace_after_commit(store, card_key, apply):
        result = update(store, card_key, apply)
        database.replace(original)
        replacement.replace(database)
        return result

    monkeypatch.setattr(PostingCardStore, "update_current", replace_after_commit)
    with TestClient(create_app(database_path=database)) as running:
        baseline = running.get(route)
        headers = {EXPECTED_EDIT_WORKSPACE: baseline.headers[EDIT_WORKSPACE]}
        copyfile(database, replacement)
        before = replacement.read_bytes()
        request = make_card_update_request(expected_revision=0, user_notes="Committed note")
        accepted = running.patch(f"{route}/workspace-edit", headers=headers, json=request)
        assert accepted.status_code == 200, accepted.text
        assert accepted.headers[EDIT_WORKSPACE] == baseline.headers[EDIT_WORKSPACE]
        readback = running.get(route, headers=headers)
        assert (readback.status_code, readback.json()) == WORKSPACE_CHANGED

    assert database.read_bytes() == before
    assert persisted_card_and_updates(database, card.card_key) == (baseline.json(), baseline.json(), [])
    current, original_card, updates = persisted_card_and_updates(original, card.card_key)
    assert (current, original_card) == (accepted.json(), baseline.json())
    assert [(event["kind"], event["card_key"]) for event in updates] == [
        ("card_updated", str(card.card_key)),
    ]


@pytest.mark.parametrize("skipped_statement", ["INSERT ON home_activity_events", "UPDATE ON posting_cards"])
def test_card_and_activity_roll_back_if_either_write_is_ignored(card_workspace, skipped_statement):
    database, card, route = card_workspace
    with TestClient(create_app(database_path=database)) as running:
        baseline = running.get(route)
        with closing(sqlite3.connect(database)) as connection, connection:
            HomeStore.create_tables(connection)
            connection.execute(f"""
                CREATE TRIGGER ignore_write BEFORE {skipped_statement}
                BEGIN SELECT RAISE(IGNORE); END
            """)
        before = database.read_bytes()
        rejected = running.patch(
            f"{route}/workspace-edit",
            headers={EXPECTED_EDIT_WORKSPACE: baseline.headers[EDIT_WORKSPACE]},
            json=make_card_update_request(expected_revision=0, user_notes="No activity, no edit"),
        )
        assert (rejected.status_code, rejected.json()) == (503, {"detail": "posting.card_storage_unavailable"})
        assert database.read_bytes() == before
        assert persisted_card_and_updates(database, card.card_key) == (
            baseline.json(), baseline.json(), [],
        )
