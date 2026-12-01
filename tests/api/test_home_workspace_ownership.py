import json
import sqlite3
from contextlib import closing, contextmanager, nullcontext
from shutil import copyfile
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
        note_path = f"/home/applications/{application['application_id']}/interviews/{saved['event_id']}/{kind}"
        note = {"text": "  Original synthetic interview note.", "expected_revision": 0}
        assert original.put(note_path, json=note).status_code == 200
        activity = original.get("/home/activity", params={**ACTIVITY_WINDOW, "include_interview_origins": "true"})
        workspace_file = original.get(f"/posting/card/{application['card_key']}").headers[RECEIPT]
        assert_receipt(activity, workspace_file)
        assert activity.json()["interview_origins"][0]["starts_at"] == saved["starts_at"].replace("Z", "+00:00")
        assert_receipt(original.get(event_path), workspace_file)
        headers = {EXPECTED: workspace_file}
        assert_receipt(original.get(note_path, headers=headers), workspace_file)
        copyfile(active, copy)
        with open_workspace(copy) as replacement:
            assert replacement.put(note_path, json={"text": "Replacement-only note", "expected_revision": 1}).status_code == 200
        current_bytes, copy_bytes = active.read_bytes(), copy.read_bytes()

        with selected_copy(active, copy, parked):
            for path in (event_path, note_path):
                assert_changed(original.get(path, headers=headers))
            assert_changed(original.get("/home/activity", params=ACTIVITY_WINDOW, headers=headers))
            with open_workspace(active) as replacement:
                assert replacement.get(note_path).json()["text"] == "Replacement-only note"
                for path in (event_path, note_path):
                    assert_changed(replacement.get(path, headers=headers))
                assert_changed(replacement.get("/home/activity", params=ACTIVITY_WINDOW, headers=headers))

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
