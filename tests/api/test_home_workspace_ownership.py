import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager, nullcontext
from datetime import datetime
from shutil import copyfile
from threading import Barrier
from uuid import uuid4

import pytest

from tests.api.test_home_interviews import (
    ACTIVITY_WINDOW,
    interview,
    open_workspace,
    save_application,
    schedule,
)
from tests.api.test_profile_match import add_card, start_review
from tracer.home import store as home_store
from tracer.home.store import HomeStore


EXPECTED = "Tracer-Expected-Card-Edit-Workspace-File"
RECEIPT = "Tracer-Card-Edit-Workspace-File"
CHANGED = {"detail": "posting.card_edit_workspace_changed"}
OVERVIEW_WINDOW = {
    "today": "2030-06-10",
    "day_start": "2030-06-10T00:00:00Z",
    "day_end": "2030-06-11T00:00:00Z",
    "upcoming_end": "2030-06-17T00:00:00Z",
    "interviews_end": "2030-06-25T00:00:00Z",
}


@contextmanager
def selected_copy(active, copy, parked):
    active.replace(parked)
    copy.replace(active)
    try:
        yield
    finally:
        active.replace(copy)
        parked.replace(active)


def assert_changed(response):
    assert response.status_code == 409
    assert response.json() == CHANGED
    assert response.headers["Cache-Control"] == "no-store"
    assert RECEIPT not in response.headers


def assert_receipt(response, workspace_file, code=200):
    assert response.status_code == code, response.text
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers[RECEIPT] == workspace_file


def rows(database, table):
    # Names are fixed fixtures, and no SQLite file is opened for writes.
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as connection:
        if not HomeStore._exists(connection, table):
            return []
        return [
            json.loads(payload)
            for (payload,) in connection.execute(f"SELECT payload_json FROM {table}")
        ]


def home_creation(card_key, kind):
    if kind == "application":
        return (
            "/home/applications/workspace-create",
            "home_applications",
            {"application_id": str(uuid4()), "card_key": str(card_key),
             "applied_on": "2030-06-09", "cv_version": "Synthetic CV", "cv_text": "Synthetic material"},
        )
    return (
        "/home/events/workspace-create",
        "home_events",
        {"event_id": str(uuid4()), "card_key": str(card_key), "kind": "other",
         "title": "Synthetic follow-up", "starts_at": "2030-06-11T09:00:00Z"},
    )


@pytest.mark.parametrize("restart", [False, True], ids=["live", "restarted"])
def test_home_actions_and_activity_stay_in_the_confirmed_workspace(tmp_path, restart):
    active = tmp_path / "tracer.sqlite3"
    copy = tmp_path / "copy.sqlite3"
    parked = tmp_path / "original.sqlite3"
    card = add_card(active, address="Berlin")
    with open_workspace(active) as original:
        workspace_file = original.get(f"/posting/card/{card.card_key}").headers[RECEIPT]
        initial_home = original.get("/home/overview", params=OVERVIEW_WINDOW)
        assert_receipt(initial_home, workspace_file)
        match = start_review(original, card)["match"]
        headers = {EXPECTED: workspace_file}
        application_id, event_id = str(uuid4()), str(uuid4())
        application = {
            "application_id": application_id,
            "card_key": str(card.card_key),
            "applied_on": "2030-06-09",
            "assessment": {"match_id": match["match_id"], "revision": match["revision"]},
            "cv_version": "Synthetic CV 2",
            "cv_text": "Synthetic original material for this application.",
        }
        follow_up = {
            "event_id": event_id,
            "card_key": str(card.card_key),
            "kind": "other",
            "title": "Synthetic original follow-up",
            "starts_at": "2030-06-11T09:00:00Z",
        }
        actions = (
            ("/home/applications", application),
            ("/home/events", follow_up),
        )
        copyfile(active, copy)
        original_bytes, copy_bytes = active.read_bytes(), copy.read_bytes()
        for route, body in actions:
            assert original.post(f"{route}/workspace-create", json=body).status_code == 422
            assert_changed(original.post(route, headers=headers, json=body))
        with selected_copy(active, copy, parked):
            use_client = open_workspace(active) if restart else nullcontext(original)
            with use_client as current:
                for route, body in actions:
                    assert_changed(current.post(f"{route}/workspace-create", headers=headers, json=body))
                assert_changed(current.get("/home/overview", headers=headers, params=OVERVIEW_WINDOW))
                assert_changed(current.get("/home/activity", headers=headers, params=ACTIVITY_WINDOW))
                assert_changed(current.get(f"/home/applications/{application_id}/materials", headers=headers))
            assert active.read_bytes() == copy_bytes
            assert parked.read_bytes() == original_bytes

        for route, body in actions:
            received = original.post(f"{route}/workspace-create", headers=headers, json=body)
            assert_receipt(received, workspace_file, 201)
            replayed = original.post(f"{route}/workspace-create", headers=headers, json=body)
            assert_receipt(replayed, workspace_file, 201)
            assert replayed.json() == received.json()
        overview = original.get("/home/overview", headers=headers, params=OVERVIEW_WINDOW)
        assert_receipt(overview, workspace_file)
        assert overview.json()["applications"][0]["record"]["application_id"] == application_id
        saved_event = original.get(f"/home/events/{event_id}", headers=headers)
        assert_receipt(saved_event, workspace_file)
        assert saved_event.json()["title"] == follow_up["title"]
        materials = original.get(f"/home/applications/{application_id}/materials", headers=headers)
        assert_receipt(materials, workspace_file)
        assert materials.json()["cv_text"] == application["cv_text"]
        assessment = original.get(f"/home/applications/{application_id}/assessment", headers=headers)
        assert_receipt(assessment, workspace_file)
        assert assessment.json() == match
        activity = original.get("/home/activity", headers=headers, params=ACTIVITY_WINDOW)
        assert_receipt(activity, workspace_file)
        assert [entry["subject_key"] for entry in activity.json()["events"]] == [
            f"application_recorded:{application_id}",
            f"event_recorded:{event_id}",
        ]

    assert len(rows(active, "home_events")) == 1
    assert len(rows(active, "home_applications")) == 1
    assert len(rows(active, "home_application_events")) == 1
    assert len(rows(active, "home_activity_events")) == 2
    assert copy.read_bytes() == copy_bytes


@pytest.mark.parametrize("kind", ["application", "follow-up"])
def test_scoped_home_creation_rolls_back_record_and_activity_if_workspace_moves_before_commit(
    tmp_path, monkeypatch, kind,
):
    active = tmp_path / "tracer.sqlite3"
    copy = tmp_path / "copy.sqlite3"
    parked = tmp_path / "original.sqlite3"
    card = add_card(active)
    create_path, table, body = home_creation(card.card_key, kind)
    record_activity = HomeStore._activity

    def move_after_activity(connection, *args):
        recorded = record_activity(connection, *args)
        assert recorded
        assert connection.execute(f"SELECT count(*) FROM {table}").fetchone() == (1,)
        assert connection.execute("SELECT count(*) FROM home_activity_events").fetchone() == (1,)
        active.replace(parked)
        copy.replace(active)
        return recorded

    with open_workspace(active) as client:
        workspace_file = client.get(f"/posting/card/{card.card_key}").headers[RECEIPT]
        copyfile(active, copy)
        copy_before = copy.read_bytes()
        with monkeypatch.context() as move:
            move.setattr(HomeStore, "_activity", staticmethod(move_after_activity))
            assert_changed(client.post(create_path, headers={EXPECTED: workspace_file}, json=body))
        assert active.read_bytes() == copy_before
        assert rows(parked, table) == rows(parked, "home_activity_events") == []
        assert rows(active, table) == rows(active, "home_activity_events") == []
        active.replace(copy)
        parked.replace(active)
        assert_receipt(client.post(create_path, headers={EXPECTED: workspace_file}, json=body), workspace_file, 201)
    assert len(rows(active, table)) == len(rows(active, "home_activity_events")) == 1
    assert copy.read_bytes() == copy_before


@pytest.mark.parametrize("kind", ["application", "follow-up"])
def test_scoped_home_creation_rolls_back_when_activity_cannot_be_written(tmp_path, kind):
    active = tmp_path / "tracer.sqlite3"
    card = add_card(active)
    create_path, table, body = home_creation(card.card_key, kind)
    with open_workspace(active) as client:
        workspace_file = client.get(f"/posting/card/{card.card_key}").headers[RECEIPT]
        with closing(sqlite3.connect(active)) as connection, connection:
            HomeStore.create_tables(connection)
            connection.execute("""
                CREATE TRIGGER ignored_activity BEFORE INSERT ON home_activity_events
                BEGIN SELECT RAISE(IGNORE); END
            """)
        before = active.read_bytes()
        response = client.post(create_path, headers={EXPECTED: workspace_file}, json=body)
        assert response.status_code == 503
        assert response.json() == {"detail": "home.storage_unavailable"}
        assert response.headers["Cache-Control"] == "no-store"
        assert RECEIPT not in response.headers
    assert active.read_bytes() == before
    assert rows(active, table) == rows(active, "home_activity_events") == []


@pytest.mark.parametrize("kind", ["preparation", "reflection"])
def test_saved_interview_notes_and_event_share_one_workspace(tmp_path, kind):
    active = tmp_path / "tracer.sqlite3"
    copy = tmp_path / "copy.sqlite3"
    parked = tmp_path / "original.sqlite3"
    with open_workspace(active) as original:
        application = save_application(original)
        saved = schedule(original, interview(application))
        event_path = f"/home/events/{saved['event_id']}"
        interviews_path = f"/home/applications/{application['application_id']}/interviews"
        note_path = f"{interviews_path}/{saved['event_id']}/{kind}"
        workspace_save = f"{note_path}/workspace-save"
        activity_before = rows(active, "home_activity_events")
        note = {"text": "  Original synthetic interview note.", "expected_revision": 0}
        legacy_saved = original.put(note_path, json=note)
        assert legacy_saved.status_code == 200 and RECEIPT not in legacy_saved.headers
        assert legacy_saved.json() == {"text": note["text"], "revision": 1}
        activity = original.get("/home/activity", params={**ACTIVITY_WINDOW, "include_interview_origins": "true"})
        workspace_file = original.get(f"/posting/card/{application['card_key']}").headers[RECEIPT]
        assert_receipt(activity, workspace_file)
        assert activity.json()["interview_origins"][0]["starts_at"] == saved["starts_at"].replace("Z", "+00:00")
        assert_receipt(original.get(event_path), workspace_file)
        headers = {EXPECTED: workspace_file}
        assert_receipt(original.get(note_path, headers=headers), workspace_file)
        guarded = original.get(interviews_path, headers=headers)
        assert_receipt(guarded, workspace_file)
        scoped_note = guarded.json()["interviews"][0][kind]
        assert scoped_note == legacy_saved.json()
        legacy = original.get(interviews_path)
        assert legacy.status_code == 200 and RECEIPT not in legacy.headers and legacy.json() == guarded.json()
        assert original.put(workspace_save, json=note).status_code == 422
        assert_changed(original.put(note_path, json=note, headers=headers))
        assert_changed(original.put(note_path, json=note, headers={EXPECTED: "legacy-unscoped"}))
        copyfile(active, copy)
        with open_workspace(copy) as replacement:
            assert replacement.put(note_path, json={"text": "Replacement-only note", "expected_revision": 1}).status_code == 200
        current_bytes, copy_bytes = active.read_bytes(), copy.read_bytes()

        with selected_copy(active, copy, parked):
            for path in (event_path, note_path, interviews_path):
                assert_changed(original.get(path, headers=headers))
            assert_changed(original.get("/home/activity", params=ACTIVITY_WINDOW, headers=headers))
            assert_changed(original.put(workspace_save, json={"text": "Should stay absent", "expected_revision": 1}, headers=headers))
            with open_workspace(active) as replacement:
                assert replacement.get(note_path).json()["text"] == "Replacement-only note"
                for path in (event_path, note_path, interviews_path):
                    assert_changed(replacement.get(path, headers=headers))
                assert_changed(replacement.get("/home/activity", params=ACTIVITY_WINDOW, headers=headers))
                assert_changed(replacement.put(workspace_save, json={"text": "Should stay absent", "expected_revision": 2}, headers=headers))

        response = original.get(note_path, headers=headers)
        assert_receipt(response, workspace_file)
        assert response.json()["text"] == note["text"]
        missing = original.get(
            f"/home/applications/{application['application_id']}/interviews/{uuid4()}/{kind}",
            headers=headers,
        )
        assert_receipt(missing, workspace_file, 404)
        assert active.read_bytes() == current_bytes
        assert copy.read_bytes() == copy_bytes

        receipt = {"application_id": application["application_id"], "event_id": saved["event_id"]}
        edited = {"text": "  Geänderte Notiz (DEMO)\nVor dem Gespräch prüfen.  ", "expected_revision": 1}
        cleared = {"text": "  \t\n", "expected_revision": 2}
        for body, text, revision in ((edited, edited["text"], 2), (cleared, "", 3)):
            saved_note = original.put(workspace_save, json=body, headers=headers)
            assert_receipt(saved_note, workspace_file)
            assert saved_note.json() == {**receipt, "text": text, "revision": revision}
            stable_db = active.read_bytes()
            replay = original.put(workspace_save, json=body, headers=headers)
            assert_receipt(replay, workspace_file)
            assert replay.json() == saved_note.json()
            assert active.read_bytes() == stable_db

        full_list = original.get(interviews_path, headers=headers)
        assert_receipt(full_list, workspace_file)
        assert full_list.json()["interviews"][0][kind] == {"text": "", "revision": 3}
        assert_receipt(original.get(note_path, headers=headers), workspace_file, 404)
        stale_edit = original.put(workspace_save, json=edited, headers=headers)
        assert stale_edit.status_code == 409 and stale_edit.json() == {"detail": f"home.{kind}_conflict"}
        assert rows(active, "home_activity_events") == activity_before
        assert copy.read_bytes() == copy_bytes


@pytest.mark.parametrize("kind", ["preparation", "reflection"])
def test_scoped_interview_note_rolls_back_if_workspace_moves_after_write(tmp_path, monkeypatch, kind):
    active = tmp_path / "tracer.sqlite3"
    copy = tmp_path / "copy.sqlite3"
    parked = tmp_path / "original.sqlite3"
    with open_workspace(active) as client:
        application = save_application(client)
        event = schedule(client, interview(application))
        scope = client.get(f"/posting/card/{application['card_key']}").headers[RECEIPT]
        headers = {EXPECTED: scope}
        interviews_path = f"/home/applications/{application['application_id']}/interviews"
        save_path = f"{interviews_path}/{event['event_id']}/{kind}/workspace-save"
        note = {"text": "Synthetic note written before the file moves.", "expected_revision": 0}
        copyfile(active, copy)
        before, copied = active.read_bytes(), copy.read_bytes()
        transaction = home_store.posting_transaction

        @contextmanager
        def move_after_note_write(database, workspace_file, **options):
            with transaction(database, workspace_file, **options) as connection:
                yield connection
                assert options["write"] and workspace_file is not None
                if kind == "preparation":
                    stored = connection.execute("""
                        SELECT preparation_text, preparation_revision FROM home_application_interviews
                        WHERE event_id=?
                    """, (event["event_id"],)).fetchone()
                else:
                    stored = connection.execute("""
                        SELECT text, revision FROM home_interview_reflections WHERE event_id=?
                    """, (event["event_id"],)).fetchone()
                assert stored == (note["text"], 1)
                active.replace(parked)
                copy.replace(active)

        try:
            with monkeypatch.context() as move:
                move.setattr(home_store, "posting_transaction", move_after_note_write)
                assert_changed(client.put(save_path, json=note, headers=headers))
            assert active.read_bytes() == copied
            assert parked.read_bytes() == before
        finally:
            if parked.exists():
                active.replace(copy)
                parked.replace(active)

        listed = client.get(interviews_path, headers=headers)
        assert_receipt(listed, scope)
        assert listed.json()["interviews"][0].get(kind) is None
        committed = client.put(save_path, json=note, headers=headers)
        assert_receipt(committed, scope)
        assert committed.json() == {
            "application_id": application["application_id"],
            "event_id": event["event_id"],
            "text": note["text"],
            "revision": 1,
        }
    assert copy.read_bytes() == copied


@pytest.mark.parametrize("restart", [False, True], ids=["live", "restarted"])
def test_scoped_application_status_receipt_cannot_adopt_a_replacement_file(tmp_path, restart):
    active = tmp_path / "tracer.sqlite3"
    copy = tmp_path / "copy.sqlite3"
    parked = tmp_path / "original.sqlite3"
    with open_workspace(active) as client:
        application = save_application(client)
        other = save_application(client)
        scope = client.get(f"/posting/card/{application['card_key']}").headers[RECEIPT]
        headers = {EXPECTED: scope}
        path = f"/home/applications/{application['application_id']}"
        other_path = f"/home/applications/{other['application_id']}"
        change_id = str(uuid4())
        request = {
            "change_id": change_id,
            "expected_updated_at": application["updated_at"],
            "status": "interviewing",
        }
        receipt_path = f"{path}/status-changes/{change_id}"

        assert client.patch(f"{path}/workspace-status", json=request).status_code == 422
        assert client.get(receipt_path).status_code == 422
        assert_changed(client.patch(path, json={"status": "interviewing"}, headers=headers))
        assert_changed(client.patch(path, json={"status": "interviewing"}, headers={EXPECTED: "legacy-unscoped"}))
        absent = client.get(receipt_path, headers=headers)
        assert_receipt(absent, scope, 404)
        assert absent.json() == {"detail": "home.application_status_change_not_found"}

        copyfile(active, copy)
        before, copied = active.read_bytes(), copy.read_bytes()
        with selected_copy(active, copy, parked):
            use_client = open_workspace(active) if restart else nullcontext(client)
            with use_client as current:
                assert_changed(current.patch(f"{path}/workspace-status", json=request, headers=headers))
                assert_changed(current.get(receipt_path, headers=headers))
            assert active.read_bytes() == copied
            assert parked.read_bytes() == before

        committed = client.patch(f"{path}/workspace-status", json=request, headers=headers)
        assert_receipt(committed, scope)
        receipt = committed.json()
        assert receipt == {
            "change_id": change_id,
            "application_id": application["application_id"],
            "card_key": application["card_key"],
            "status": "interviewing",
            "occurred_at": receipt["occurred_at"],
        }
        assert datetime.fromisoformat(receipt["occurred_at"]) > datetime.fromisoformat(application["updated_at"])

        stale = client.patch(
            f"{path}/workspace-status", json={**request, "change_id": str(uuid4()), "status": "offer"}, headers=headers,
        )
        assert stale.status_code == 409
        assert stale.json() == {"detail": "home.application_status_conflict"}

        same_status = client.patch(
            f"{path}/workspace-status",
            json={**request, "change_id": str(uuid4()), "expected_updated_at": receipt["occurred_at"]}, headers=headers,
        )
        assert same_status.status_code == 409
        assert same_status.json() == {"detail": "home.application_status_unchanged"}
        assert sum(row["kind"] == "application_status_changed" for row in rows(active, "home_activity_events")) == 1

        conflicting_requests = (
            (path, {**request, "status": "offer"}),
            (path, {**request, "expected_updated_at": receipt["occurred_at"]}),
            (other_path, {**request, "expected_updated_at": other["updated_at"]}),
        )
        for target, changed in conflicting_requests:
            response = client.patch(f"{target}/workspace-status", json=changed, headers=headers)
            assert response.status_code == 409
            assert response.json() == {"detail": "home.application_status_change_id_conflict"}

        foreign = client.get(f"{other_path}/status-changes/{change_id}", headers=headers)
        assert_receipt(foreign, scope, 404)
        assert foreign.json() == absent.json()
        later = client.patch(path, json={"status": "offer"})
        assert later.status_code == 200 and RECEIPT not in later.headers
        assert later.json()["status"] == "offer"
        before_replay = active.read_bytes()
        for replayed in (
            client.patch(f"{path}/workspace-status", json=request, headers=headers),
            client.get(receipt_path, headers=headers),
        ):
            assert_receipt(replayed, scope)
            assert replayed.json() == receipt
        assert active.read_bytes() == before_replay
        persisted = [row for row in rows(active, "home_applications") if row["application_id"] == application["application_id"]]
        assert len(persisted) == 1 and persisted[0]["status"] == "offer"
        events = rows(active, "home_application_events")
        assert len(events) == 4
        assert all(set(event) == {"event_id", "application_id", "occurred_at", "status"} for event in events)
        assert [event["status"] for event in events if event["event_id"] == change_id] == ["interviewing"]
        with closing(sqlite3.connect(active.as_uri() + "?mode=ro", uri=True)) as connection:
            assert connection.execute("SELECT change_id, expected_updated_at FROM home_application_status_changes").fetchall() == [
                (change_id, datetime.fromisoformat(request["expected_updated_at"]).isoformat()),
            ]
        activity = client.get("/home/activity", params={
            **ACTIVITY_WINDOW, "include_application_statuses": "true", "include_application_origins": "true",
        }, headers=headers)
        assert_receipt(activity, scope)
        relevant = [
            row for row in activity.json()["application_statuses"]
            if row.get("transition_origin", {}).get("transition_id") == change_id
        ]
        assert len(relevant) == 1 and relevant[0]["status"] == "interviewing"
    assert copy.read_bytes() == copied


@pytest.mark.parametrize("replay", [False, True], ids=["different-changes", "exact-replay"])
def test_concurrent_workspace_status_changes_compare_one_current_baseline(tmp_path, replay):
    database = tmp_path / "tracer.sqlite3"
    with open_workspace(database) as client:
        application = save_application(client)
        scope = client.get(f"/posting/card/{application['card_key']}").headers[RECEIPT]
        event = {
            "change_id": str(uuid4()), "expected_updated_at": application["updated_at"], "status": "interviewing",
        }
        another = event if replay else {**event, "change_id": str(uuid4()), "status": "offer"}
        path = f"/home/applications/{application['application_id']}"
        barrier = Barrier(2)

        def change(pair):
            incoming, body = pair
            barrier.wait(timeout=10)
            return incoming.patch(f"{path}/workspace-status", json=body, headers={EXPECTED: scope})

        with open_workspace(database) as first_client, open_workspace(database) as second_client:
            # Build the lazy HTTP schemas before comparing concurrent SQLite operations.
            for incoming in (first_client, second_client):
                warmed = incoming.patch(f"{path}/workspace-status", headers={EXPECTED: scope}, json={
                    **event, "change_id": str(uuid4()), "status": application["status"],
                })
                assert warmed.status_code == 409
                assert warmed.json() == {"detail": "home.application_status_unchanged"}
            with ThreadPoolExecutor(max_workers=2) as pool:
                first, second = tuple(pool.map(change, ((first_client, event), (second_client, another))))
        committed = [response for response in (first, second) if response.status_code == 200]
        if replay:
            assert len(committed) == 2
            assert first.json() == second.json()
        else:
            assert len(committed) == 1
            conflict = next(response for response in (first, second) if response.status_code != 200)
            assert conflict.status_code == 409
            assert conflict.json() == {"detail": "home.application_status_conflict"}
        receipt = committed[0].json()
        assert_receipt(committed[0], scope)
        assert rows(database, "home_applications")[0]["status"] == receipt["status"]
        assert rows(database, "home_applications")[0]["updated_at"] == receipt["occurred_at"]
        assert len(rows(database, "home_application_events")) == 2
        assert sum(row["kind"] == "application_status_changed" for row in rows(database, "home_activity_events")) == 1


def test_workspace_status_rejects_invalid_times_and_legacy_ledger_ids(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with open_workspace(database) as client:
        application = save_application(client)
        scope = client.get(f"/posting/card/{application['card_key']}").headers[RECEIPT]
        headers = {EXPECTED: scope}
        creation, = rows(database, "home_application_events")
        path = f"/home/applications/{application['application_id']}"
        body = {"change_id": str(uuid4()), "expected_updated_at": application["updated_at"], "status": "interviewing"}
        before = database.read_bytes()
        for invalid in ("2030-06-10T10:00:00", "2030-06-10", "0001-01-01T00:00:00+02:00", 1938823200, "1938823200"):
            assert client.patch(
                f"{path}/workspace-status", json={**body, "expected_updated_at": invalid}, headers=headers,
            ).status_code == 422
        unknown = client.get(f"{path}/status-changes/{creation['event_id']}", headers=headers)
        assert_receipt(unknown, scope, 404)
        collision = client.patch(f"{path}/workspace-status", json={**body, "change_id": creation["event_id"]}, headers=headers)
        assert collision.status_code == 409
        assert collision.json() == {"detail": "home.application_status_change_id_conflict"}
        assert database.read_bytes() == before


def test_scoped_application_status_rolls_back_if_workspace_moves_before_commit(tmp_path, monkeypatch):
    active = tmp_path / "tracer.sqlite3"
    copy = tmp_path / "copy.sqlite3"
    parked = tmp_path / "original.sqlite3"
    with open_workspace(active) as client:
        application = save_application(client)
        scope = client.get(f"/posting/card/{application['card_key']}").headers[RECEIPT]
        path = f"/home/applications/{application['application_id']}"
        body = {"change_id": str(uuid4()), "expected_updated_at": application["updated_at"], "status": "offer"}
        copyfile(active, copy)
        before, copied = active.read_bytes(), copy.read_bytes()
        record_activity = HomeStore._activity

        def move_after_status_change(connection, kind, *args):
            recorded = record_activity(connection, kind, *args)
            assert kind == "application_status_changed" and recorded
            assert connection.execute("SELECT json_extract(payload_json, '$.status') FROM home_applications").fetchone() == ("offer",)
            assert connection.execute("SELECT count(*) FROM home_application_events").fetchone() == (2,)
            assert connection.execute("SELECT count(*) FROM home_application_status_changes").fetchone() == (1,)
            assert connection.execute(
                "SELECT count(*) FROM home_activity_events WHERE subject_key LIKE 'application_status_changed:%'",
            ).fetchone() == (1,)
            active.replace(parked)
            copy.replace(active)
            return recorded

        try:
            with monkeypatch.context() as move:
                move.setattr(HomeStore, "_activity", staticmethod(move_after_status_change))
                assert_changed(client.patch(f"{path}/workspace-status", json=body, headers={EXPECTED: scope}))
            assert active.read_bytes() == copied
            assert parked.read_bytes() == before
        finally:
            if parked.exists():
                active.replace(copy)
                parked.replace(active)

        receipt_path = f"{path}/status-changes/{body['change_id']}"
        assert_receipt(client.get(receipt_path, headers={EXPECTED: scope}), scope, 404)
        assert_receipt(client.patch(f"{path}/workspace-status", json=body, headers={EXPECTED: scope}), scope)
        assert_receipt(client.get(receipt_path, headers={EXPECTED: scope}), scope)
    assert len(rows(active, "home_application_events")) == 2
    assert sum(item["kind"] == "application_status_changed" for item in rows(active, "home_activity_events")) == 1
    assert copy.read_bytes() == copied


@pytest.mark.parametrize(("operation", "table"), [
    ("UPDATE", "home_applications"),
    ("INSERT", "home_application_events"),
    ("INSERT", "home_application_status_changes"),
    ("INSERT", "home_activity_events"),
])
def test_scoped_application_status_rolls_back_if_any_required_write_is_ignored(tmp_path, operation, table):
    database = tmp_path / "tracer.sqlite3"
    with open_workspace(database) as client:
        application = save_application(client)
        scope = client.get(f"/posting/card/{application['card_key']}").headers[RECEIPT]
        path = f"/home/applications/{application['application_id']}"
        body = {"change_id": str(uuid4()), "expected_updated_at": application["updated_at"], "status": "offer"}
        if table == "home_application_status_changes":
            first = {**body, "change_id": str(uuid4()), "status": "interviewing"}
            created = client.patch(f"{path}/workspace-status", json=first, headers={EXPECTED: scope})
            assert_receipt(created, scope)
            body["expected_updated_at"] = created.json()["occurred_at"]
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute(f"""
                CREATE TRIGGER ignore_status_write BEFORE {operation} ON {table}
                BEGIN SELECT RAISE(IGNORE); END
            """)
        before = database.read_bytes()
        response = client.patch(f"{path}/workspace-status", json=body, headers={EXPECTED: scope})
        assert response.status_code == 503
        assert response.json() == {"detail": "home.storage_unavailable"}
        assert response.headers["Cache-Control"] == "no-store" and RECEIPT not in response.headers
        assert_receipt(client.get(f"{path}/status-changes/{body['change_id']}", headers={EXPECTED: scope}), scope, 404)
        assert database.read_bytes() == before


def test_standalone_event_creation_retains_the_request_and_latest_verified_event(tmp_path):
    active = tmp_path / "tracer.sqlite3"
    replacement = tmp_path / "replacement.sqlite3"
    parked = tmp_path / "original.sqlite3"
    event_id = str(uuid4())
    path = f"/home/events/{event_id}"
    registration = f"{path}/creation"
    creation = {
        "event_id": event_id, "kind": "interview", "title": "Synthetic independent interview",
        "starts_at": "2030-06-11T09:00:00Z", "ends_at": None, "card_key": None, "cancelled": False,
    }
    with open_workspace(active) as original:
        scope = original.get("/home/overview", params=OVERVIEW_WINDOW).headers[RECEIPT]
        headers = {EXPECTED: scope}
        assert original.get(registration).status_code == 422
        missing = original.get(registration, headers=headers)
        assert_receipt(missing, scope, 404)
        assert missing.json() == {"detail": "home.not_found"}
        saved = original.post("/home/events/workspace-create", json=creation, headers=headers)
        assert_receipt(saved, scope, 201)
        copyfile(active, replacement)
        with open_workspace(replacement) as other:
            copy_scope = other.get(path).headers[RECEIPT]
            assert copy_scope != scope
            rewritten = other.patch(path, json={"expected_revision": 0, "title": "Synthetic replacement only"})
            assert rewritten.status_code == 200
            assert_changed(other.get(registration, headers=headers))

        starts_at = "2030-06-12T11:30:00Z"
        adjustments = (
            {"adjustment_id": str(uuid4()), "expected_revision": 0, "starts_at": starts_at},
            {"adjustment_id": str(uuid4()), "expected_revision": 1, "cancelled": True},
        )
        with open_workspace(active) as second_window:
            for change in adjustments:
                assert_receipt(second_window.patch(f"{path}/workspace-adjust", json=change, headers=headers), scope)
        expected = {**saved.json(), "starts_at": starts_at, "cancelled": True, "revision": 2}
        before, alternate = active.read_bytes(), replacement.read_bytes()
        with selected_copy(active, replacement, parked):
            assert_changed(original.get(registration, headers=headers))
            assert active.read_bytes() == alternate
            assert parked.read_bytes() == before

        recovered = original.get(registration, headers=headers)
        assert_receipt(recovered, scope)
        assert recovered.json() == {"creation": creation, "event": expected}
        assert original.get(path, headers=headers).json() == expected
        assert active.read_bytes() == before
        assert replacement.read_bytes() == alternate
        assert rows(active, "home_events") == [expected]
        activity = rows(active, "home_activity_events")
        assert [entry["kind"] for entry in activity] == ["event_recorded", "event_adjusted", "event_adjusted"]
        assert activity[0]["subject_key"] == f"event_recorded:{event_id}"


def test_event_adjustment_receipt_and_activity_stay_in_the_verified_workspace(tmp_path):
    active = tmp_path / "tracer.sqlite3"
    replacement = tmp_path / "replacement.sqlite3"
    delayed = tmp_path / "delayed.sqlite3"
    parked = tmp_path / "original.sqlite3"
    with open_workspace(active) as original:
        application = save_application(original)
        event = schedule(original, interview(application))
        event_id = event["event_id"]
        route = f"/home/events/{event_id}"
        scoped = f"{route}/workspace-adjust"
        change_id = str(uuid4())
        receipt_path = f"{route}/adjustments/{change_id}"
        scope = original.get(route).headers[RECEIPT]
        headers = {EXPECTED: scope}
        request = {
            "adjustment_id": change_id, "expected_revision": 0, "starts_at": "2030-06-22T15:30:00Z",
        }
        assert original.patch(scoped, json=request).status_code == 422
        assert_changed(original.patch(route, json=request, headers=headers))
        assert_changed(original.patch(route, json=request, headers={EXPECTED: "legacy-unscoped"}))
        missing = original.get(receipt_path, headers=headers)
        assert_receipt(missing, scope, 404)
        assert missing.json() == {"detail": "home.adjustment_not_found"}

        copyfile(active, replacement)
        with open_workspace(replacement) as other:
            contrary = other.patch(route, json={**request, "starts_at": "2030-06-15T08:00:00Z"})
            assert contrary.status_code == 200 and RECEIPT not in contrary.headers
            assert contrary.json()["starts_at"] == "2030-06-15T08:00:00Z"
        before, alternate = active.read_bytes(), replacement.read_bytes()
        with selected_copy(active, replacement, parked):
            assert_changed(original.get(receipt_path, headers=headers))
            assert_changed(original.patch(scoped, json=request, headers=headers))
            with open_workspace(active) as restarted:
                assert restarted.get(receipt_path).json() == contrary.json()
                assert_changed(restarted.get(receipt_path, headers=headers))
                assert_changed(restarted.patch(scoped, json=request, headers=headers))
            assert active.read_bytes() == alternate
            assert parked.read_bytes() == before

        moved = original.patch(scoped, json=request, headers=headers)
        assert_receipt(moved, scope)
        assert moved.json() == {**event, "revision": 1, "starts_at": request["starts_at"]}
        cancelled = original.patch(scoped, json={
            "adjustment_id": str(uuid4()), "expected_revision": 1, "cancelled": True,
        }, headers=headers)
        assert_receipt(cancelled, scope)
        assert cancelled.json() == {**moved.json(), "revision": 2, "cancelled": True}

        stable = active.read_bytes()
        for recovered in (
            original.get(receipt_path, headers=headers),
            original.patch(scoped, json=request, headers=headers),
        ):
            assert_receipt(recovered, scope)
            assert recovered.json() == moved.json()
        legacy_read = original.get(receipt_path)
        assert legacy_read.status_code == 200 and RECEIPT not in legacy_read.headers
        assert legacy_read.json() == moved.json()
        stale = original.patch(scoped, json={**request, "adjustment_id": str(uuid4())}, headers=headers)
        assert stale.status_code == 409 and stale.json() == {"detail": "home.event_revision_conflict"}
        mismatch = original.patch(scoped, json={**request, "title": "Different request"}, headers=headers)
        assert mismatch.status_code == 409 and mismatch.json() == {"detail": "home.id_conflict"}
        assert original.get(route, headers=headers).json() == cancelled.json()
        assert active.read_bytes() == stable

        copyfile(active, delayed)
        with selected_copy(active, delayed, parked):
            assert_changed(original.get(receipt_path, headers=headers))
            with open_workspace(active) as restarted:
                assert_changed(restarted.get(receipt_path, headers=headers))
            assert active.read_bytes() == parked.read_bytes() == stable

        activity = original.get("/home/activity", params={
            **ACTIVITY_WINDOW, "include_interview_origins": "true",
        }, headers=headers)
        assert_receipt(activity, scope)
        subjects = [row["subject_key"] for row in activity.json()["events"] if row["kind"] == "event_adjusted"]
        assert subjects == [f"event_adjusted:{event_id}:1", f"event_adjusted:{event_id}:2"]
        assert [
            (item["event_id"], item["adjusted_revision"], item["cancelled"])
            for item in activity.json()["interview_origins"] if "adjusted_revision" in item
        ] == [(event_id, 1, True), (event_id, 2, True)]
    assert replacement.read_bytes() == alternate
    assert delayed.read_bytes() == stable


def test_scoped_event_adjustment_rolls_back_all_records_if_workspace_moves_at_commit(tmp_path, monkeypatch):
    active = tmp_path / "tracer.sqlite3"
    replacement = tmp_path / "replacement.sqlite3"
    parked = tmp_path / "original.sqlite3"
    with open_workspace(active) as client:
        application = save_application(client)
        event = schedule(client, interview(application))
        event_id = event["event_id"]
        route = f"/home/events/{event_id}"
        scope = client.get(route).headers[RECEIPT]
        headers = {EXPECTED: scope}
        body = {"adjustment_id": str(uuid4()), "expected_revision": 0, "cancelled": True}
        copyfile(active, replacement)
        before, alternate = active.read_bytes(), replacement.read_bytes()
        transaction = home_store.posting_transaction

        @contextmanager
        def move_after_adjustment(database, workspace_file, **options):
            with transaction(database, workspace_file, **options) as connection:
                yield connection
                assert options["write"] and workspace_file is not None
                assert connection.execute(
                    "SELECT json_extract(payload_json, '$.revision') FROM home_events WHERE event_id=?", (event_id,),
                ).fetchone() == (1,)
                assert connection.execute(
                    "SELECT count(*) FROM home_event_adjustments WHERE adjustment_id=?", (body["adjustment_id"],),
                ).fetchone() == (1,)
                assert connection.execute(
                    "SELECT count(*) FROM home_activity_events WHERE subject_key=?", (f"event_adjusted:{event_id}:1",),
                ).fetchone() == (1,)
                active.replace(parked)
                replacement.replace(active)

        try:
            with monkeypatch.context() as move:
                move.setattr(home_store, "posting_transaction", move_after_adjustment)
                assert_changed(client.patch(f"{route}/workspace-adjust", json=body, headers=headers))
            assert active.read_bytes() == alternate
            assert parked.read_bytes() == before
        finally:
            if parked.exists():
                active.replace(replacement)
                parked.replace(active)

        recovered_path = f"{route}/adjustments/{body['adjustment_id']}"
        assert_receipt(client.get(recovered_path, headers=headers), scope, 404)
        current = client.get(route, headers=headers)
        assert_receipt(current, scope)
        assert current.json() == event
        committed = client.patch(f"{route}/workspace-adjust", json=body, headers=headers)
        assert_receipt(committed, scope)
        assert committed.json() == {**event, "revision": 1, "cancelled": True}
        assert client.get(recovered_path, headers=headers).json() == committed.json()
    assert replacement.read_bytes() == alternate


@pytest.mark.parametrize("field", ["adjustment_id", "expected_revision"])
@pytest.mark.parametrize("missing", [True, False], ids=["omitted", "null"])
def test_scoped_adjustment_requires_complete_identity_without_leaving_writes(tmp_path, field, missing):
    database = tmp_path / "tracer.sqlite3"
    with open_workspace(database) as client:
        application = save_application(client)
        event = schedule(client, interview(application))
        route = f"/home/events/{event['event_id']}"
        scope = client.get(route).headers[RECEIPT]
        headers = {EXPECTED: scope}
        change_id = str(uuid4())
        request = {"adjustment_id": change_id, "expected_revision": 0, "cancelled": True}
        if missing:
            request.pop(field)
        else:
            request[field] = None
        before = database.read_bytes()
        activity = rows(database, "home_activity_events")
        response = client.patch(f"{route}/workspace-adjust", json=request, headers=headers)
        assert response.status_code == 422, response.text
        assert RECEIPT not in response.headers
        assert_receipt(client.get(f"{route}/adjustments/{change_id}", headers=headers), scope, 404)
        assert client.get(route, headers=headers).json() == event
        assert rows(database, "home_activity_events") == activity
        assert rows(database, "home_event_adjustments") == []
        assert database.read_bytes() == before
