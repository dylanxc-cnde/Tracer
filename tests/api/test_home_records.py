"""Contract tests for the Home shared-facts API (tasks, events, applications, activity).

Expected values come from the approved decision D06397dc9 (data rules and acceptance),
goal acceptance 4 and the stage acceptance, written as literals. Nothing here is derived
from production counting or serialization code. Every test uses a temporary SQLite
database through TestClient(create_app(database_path=...)); no real database, credential
store, provider or model is touched.

Approved rules exercised here:
- Home reads never create tables; the first explicit write (or a Card write hook) may.
- Saving a Card never creates an application; only an explicit POST does.
- Every stable ActivityEvent counts once; task completion counts once per task.
- Deleting a Card never cascades; references are marked ``card_missing``.
- Zero / unknown / not recorded / failed load are different states.
"""

import json
import sqlite3
import time
from collections import Counter
from contextlib import closing
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tracer.api.app import create_app
from tracer.postings import PostingCard
from tracer.postings.stores.posting_card_store import PostingCardStore
from tracer.settings.api_key_store import ApiKeyStore
from tracer.settings.models import (
    AIProvider,
    AIProviderSettings,
    AISettings,
    AppSettings,
    UserSettings,
)
from tracer.settings.settings_store import SettingsStore
from tracer.workspace_archive import DATABASE_FILENAME, export_workspace, restore_workspace

from tests.api.factories import make_card_update_request, make_posting_details, patch_current_card


PRIVATE = "PRIVATE-TITLE-do-not-echo"
INVALID = {"detail": "home.invalid_request"}
WIDE_RANGE = {"from": "2000-01-01T00:00:00+00:00", "to": "2100-01-01T00:00:00+00:00"}
# Local day 2030-06-10 with the client-supplied half-open windows of the approved
# rules: 14 days for Upcoming and 7 days for interviews.
FIXED_WINDOW = {
    "today": "2030-06-10",
    "day_start": "2030-06-10T00:00:00+00:00",
    "day_end": "2030-06-11T00:00:00+00:00",
    "upcoming_end": "2030-06-24T00:00:00+00:00",
    "interviews_end": "2030-06-17T00:00:00+00:00",
}


@pytest.fixture(autouse=True)
def block_external_services(monkeypatch):
    def fail_access(*args, **kwargs):
        pytest.fail("Home tests must not use credentials, AI clients or suppliers")

    monkeypatch.setattr("tracer.settings.api_key_store._create_system_backend", fail_access)
    monkeypatch.setattr("tracer.api.postings.OpenAI", fail_access)


@pytest.fixture
def database_path(tmp_path):
    return tmp_path / "tracer.sqlite3"


@pytest.fixture
def key_store():
    return Mock(spec=ApiKeyStore)


@pytest.fixture
def client(database_path, key_store):
    with TestClient(create_app(database_path=database_path, api_key_store=key_store)) as client:
        yield client


# ------------------------------------------------------------------ helpers


def home_tables(database_path):
    with closing(sqlite3.connect(database_path)) as connection:
        names = {
            row[0]
            for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
    return {name for name in names if name.startswith("home_")}


def now_window(*, shift=timedelta(0)):
    """A window around the real clock; completion timestamps are set by the server."""
    now = datetime.now(timezone.utc) + shift
    return {
        "today": now.date().isoformat(),
        "day_start": (now - timedelta(hours=1)).isoformat(),
        "day_end": (now + timedelta(hours=1)).isoformat(),
        "upcoming_end": (now + timedelta(days=14)).isoformat(),
        "interviews_end": (now + timedelta(days=7)).isoformat(),
    }


def get_overview(client, window=None):
    response = client.get("/home/overview", params=window or FIXED_WINDOW)
    assert response.status_code == 200, response.text
    return response.json()


def get_activity(client, params=None):
    response = client.get("/home/activity", params=params or WIDE_RANGE)
    assert response.status_code == 200, response.text
    return response.json()


def transition_origin(event, application_id):
    return {
        "application_id": application_id,
        "transition_id": event["subject_key"].split(":", 1)[1],
    }


def activity_kinds(client):
    return Counter(event["kind"] for event in get_activity(client)["events"])


def post_task(client, title="Write the cover letter", due_on=None, task_id=None):
    body = {"task_id": task_id or str(uuid4()), "title": title}
    if due_on is not None:
        body["due_on"] = due_on
    return client.post("/home/tasks", json=body)


def post_event(client, kind, starts_at, title="Interview with the data team", **extra):
    body = {"event_id": str(uuid4()), "kind": kind, "title": title, "starts_at": starts_at, **extra}
    return client.post("/home/events", json=body)


def post_application(client, card_key, application_id=None, applied_on="2030-06-09", **extra):
    body = {
        "application_id": application_id or str(uuid4()),
        "card_key": card_key,
        "applied_on": applied_on,
        **extra,
    }
    return client.post("/home/applications", json=body)


def save_card(client, title="Working Student Data Analytics"):
    """Save a Card through the real HTTP flow, which fires the Card activity hook."""
    imported = client.post(
        "/posting/import",
        json={"kind": "text", "text": "Posting text for the Home tests.", "source_url": None},
    )
    assert imported.status_code == 201
    posting = make_posting_details().model_dump(mode="json")
    posting["identity"]["position_title"]["value"] = title
    response = client.post(
        "/posting/card",
        json={
            "import_key": imported.json()["import_key"],
            "posting": posting,
            "posting_alias": None,
            "user_notes": None,
            "tags": [],
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def ids(items, key):
    return {item[key] for item in items}


# ------------------------------------------------------------------ HB-EMPTY


def test_empty_database_reads_return_empty_structures_without_creating_tables(
    client, database_path
):
    overview = get_overview(client)
    activity = get_activity(client)
    activity_with_statuses = get_activity(
        client, {**WIDE_RANGE, "include_application_statuses": True}
    )

    assert overview["today"]["tasks"] == []
    assert overview["today"]["completed_count"] == 0
    assert overview["today"]["completed_tasks"] == []
    assert overview["today"]["events"] == []
    assert overview["upcoming"] == {"events": [], "tasks": []}
    assert overview["your_search"] == {"active": 0, "awaiting_reply": 0, "interviews": 0}
    assert overview["applications"] == []
    assert overview["recent_jobs"] == []
    assert overview["saved_jobs"] == []
    assert overview["recent_activity"] == []
    assert overview["ai_usage"]["providers"] == []
    assert activity == {"events": [], "recording_started_at": None}
    assert activity_with_statuses == {**activity, "application_statuses": []}
    assert home_tables(database_path) == set()


def test_corrupt_stored_home_data_is_a_load_failure_not_empty_data(client, database_path):
    assert post_task(client).status_code == 201
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute("UPDATE home_tasks SET payload_json = ?", ("{not valid json",))

    response = client.get("/home/overview", params=FIXED_WINDOW)

    assert response.status_code == 503
    assert response.json() == {"detail": "home.storage_unavailable"}


# ------------------------------------------------------------------- HB-TASK


def test_task_creation_is_idempotent_by_client_uuid_and_conflicts_on_other_content(client):
    task_id = str(uuid4())

    first = post_task(client, "Write the cover letter", "2030-06-10", task_id)
    replay = post_task(client, "Write the cover letter", "2030-06-10", task_id)
    conflict = post_task(client, "A different title", "2030-06-10", task_id)

    assert first.status_code == 201
    assert first.json()["task_id"] == task_id
    assert first.json()["title"] == "Write the cover letter"
    assert first.json()["due_on"] == "2030-06-10"
    assert first.json()["completed_at"] is None
    assert first.json()["created_at"] is not None
    assert replay.status_code == 201
    assert replay.json() == first.json()
    assert conflict.status_code == 409
    assert conflict.json() == {"detail": "home.id_conflict"}

    tasks = get_overview(client)["today"]["tasks"]
    assert [task["task_id"] for task in tasks] == [task_id]
    assert tasks[0]["title"] == "Write the cover letter"
    # Creating a task is not a recorded workspace operation.
    assert get_activity(client) == {"events": [], "recording_started_at": None}


def test_task_completion_counts_once_even_after_reopen_and_complete_again(client):
    task_id = post_task(client, due_on=datetime.now(timezone.utc).date().isoformat()).json()[
        "task_id"
    ]
    window = now_window()

    completed = client.post(f"/home/tasks/{task_id}/complete")
    assert completed.status_code == 200
    first_completed_at = completed.json()["completed_at"]
    assert first_completed_at is not None
    overview = get_overview(client, window)
    assert overview["today"]["completed_count"] == 1
    assert ids(overview["today"]["completed_tasks"], "task_id") == {task_id}
    assert task_id not in ids(overview["today"]["tasks"], "task_id")
    assert activity_kinds(client)["task_completed"] == 1

    repeated = client.post(f"/home/tasks/{task_id}/complete")
    assert repeated.status_code == 200
    assert repeated.json()["completed_at"] == first_completed_at
    assert activity_kinds(client)["task_completed"] == 1

    reopened = client.post(f"/home/tasks/{task_id}/reopen")
    assert reopened.status_code == 200
    assert reopened.json()["completed_at"] is None
    overview = get_overview(client, window)
    assert overview["today"]["completed_count"] == 0
    assert task_id in ids(overview["today"]["tasks"], "task_id")
    # History survives the reopen.
    assert activity_kinds(client)["task_completed"] == 1

    completed_again = client.post(f"/home/tasks/{task_id}/complete")
    assert completed_again.status_code == 200
    assert completed_again.json()["completed_at"] is not None
    assert get_overview(client, window)["today"]["completed_count"] == 1
    assert activity_kinds(client)["task_completed"] == 1


def test_unknown_task_cannot_be_completed_or_reopened(client):
    missing = uuid4()

    for action in ("complete", "reopen"):
        response = client.post(f"/home/tasks/{missing}/{action}")

        assert response.status_code == 404
        assert response.json() == {"detail": "home.not_found"}


def test_completion_outside_the_today_window_is_not_counted_today(client):
    task_id = post_task(client).json()["task_id"]
    assert client.post(f"/home/tasks/{task_id}/complete").status_code == 200

    past_day = get_overview(client, now_window(shift=timedelta(days=-3)))
    current_day = get_overview(client, now_window())

    assert past_day["today"]["completed_count"] == 0
    assert past_day["today"]["completed_tasks"] == []
    assert current_day["today"]["completed_count"] == 1


def test_task_dates_decide_today_and_upcoming_placement(client):
    overdue = post_task(client, "Overdue", "2030-06-09").json()["task_id"]
    due_today = post_task(client, "Due today", "2030-06-10").json()["task_id"]
    undated = post_task(client, "No date").json()["task_id"]
    tomorrow = post_task(client, "Tomorrow", "2030-06-11").json()["task_id"]
    day_13 = post_task(client, "Day 13", "2030-06-23").json()["task_id"]
    day_14 = post_task(client, "Day 14", "2030-06-24").json()["task_id"]
    done_tomorrow = post_task(client, "Finished", "2030-06-12").json()["task_id"]
    assert client.post(f"/home/tasks/{done_tomorrow}/complete").status_code == 200

    overview = get_overview(client)

    # Today lists incomplete tasks that are due today, overdue or undated; future
    # tasks wait. Upcoming covers the 14 date facts [today, today + 14).
    assert ids(overview["today"]["tasks"], "task_id") == {overdue, due_today, undated}
    assert ids(overview["upcoming"]["tasks"], "task_id") == {due_today, tomorrow, day_13}
    assert day_14 not in ids(overview["upcoming"]["tasks"], "task_id")
    assert done_tomorrow not in ids(overview["upcoming"]["tasks"], "task_id")


# ------------------------------------------------------------------ HB-EVENT


def test_event_creation_and_adjustment_keep_upcoming_and_interview_counts_consistent(client):
    today_interview = post_event(client, "interview", "2030-06-10T09:00:00+00:00")
    later_interview = post_event(client, "interview", "2030-06-20T10:00:00+00:00")
    far_interview = post_event(client, "interview", "2030-06-25T10:00:00+00:00")
    deadline = post_event(client, "deadline", "2030-06-12T12:00:00+00:00", title="Portal closes")
    assert {r.status_code for r in (today_interview, later_interview, deadline, far_interview)} == {201}
    assert today_interview.json()["created_at"] is not None
    assert today_interview.json()["cancelled"] is False
    today_id = today_interview.json()["event_id"]
    later_id = later_interview.json()["event_id"]
    deadline_id = deadline.json()["event_id"]

    overview = get_overview(client)
    assert ids([item["event"] for item in overview["today"]["events"]], "event_id") == {today_id}
    assert ids([item["event"] for item in overview["upcoming"]["events"]], "event_id") == {
        today_id,
        later_id,
        deadline_id,
    }
    assert ids([item["event"] for item in overview["brief_interviews"]], "event_id") == {
        today_id, later_id, far_interview.json()["event_id"],
    }
    # Only interviews inside the seven-day window count; the deadline never does.
    assert overview["your_search"]["interviews"] == 1

    moved_in = client.patch(
        f"/home/events/{later_id}", json={"starts_at": "2030-06-14T10:00:00+00:00", "expected_revision": 0}
    )
    assert moved_in.status_code == 200
    assert get_overview(client)["your_search"]["interviews"] == 2

    moved_out = client.patch(
        f"/home/events/{later_id}", json={"starts_at": "2030-07-01T10:00:00+00:00", "expected_revision": 1}
    )
    assert moved_out.status_code == 200
    overview = get_overview(client)
    assert overview["your_search"]["interviews"] == 1
    assert later_id not in ids([item["event"] for item in overview["upcoming"]["events"]], "event_id")


def test_cancelled_events_are_not_counted_or_listed(client):
    interview = post_event(client, "interview", "2030-06-10T09:00:00+00:00").json()["event_id"]
    other = post_event(client, "other", "2030-06-11T09:00:00+00:00", title="Career fair")
    other_id = other.json()["event_id"]

    cancelled = client.patch(f"/home/events/{interview}", json={"cancelled": True, "expected_revision": 0})

    assert cancelled.status_code == 200
    assert cancelled.json()["cancelled"] is True
    overview = get_overview(client)
    assert overview["today"]["events"] == []
    assert ids([item["event"] for item in overview["upcoming"]["events"]], "event_id") == {other_id}
    assert overview["your_search"]["interviews"] == 0


def test_unchanged_event_patch_adds_no_activity_and_unknown_event_is_not_found(client):
    event_id = post_event(client, "deadline", "2030-06-12T12:00:00+00:00").json()["event_id"]
    assert activity_kinds(client) == Counter({"event_recorded": 1})

    unchanged = client.patch(f"/home/events/{event_id}", json={"title": "Interview with the data team", "expected_revision": 0})
    assert unchanged.status_code == 200
    assert activity_kinds(client) == Counter({"event_recorded": 1})

    changed = client.patch(f"/home/events/{event_id}", json={"title": "Portal closes", "expected_revision": 0})
    assert changed.status_code == 200
    assert changed.json()["title"] == "Portal closes"
    assert activity_kinds(client) == Counter({"event_recorded": 1, "event_adjusted": 1})

    missing = client.patch(f"/home/events/{uuid4()}", json={"title": "Whatever"})
    assert missing.status_code == 404
    assert missing.json() == {"detail": "home.not_found"}


def test_event_creation_replays_by_uuid_and_conflicts_on_other_content(client):
    event_id = str(uuid4())
    body = {
        "event_id": event_id,
        "kind": "interview",
        "title": "Interview with the data team",
        "starts_at": "2030-06-10T09:00:00+00:00",
    }

    first = client.post("/home/events", json=body)
    replay = client.post("/home/events", json=body)
    conflict = client.post("/home/events", json={**body, "kind": "deadline"})

    assert first.status_code == 201
    assert replay.status_code == 201
    assert replay.json() == first.json()
    assert conflict.status_code == 409
    assert conflict.json() == {"detail": "home.id_conflict"}
    assert activity_kinds(client) == Counter({"event_recorded": 1})
    assert len(get_overview(client)["upcoming"]["events"]) == 1


# -------------------------------------------------------------------- HB-APP


def test_saving_a_card_creates_no_application_and_only_explicit_recording_counts(client):
    card = save_card(client)
    card_key = card["card_key"]

    overview = get_overview(client)
    assert overview["your_search"] == {"active": 0, "awaiting_reply": 0, "interviews": 0}
    assert overview["applications"] == []
    assert [job["card"]["card_key"] for job in overview["recent_jobs"]] == [card_key]
    assert overview["recent_jobs"][0]["application"] is None
    assert activity_kinds(client) == Counter({"card_saved": 1})

    recorded = post_application(client, card_key)

    assert recorded.status_code == 201
    assert recorded.json()["card_key"] == card_key
    assert recorded.json()["status"] == "applied"
    assert recorded.json()["applied_on"] == "2030-06-09"
    assert recorded.json()["created_at"] is not None
    assert recorded.json()["updated_at"] is not None
    overview = get_overview(client)
    assert overview["your_search"]["active"] == 1
    assert overview["your_search"]["awaiting_reply"] == 1
    assert [item["record"]["card_key"] for item in overview["applications"]] == [card_key]
    assert overview["recent_jobs"][0]["application"]["application_id"] == recorded.json()["application_id"]
    assert activity_kinds(client) == Counter({"card_saved": 1, "application_recorded": 1})


def test_only_cards_with_explicit_applications_are_counted(client):
    applied = save_card(client, "Applied role")["card_key"]
    save_card(client, "Only saved role")
    save_card(client, "Another saved role")

    assert post_application(client, applied).status_code == 201

    your_search = get_overview(client)["your_search"]
    assert your_search["active"] == 1
    assert your_search["awaiting_reply"] == 1


def test_overview_names_older_applications_from_current_cards(client, database_path):
    older_titles = (
        "Werkstudentin für barrierefreie Fahrgastinformation im Rheinland (DEMO)",
        "Praktikum zur Planung kommunaler Energieversorgungsnetze in Berlin (DEMO)",
    )
    store = PostingCardStore(database_path)
    older_cards = []
    for offset, title in enumerate(older_titles):
        details = make_posting_details().model_dump(mode="json")
        details["identity"]["position_title"]["value"] = title
        if offset == 0:
            details["application_instructions"]["application_deadline"] = {"value": "2030-06-12", "origin": "source"}
            details["compensation"]["entries"] = [{
                "compensation_type": "base_salary", "origin": "source", "currency": "EUR", "period": "hour",
                "minimum_amount": 19, "maximum_amount": None, "pay_basis": "gross",
                "applicable_groups": [], "payment_conditions": None,
            }]
        card = PostingCard(
            import_key=uuid4(),
            posting=details,
            created_at=datetime(2026, 1, 1, tzinfo=timezone.utc) + timedelta(days=offset),
        )
        store.add(card)
        older_cards.append(card)

    newer_keys = {save_card(client, f"Newer saved job {index}")["card_key"] for index in range(5)}
    first_key, second_key = (str(card.card_key) for card in older_cards)
    jobs = {job["card_key"]: job for job in get_overview(client)["saved_jobs"]}
    assert set(jobs) == newer_keys | {first_key, second_key}
    assert jobs[first_key]["deadline"] == "2030-06-12"
    assert jobs[first_key]["hourly_eur"] is True
    assert jobs[second_key]["deadline"] is None
    assert jobs[second_key]["hourly_eur"] is False
    suggested_id = jobs[first_key]["suggested_task_id"]
    assert suggested_id is not None
    for _ in range(2):
        assert post_task(client, older_titles[0], "2030-06-12", suggested_id).status_code == 201
    overview = get_overview(client)
    assert [task["task_id"] for task in overview["upcoming"]["tasks"]] == [suggested_id]
    assert next(job for job in overview["saved_jobs"] if job["card_key"] == first_key)["suggested_task_id"] is None
    first = post_application(client, first_key)
    second = post_application(client, second_key, status="interviewing")
    assert first.status_code == second.status_code == 201

    def applications_by_card():
        overview = get_overview(client)
        assert {job["card"]["card_key"] for job in overview["recent_jobs"]} == newer_keys
        return {view["record"]["card_key"]: view for view in overview["applications"]}

    assert applications_by_card() == {
        first_key: {"record": first.json(), "card_missing": False, "card_title": older_titles[0]},
        second_key: {"record": second.json(), "card_missing": False, "card_title": older_titles[1]},
    }

    alias = "Meine Werkstudentenstelle in der Fahrgastinformation (DEMO)"
    updated = patch_current_card(
        client,
        f"/posting/card/{first_key}",
        json=make_card_update_request(position_title=older_titles[0], posting_alias=alias),
    )
    assert updated.status_code == 200
    assert applications_by_card()[first_key]["card_title"] == alias

    assert client.delete(f"/posting/card/{second_key}").status_code == 204
    assert applications_by_card()[second_key] == {
        "record": second.json(), "card_missing": True, "card_title": None,
    }


def test_application_recording_is_idempotent_and_one_per_card(client):
    card_key = save_card(client)["card_key"]
    application_id = str(uuid4())

    first = post_application(client, card_key, application_id)
    replay = post_application(client, card_key, application_id)
    second_for_card = post_application(client, card_key)
    conflict = post_application(client, card_key, application_id, applied_on="2030-06-01")

    assert first.status_code == 201
    assert replay.status_code == 201
    assert replay.json() == first.json()
    assert second_for_card.status_code == 409
    assert second_for_card.json() == {"detail": "home.application_exists"}
    assert conflict.status_code == 409
    assert conflict.json() == {"detail": "home.id_conflict"}
    overview = get_overview(client)
    assert len(overview["applications"]) == 1
    assert overview["your_search"]["active"] == 1
    assert activity_kinds(client)["application_recorded"] == 1


def test_application_cv_version_is_saved_preserved_and_part_of_replay(client):
    card_key = save_card(client)["card_key"]
    application_id = str(uuid4())
    label = "Lebenslauf Datenanalyse – November \u2708\ufe0f"
    created = post_application(
        client, card_key, application_id, cv_version=f"  {label}  "
    )
    assert created.status_code == 201
    assert created.json()["cv_version"] == label
    assert post_application(
        client, card_key, application_id, cv_version=label
    ).json() == (created.json())
    different_version = post_application(
        client, card_key, application_id, cv_version="Lebenslauf Engineering"
    )
    assert different_version.status_code == 409
    assert different_version.json() == {"detail": "home.id_conflict"}

    application_path = f"/home/applications/{application_id}"
    updated = client.patch(application_path, json={"status": "interviewing"})
    assert updated.status_code == 200
    assert updated.json()["status"] == "interviewing"
    assert updated.json()["cv_version"] == label
    assert get_overview(client)["applications"][0]["record"] == updated.json()
    assert (
        post_application(client, card_key, application_id, cv_version=label).json()
        == updated.json()
    )
    assert activity_kinds(client)["application_recorded"] == 1


def test_application_cover_letter_version_is_saved_and_preserved_with_cv(client):
    card_key = save_card(client)["card_key"]
    application_id = str(uuid4())
    cv_label = "Lebenslauf 2026"
    label = "Anschreiben – Mobilitätsplanung"
    versions = {"cv_version": cv_label, "cover_letter_version": label}
    created = post_application(
        client,
        card_key,
        application_id,
        cv_version=cv_label,
        cover_letter_version=f"  {label} ",
    )
    assert created.status_code == 201
    assert {field: created.json()[field] for field in versions} == versions

    application_path = f"/home/applications/{application_id}"
    updated = client.patch(application_path, json={"status": "interviewing"})
    assert updated.status_code == 200
    assert updated.json()["status"] == "interviewing"
    assert {field: updated.json()[field] for field in versions} == versions
    assert get_overview(client)["applications"][0]["record"] == updated.json()
    replay = post_application(client, card_key, application_id, **versions)
    assert replay.status_code == 201
    assert replay.json() == updated.json()

    conflict = post_application(
        client,
        card_key,
        application_id,
        cv_version=cv_label,
        cover_letter_version="Anderes Anschreiben",
    )
    assert conflict.status_code == 409
    assert conflict.json() == {"detail": "home.id_conflict"}
    assert activity_kinds(client)["application_recorded"] == 1


@pytest.mark.parametrize(
    ("stored_versions", "absent_fields"),
    [
        ({}, ("cv_version", "cover_letter_version")),
        ({"cv_version": "Lebenslauf 2026"}, ("cover_letter_version",)),
    ],
    ids=["pre-documents", "cv-only"],
)
def test_legacy_application_receipt_replays_without_unspecified_versions(
    client, database_path, stored_versions, absent_fields
):
    card_key = save_card(client)["card_key"]
    application_id = str(uuid4())
    request = {
        "application_id": application_id,
        "card_key": card_key,
        "applied_on": "2030-06-09",
        "status": "applied",
        **stored_versions,
    }
    receipt = {
        **request,
        "created_at": "2030-06-09T09:00:00Z",
        "updated_at": "2030-06-09T09:00:00Z",
    }
    request_json = json.dumps(request, separators=(",", ":"))
    receipt_json = json.dumps(receipt, separators=(",", ":"))
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute(
            "INSERT INTO home_applications VALUES (?, ?, ?, ?)",
            (application_id, card_key, request_json, receipt_json),
        )

    versions = [stored_versions] + [
        {**stored_versions, field: value}
        for field in absent_fields
        for value in (None, " \t\u00a0 ", "\u200b", " \ufe0f ")
    ]
    for request_versions in versions:
        replay = post_application(client, card_key, application_id, **request_versions)
        assert replay.status_code == 201
        assert replay.json() == receipt
    assert get_overview(client)["applications"][0]["record"] == receipt
    with closing(sqlite3.connect(database_path)) as connection:
        assert connection.execute(
            "SELECT request_json, payload_json FROM home_applications "
            "WHERE application_id = ?",
            (application_id,),
        ).fetchone() == (request_json, receipt_json)


@pytest.mark.parametrize("version", [7, "x" * 201], ids=["non-text", "too-long"])
@pytest.mark.parametrize("field", ["cv_version", "cover_letter_version"])
def test_application_document_version_rejects_invalid_input(client, field, version):
    card_key = save_card(client)["card_key"]
    response = post_application(client, card_key, **{field: version})
    assert response.status_code == 422
    assert response.json() == INVALID
    assert get_overview(client)["applications"] == []
    assert activity_kinds(client)["application_recorded"] == 0


def test_application_for_an_unknown_card_is_not_found_and_writes_nothing(client):
    response = post_application(client, str(uuid4()))

    assert response.status_code == 404
    assert response.json() == {"detail": "home.card_not_found"}
    assert get_overview(client)["applications"] == []
    assert get_activity(client)["events"] == []


def test_status_changes_append_application_events_and_follow_the_approved_counts(
    client, database_path
):
    card_key = save_card(client)["card_key"]
    application_id = post_application(client, card_key).json()["application_id"]

    def statuses():
        with closing(sqlite3.connect(database_path)) as connection:
            rows = connection.execute(
                "SELECT payload_json FROM home_application_events "
                "WHERE application_id = ? ORDER BY rowid",
                (application_id,),
            ).fetchall()
        return [json.loads(row[0])["status"] for row in rows]

    assert statuses() == ["applied"]

    interviewing = client.patch(
        f"/home/applications/{application_id}", json={"status": "interviewing"}
    )
    assert interviewing.status_code == 200
    assert interviewing.json()["status"] == "interviewing"
    your_search = get_overview(client)["your_search"]
    assert your_search["active"] == 1
    assert your_search["awaiting_reply"] == 0
    assert statuses() == ["applied", "interviewing"]
    assert activity_kinds(client)["application_status_changed"] == 1

    unchanged = client.patch(
        f"/home/applications/{application_id}", json={"status": "interviewing"}
    )
    assert unchanged.status_code == 200
    assert statuses() == ["applied", "interviewing"]
    assert activity_kinds(client)["application_status_changed"] == 1

    offer = client.patch(f"/home/applications/{application_id}", json={"status": "offer"})
    assert offer.status_code == 200
    # A finished application is no longer part of the active search.
    assert get_overview(client)["your_search"] == {
        "active": 0,
        "awaiting_reply": 0,
        "interviews": 0,
    }
    assert statuses() == ["applied", "interviewing", "offer"]
    assert activity_kinds(client)["application_status_changed"] == 2


def test_unknown_application_status_change_is_not_found(client):
    response = client.patch(f"/home/applications/{uuid4()}", json={"status": "offer"})

    assert response.status_code == 404
    assert response.json() == {"detail": "home.not_found"}


# ---------------------------------------------------------------- HB-CARDDEL


def test_deleting_a_card_keeps_applications_and_history_and_marks_them_missing(client):
    removed = save_card(client, "Role that will be deleted")["card_key"]
    kept = save_card(client, "Role that stays")["card_key"]
    application_id = post_application(client, removed).json()["application_id"]
    event_id = post_event(
        client, "interview", "2030-06-12T09:00:00+00:00", card_key=removed
    ).json()["event_id"]
    before = get_overview(client)
    assert [item["card_missing"] for item in before["applications"]] == [False]

    assert client.delete(f"/posting/card/{removed}").status_code == 204

    overview = get_overview(client)
    # No cascade: the application and its reference survive and are flagged.
    assert [item["record"]["application_id"] for item in overview["applications"]] == [
        application_id
    ]
    assert [item["card_missing"] for item in overview["applications"]] == [True]
    assert overview["your_search"]["active"] == 1
    upcoming = {item["event"]["event_id"]: item for item in overview["upcoming"]["events"]}
    assert upcoming[event_id]["card_missing"] is True
    # Recent jobs only lists live Cards.
    assert [job["card"]["card_key"] for job in overview["recent_jobs"]] == [kept]
    # Recent activity retains the deleted Card's history, marked as missing.
    by_card = {}
    for item in overview["recent_activity"]:
        by_card.setdefault(item["event"]["card_key"], []).append(item)
    assert {item["event"]["kind"] for item in by_card[removed]} == {
        "card_saved",
        "application_recorded",
        "event_recorded",
    }
    assert all(item["card_missing"] is True for item in by_card[removed])
    assert all(item["card_missing"] is False for item in by_card[kept])
    assert activity_kinds(client) == Counter(
        {"card_saved": 2, "application_recorded": 1, "event_recorded": 1}
    )


def test_new_references_to_a_deleted_card_are_rejected(client):
    card_key = save_card(client)["card_key"]
    assert client.delete(f"/posting/card/{card_key}").status_code == 204

    event = post_event(client, "other", "2030-06-12T09:00:00+00:00", card_key=card_key)
    application = post_application(client, card_key)

    assert event.status_code == 404
    assert event.json() == {"detail": "home.card_not_found"}
    assert application.status_code == 404
    assert application.json() == {"detail": "home.card_not_found"}


# ------------------------------------------------------------- HB-CARDHOOK


def test_card_writes_record_one_activity_per_saved_or_substantive_update(client):
    card = save_card(client)
    card_key = card["card_key"]

    events = get_activity(client)["events"]
    assert [(event["kind"], event["card_key"]) for event in events] == [("card_saved", card_key)]

    first_edit = patch_current_card(
        client,
        f"/posting/card/{card_key}", json=make_card_update_request(user_notes="First note")
    )
    assert first_edit.status_code == 200
    assert activity_kinds(client) == Counter({"card_saved": 1, "card_updated": 1})

    unchanged = patch_current_card(
        client,
        f"/posting/card/{card_key}", json=make_card_update_request(user_notes="First note")
    )
    assert unchanged.status_code == 200
    assert unchanged.json() == first_edit.json()
    assert activity_kinds(client) == Counter({"card_saved": 1, "card_updated": 1})

    second_edit = patch_current_card(
        client,
        f"/posting/card/{card_key}", json=make_card_update_request(user_notes="Second note")
    )
    assert second_edit.status_code == 200
    assert activity_kinds(client) == Counter({"card_saved": 1, "card_updated": 2})


def test_rejected_or_missing_card_updates_record_no_activity(client):
    card_key = save_card(client)["card_key"]
    invalid = make_card_update_request(user_notes="Never saved")
    invalid["responsibilities"] = "not a list"

    assert patch_current_card(client, f"/posting/card/{card_key}", json=invalid).status_code == 422
    assert (
        patch_current_card(client, f"/posting/card/{uuid4()}", json=make_card_update_request()).status_code
        == 404
    )

    assert activity_kinds(client) == Counter({"card_saved": 1})


def test_activity_storage_failure_preserves_created_card_and_rolls_back_edits(client, database_path):
    # Occupy the activity table name with an incompatible table so inserts fail.
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute("CREATE TABLE home_activity_events (unrelated TEXT)")

    card = save_card(client)

    stored = client.get(f"/posting/card/{card['card_key']}")
    assert stored.status_code == 200
    assert stored.json() == card
    before = database_path.read_bytes()
    edited = patch_current_card(
        client,
        f"/posting/card/{card['card_key']}",
        json=make_card_update_request(user_notes="Must be saved with Activity"),
    )
    assert (edited.status_code, edited.json()) == (503, {"detail": "posting.card_storage_unavailable"})
    assert database_path.read_bytes() == before
    assert client.get(f"/posting/card/{card['card_key']}").json() == card
    assert client.get(f"/posting/card/{card['card_key']}/original").json() == card


# ---------------------------------------------------------------- HB-PERSIST


def test_records_read_the_same_after_the_app_is_rebuilt_on_the_same_database(
    database_path, key_store
):
    window = now_window()
    # The event must fall inside the queried window (day_end is now + 1h), otherwise
    # comparing overviews could not detect a lost schedule record after the restart.
    event_start = (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat()
    task_id = str(uuid4())
    with TestClient(create_app(database_path=database_path, api_key_store=key_store)) as first:
        assert post_task(first, "Survives restart", "2030-06-10", task_id).status_code == 201
        assert first.post(f"/home/tasks/{task_id}/complete").status_code == 200
        card_key = save_card(first)["card_key"]
        application_id = post_application(first, card_key).json()["application_id"]
        assert (
            first.patch(
                f"/home/applications/{application_id}", json={"status": "interviewing"}
            ).status_code
            == 200
        )
        created_event = post_event(first, "interview", event_start, title="Survives restart interview")
        assert created_event.status_code == 201
        event_id = created_event.json()["event_id"]
        overview_before = get_overview(first, window)
        activity_before = get_activity(first)
        scheduled_before = [
            item["event"] for item in overview_before["today"]["events"]
            if item["event"]["event_id"] == event_id
        ]
        assert len(scheduled_before) == 1
        assert scheduled_before[0]["title"] == "Survives restart interview"
        assert scheduled_before[0]["kind"] == "interview"
        assert overview_before["your_search"]["interviews"] == 1

    with TestClient(create_app(database_path=database_path, api_key_store=key_store)) as second:
        overview_after = get_overview(second, window)
        assert overview_after == overview_before
        scheduled_after = [
            item["event"] for item in overview_after["today"]["events"]
            if item["event"]["event_id"] == event_id
        ]
        assert scheduled_after == scheduled_before
        assert get_activity(second) == activity_before
        # A lost response after restart can be reconciled with the same UUID, and a
        # repeated completion still does not add a second recorded operation.
        assert post_task(second, "Survives restart", "2030-06-10", task_id).status_code == 201
        assert second.post(f"/home/tasks/{task_id}/complete").status_code == 200
        assert get_activity(second) == activity_before


# ------------------------------------------------------------------ HB-VALID


@pytest.mark.parametrize(
    "request_args",
    [
        pytest.param(("post", "/home/tasks", {"json": {"task_id": "not-a-uuid", "title": PRIVATE}}), id="task-bad-uuid"),
        pytest.param(("post", "/home/tasks", {"json": {"task_id": str(uuid4()), "title": ""}}), id="task-empty-title"),
        pytest.param(("post", "/home/tasks", {"json": {"task_id": str(uuid4()), "title": PRIVATE * 20}}), id="task-title-too-long"),
        pytest.param(("post", "/home/tasks", {"json": {"task_id": str(uuid4()), "title": PRIVATE, "notes": PRIVATE}}), id="task-extra-field"),
        pytest.param(("post", "/home/tasks", {"json": {"task_id": str(uuid4()), "title": PRIVATE, "due_on": "next week"}}), id="task-bad-date"),
        pytest.param(("post", f"/home/tasks/{PRIVATE}/complete", {}), id="complete-bad-path-id"),
        pytest.param(("post", "/home/events", {"json": {"event_id": str(uuid4()), "kind": "interview", "title": PRIVATE, "starts_at": "2030-06-10T09:00:00"}}), id="event-naive-time"),
        pytest.param(("post", "/home/events", {"json": {"event_id": str(uuid4()), "kind": "interview", "title": PRIVATE, "starts_at": "2030-06-10T09:00:00+00:00", "ends_at": "2030-06-10T08:00:00+00:00"}}), id="event-end-before-start"),
        pytest.param(("post", "/home/events", {"json": {"event_id": str(uuid4()), "kind": "party", "title": PRIVATE, "starts_at": "2030-06-10T09:00:00+00:00"}}), id="event-bad-kind"),
        pytest.param(("post", "/home/applications", {"json": {"application_id": str(uuid4()), "card_key": str(uuid4()), "applied_on": "2030-06-09", "status": PRIVATE}}), id="application-bad-status"),
        pytest.param(("post", "/home/applications", {"json": {"application_id": str(uuid4()), "card_key": PRIVATE, "applied_on": "2030-06-09"}}), id="application-bad-card-key"),
        pytest.param(("post", "/home/applications", {"json": {"application_id": str(uuid4()), "card_key": str(uuid4()), "applied_on": PRIVATE}}), id="application-bad-date"),
        pytest.param(("get", "/home/overview", {"params": {"today": PRIVATE}}), id="overview-missing-and-bad-params"),
        pytest.param(("get", "/home/overview", {"params": {**FIXED_WINDOW, "day_start": "2030-06-10T00:00:00"}}), id="overview-naive-window"),
        pytest.param(("get", "/home/overview", {"params": {**FIXED_WINDOW, "day_end": "2030-06-09T00:00:00+00:00"}}), id="overview-reversed-window"),
        pytest.param(("get", "/home/activity", {"params": {"from": WIDE_RANGE["to"], "to": WIDE_RANGE["from"]}}), id="activity-reversed-range"),
        pytest.param(("get", "/home/activity", {"params": {"from": PRIVATE, "to": WIDE_RANGE["to"]}}), id="activity-bad-time"),
    ],
)
def test_invalid_requests_return_a_fixed_detail_without_echoing_or_writing(
    client, database_path, request_args
):
    method, path, kwargs = request_args

    response = getattr(client, method)(path, **kwargs)

    assert response.status_code == 422
    assert response.json() == INVALID
    assert PRIVATE not in response.text
    assert home_tables(database_path) == set()


def test_invalid_event_adjustments_return_the_fixed_detail_and_keep_the_event(client):
    event_id = post_event(client, "interview", "2030-06-10T09:00:00+00:00").json()["event_id"]

    for body in (
        {"title": None},
        {"starts_at": None},
        {"starts_at": "2030-06-10T09:00:00"},
        {"ends_at": "2030-06-10T08:00:00+00:00"},
        {"title": PRIVATE, "unknown_field": PRIVATE},
    ):
        response = client.patch(f"/home/events/{event_id}", json={**body, "expected_revision": 0})

        assert response.status_code == 422, body
        assert response.json() == INVALID
        assert PRIVATE not in response.text

    events = get_overview(client)["today"]["events"]
    assert [item["event"]["title"] for item in events] == ["Interview with the data team"]
    assert activity_kinds(client) == Counter({"event_recorded": 1})


# ------------------------------------------------------------------ HB-USAGE


def test_ai_usage_distinguishes_budget_states_and_marks_usage_not_recorded(
    database_path, key_store
):
    not_set = AIProviderSettings(
        provider_key=uuid4(), provider=AIProvider.OPENAI, display_name="no_budget_provider"
    )
    zero = AIProviderSettings(
        provider_key=uuid4(),
        provider=AIProvider.DEEPSEEK,
        display_name="zero_budget_provider",
        monthly_budget_usd=0.0,
    )
    funded = AIProviderSettings(
        provider_key=uuid4(),
        provider=AIProvider.OPENAI,
        display_name="funded_provider",
        monthly_budget_usd=7.5,
    )
    SettingsStore(database_path).save(
        AppSettings(
            user=UserSettings(display_name="test_name"),
            ai=AISettings(providers=(not_set, zero, funded), tasks=()),
        )
    )

    def stored_settings():
        with closing(sqlite3.connect(database_path)) as connection:
            return connection.execute("SELECT * FROM app_settings").fetchall()

    before = stored_settings()
    with TestClient(create_app(database_path=database_path, api_key_store=key_store)) as client:
        response = client.get("/home/overview", params=FIXED_WINDOW)

    assert response.status_code == 200
    usage = response.json()["ai_usage"]
    assert usage["status"] == "not_recorded"
    assert usage["tokens"] is None
    assert usage["estimated_cost_usd"] is None
    providers = {item["provider_key"]: item for item in usage["providers"]}
    assert set(providers) == {str(not_set.provider_key), str(zero.provider_key), str(funded.provider_key)}
    assert providers[str(not_set.provider_key)]["monthly_budget_usd"] is None
    assert providers[str(not_set.provider_key)]["budget_status"] == "not_set"
    assert providers[str(zero.provider_key)]["monthly_budget_usd"] == 0
    assert providers[str(zero.provider_key)]["budget_status"] == "zero"
    assert providers[str(funded.provider_key)]["monthly_budget_usd"] == 7.5
    assert providers[str(funded.provider_key)]["budget_status"] == "set"
    assert providers[str(funded.provider_key)]["display_name"] == "funded_provider"
    assert "api_key" not in response.text
    # Reading usage never rewrites settings, opens credentials or creates Home tables.
    assert stored_settings() == before
    assert key_store.mock_calls == []
    assert home_tables(database_path) == set()


# --------------------------------------------------------------- HB-ACTIVITY


def test_activity_returns_only_the_requested_range_and_the_earliest_recording_start(client):
    task_id = post_task(client).json()["task_id"]
    time.sleep(0.02)
    assert client.post(f"/home/tasks/{task_id}/complete").status_code == 200
    time.sleep(0.02)
    event_id = post_event(client, "deadline", "2030-06-12T12:00:00+00:00").json()["event_id"]
    time.sleep(0.02)
    assert client.patch(f"/home/events/{event_id}", json={"title": "Portal closes", "expected_revision": 0}).status_code == 200

    wide = get_activity(client)
    ordered = sorted(
        wide["events"], key=lambda event: datetime.fromisoformat(event["occurred_at"])
    )
    assert [event["kind"] for event in ordered] == [
        "task_completed",
        "event_recorded",
        "event_adjusted",
    ]
    first, second, third = (datetime.fromisoformat(event["occurred_at"]) for event in ordered)
    assert first < second < third
    assert datetime.fromisoformat(wide["recording_started_at"]) == first

    middle = get_activity(
        client,
        {
            "from": (first + (second - first) / 2).isoformat(),
            "to": (second + (third - second) / 2).isoformat(),
        },
    )
    assert [event["kind"] for event in middle["events"]] == ["event_recorded"]
    # The start is the first operation ever recorded, not the first in the range.
    assert datetime.fromisoformat(middle["recording_started_at"]) == first

    before_all = get_activity(
        client,
        {
            "from": (first - timedelta(days=2)).isoformat(),
            "to": (first - timedelta(days=1)).isoformat(),
        },
    )
    after_all = get_activity(
        client,
        {
            "from": (third + timedelta(days=1)).isoformat(),
            "to": (third + timedelta(days=2)).isoformat(),
        },
    )
    assert before_all["events"] == []
    assert after_all["events"] == []
    assert datetime.fromisoformat(before_all["recording_started_at"]) == first
    assert datetime.fromisoformat(after_all["recording_started_at"]) == first


def test_activity_projects_original_application_status_and_exact_transitions(client):
    key = save_card(client)["card_key"]
    application_id = str(uuid4())
    recorded = post_application(
        client,
        key,
        application_id=application_id,
        applied_on="2030-06-09",
        status="interviewing",
    )
    assert recorded.status_code == 201
    application_path = f"/home/applications/{recorded.json()['application_id']}"
    assert client.patch(application_path, json={"status": "offer"}).status_code == 200
    rejected = client.patch(application_path, json={"status": "rejected"})
    assert rejected.status_code == 200, rejected.text
    assert client.delete(f"/posting/card/{key}").status_code == 204

    legacy = get_activity(client)
    assert set(legacy) == {"events", "recording_started_at"}
    application_events = [
        event for event in legacy["events"] if event["kind"].startswith("application_")
    ]
    assert [event["kind"] for event in application_events] == [
        "application_recorded",
        "application_status_changed",
        "application_status_changed",
    ]
    expected = [
        {"event_id": event["event_id"], "status": status}
        for event, status in zip(
            application_events, ("interviewing", "offer", "rejected"), strict=True
        )
    ]
    links = {**WIDE_RANGE, "include_linked_jobs": True}
    linked = get_activity(client, links)
    assert linked == {
        **legacy,
        "linked_jobs": [{"card_key": key, "card_title": None, "card_missing": True}],
    }
    assert (
        get_activity(client, {**links, "include_application_statuses": False}) == linked
    )
    assert get_activity(client, {**links, "include_application_statuses": True}) == {
        **linked,
        "application_statuses": expected,
    }
    assert (
        get_activity(client, {**links, "include_application_origins": True}) == linked
    )
    assert get_activity(
        client,
        {
            **links,
            "include_application_statuses": True,
            "include_application_origins": False,
        },
    ) == {**linked, "application_statuses": expected}
    expected_transitions = [
        {**status, "transition_origin": transition_origin(event, application_id)}
        for event, status in zip(application_events[1:], expected[1:], strict=True)
    ]
    assert get_activity(
        client,
        {
            **links,
            "include_application_statuses": True,
            "include_application_origins": True,
        },
    ) == {
        **linked,
        "application_statuses": [
            {
                **expected[0],
                "application_id": application_id,
                "applied_on": "2030-06-09",
            },
            *expected_transitions,
        ],
    }
    assert get_overview(client)["applications"] == [
        {"record": rejected.json(), "card_missing": True, "card_title": None}
    ]
    window = {
        "from": application_events[1]["occurred_at"],
        "to": application_events[2]["occurred_at"],
        "include_application_statuses": True,
        "include_application_origins": True,
    }
    assert get_activity(client, window) == {
        "events": [application_events[1]],
        "recording_started_at": legacy["recording_started_at"],
        "application_statuses": [expected_transitions[0]],
    }


def test_activity_projects_document_versions_from_the_original_application_receipt(
    client, database_path, monkeypatch
):
    key = save_card(client, "Werkstudentin für Mobilitätsplanung")["card_key"]
    submitted = {
        "cv_version": "Lebenslauf – April",
        "cover_letter_version": "Anschreiben – Mobilitätsplanung",
    }
    recorded = post_application(
        client, key, cv_text="Private synthetic material body", **submitted
    )
    assert recorded.status_code == 201
    application_id = recorded.json()["application_id"]
    updated = client.patch(
        f"/home/applications/{application_id}", json={"status": "interviewing"}
    )
    assert updated.status_code == 200
    with closing(sqlite3.connect(database_path)) as connection, connection:
        changed = connection.execute(
            "UPDATE home_applications SET payload_json = "
            "json_set(payload_json, '$.cv_version', ?, '$.cover_letter_version', ?, '$.applied_on', ?) "
            "WHERE application_id = ?",
            (
                "Current CV sentinels",
                "Current cover letter sentinels",
                "2030-11-25",
                application_id,
            ),
        )
        assert changed.rowcount == 1
    assert client.delete(f"/posting/card/{key}").status_code == 204

    legacy = get_activity(client)
    assert set(legacy) == {"events", "recording_started_at"}
    recorded_event, transition = [
        event for event in legacy["events"] if event["kind"].startswith("application_")
    ]
    assert recorded_event["kind"] == "application_recorded"
    assert transition["kind"] == "application_status_changed"
    connect = sqlite3.connect

    def deny_private_content(*args, **kwargs):
        connection = connect(*args, **kwargs)

        def authorize(operation, table, column, *_):
            if operation == sqlite3.SQLITE_READ and (
                table == "home_application_materials"
                or (table == "home_applications" and column == "payload_json")
            ):
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK

        connection.set_authorizer(authorize)
        return connection

    with monkeypatch.context() as activity_only:
        activity_only.setattr(sqlite3, "connect", deny_private_content)
        result = get_activity(
            client,
            {
                **WIDE_RANGE,
                "include_linked_jobs": True,
                "include_application_statuses": True,
                "include_application_origins": True,
            },
        )
    assert result == {
        **legacy,
        "linked_jobs": [{"card_key": key, "card_title": None, "card_missing": True}],
        "application_statuses": [
            {
                "event_id": recorded_event["event_id"],
                "status": "applied",
                "application_id": application_id,
                "applied_on": "2030-06-09",
                **submitted,
            },
            {
                "event_id": transition["event_id"],
                "status": "interviewing",
                "transition_origin": transition_origin(transition, application_id),
            },
        ],
    }


@pytest.mark.parametrize(
    "field",
    ["application_id", "card_key", "applied_on", None],
    ids=["application-id", "card-key", "date", "missing"],
)
def test_activity_omits_original_application_when_its_immutable_identity_is_unverified(
    client,
    database_path,
    field,
):
    key = save_card(client)["card_key"]
    recorded = post_application(client, key)
    assert recorded.status_code == 201
    application_id = recorded.json()["application_id"]
    if field is None:
        transition = client.patch(
            f"/home/applications/{application_id}", json={"status": "offer"}
        )
        assert transition.status_code == 200, transition.text
    legacy = get_activity(client)
    with closing(sqlite3.connect(database_path)) as connection, connection:
        if field is None:
            connection.execute(
                "DELETE FROM home_applications WHERE application_id = ?",
                (application_id,),
            )
        else:
            connection.execute(
                "UPDATE home_applications SET request_json = json_set(request_json, ?, ?) WHERE application_id = ?",
                (f"$.{field}", str(uuid4()), application_id),
            )
    assert get_activity(
        client,
        {
            **WIDE_RANGE,
            "include_application_statuses": True,
            "include_application_origins": True,
        },
    ) == {
        **legacy,
        "application_statuses": [],
    }


def test_activity_identifies_two_same_title_applications_after_archive_restore(
    client,
    database_path,
    key_store,
    tmp_path,
):
    identical_title = "Werkstudentin für nachhaltige Mobilitätsplanung"
    retained_key = save_card(client, identical_title)["card_key"]
    deleted_key = save_card(client, identical_title)["card_key"]
    retained_id, deleted_id = str(uuid4()), str(uuid4())
    retained = post_application(
        client, retained_key, application_id=retained_id, applied_on="2030-06-02"
    )
    deleted = post_application(
        client, deleted_key, application_id=deleted_id, applied_on="2030-06-06"
    )
    assert (retained.status_code, deleted.status_code) == (201, 201)
    assert client.delete(f"/posting/card/{deleted_key}").status_code == 204
    retained_after = client.patch(
        f"/home/applications/{retained_id}", json={"status": "interviewing"}
    )
    deleted_after = client.patch(
        f"/home/applications/{deleted_id}", json={"status": "offer"}
    )
    assert (retained_after.status_code, deleted_after.status_code) == (200, 200)
    archived = tmp_path / "two-recorded.tracer-workspace"
    restored = tmp_path / "restored"
    export_workspace(database_path, archived)
    restore_workspace(archived, restored)
    restored_database = restored / DATABASE_FILENAME
    with TestClient(
        create_app(database_path=restored_database, api_key_store=key_store)
    ) as reopened:
        before = restored_database.read_bytes()
        result = get_activity(
            reopened,
            {
                **WIDE_RANGE,
                "include_application_statuses": True,
                "include_application_origins": True,
            },
        )
        events = {
            event["card_key"]: event["event_id"]
            for event in result["events"]
            if event["kind"] == "application_recorded"
        }
        transitions = [
            event
            for event in result["events"]
            if event["kind"] == "application_status_changed"
        ]
        assert [event["card_key"] for event in transitions] == [
            retained_key,
            deleted_key,
        ]
        transition_statuses = [
            {
                "event_id": event["event_id"],
                "status": status,
                "transition_origin": transition_origin(event, application_id),
            }
            for event, status, application_id in zip(
                transitions,
                ("interviewing", "offer"),
                (retained_id, deleted_id),
                strict=True,
            )
        ]
        assert result["application_statuses"] == [
            {
                "event_id": events[retained_key],
                "status": "applied",
                "application_id": retained_id,
                "applied_on": "2030-06-02",
            },
            {
                "event_id": events[deleted_key],
                "status": "applied",
                "application_id": deleted_id,
                "applied_on": "2030-06-06",
            },
            *transition_statuses,
        ]
        assert get_activity(
            reopened,
            {
                **WIDE_RANGE,
                "from": transitions[0]["occurred_at"],
                "include_application_statuses": True,
                "include_application_origins": True,
            },
        ) == {
            "events": transitions,
            "recording_started_at": result["recording_started_at"],
            "application_statuses": transition_statuses,
        }
        rows = {
            item["record"]["application_id"]: item
            for item in get_overview(reopened)["applications"]
        }
        assert rows[retained_id] == {
            "record": retained_after.json(),
            "card_title": identical_title,
            "card_missing": False,
        }
        assert rows[deleted_id] == {
            "record": deleted_after.json(),
            "card_title": None,
            "card_missing": True,
        }
        assert restored_database.read_bytes() == before


def test_activity_does_not_infer_status_when_historical_source_is_unverified(
    client, database_path
):
    key = save_card(client)["card_key"]
    recorded = post_application(client, key)
    assert recorded.status_code == 201
    application_id = recorded.json()["application_id"]
    path = f"/home/applications/{application_id}"
    for status in ("interviewing", "offer", "rejected", "applied", "withdrawn"):
        assert client.patch(path, json={"status": status}).status_code == 200
    legacy = get_activity(client)
    transitions = [
        event
        for event in legacy["events"]
        if event["kind"] == "application_status_changed"
    ]
    first, second, wrong_transition, wrong_card, last = transitions
    first_source = first["subject_key"].split(":")[1]
    second_source = second["subject_key"].split(":")[1]
    wrong_transition_source = wrong_transition["subject_key"].split(":")[1]
    wrong_card["card_key"] = str(uuid4())
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute(
            "UPDATE home_applications SET request_json = json_remove(request_json, '$.status') "
            "WHERE application_id = ?",
            (application_id,),
        )
        connection.execute(
            "DELETE FROM home_application_events WHERE event_id = ?", (first_source,)
        )
        connection.execute(
            "UPDATE home_application_events SET payload_json = "
            "json_set(payload_json, '$.application_id', ?) WHERE event_id = ?",
            (str(uuid4()), second_source),
        )
        connection.execute(
            "UPDATE home_application_events SET payload_json = "
            "json_set(payload_json, '$.event_id', ?) WHERE event_id = ?",
            (str(uuid4()), wrong_transition_source),
        )
        connection.execute(
            "UPDATE home_activity_events SET payload_json = ? WHERE event_id = ?",
            (json.dumps(wrong_card), wrong_card["event_id"]),
        )
        # Unrelated application records are not part of this projection.
        connection.execute(
            "INSERT INTO home_applications VALUES (?, ?, ?, ?)",
            (str(uuid4()), str(uuid4()), "damaged", "damaged"),
        )

    expected = {
        **legacy,
        "application_statuses": [{"event_id": last["event_id"], "status": "withdrawn"}],
    }
    params = {**WIDE_RANGE, "include_application_statuses": True}
    assert get_activity(client, params) == expected
    assert get_activity(client, {**params, "include_application_origins": True}) == {
        **expected,
        "application_statuses": [
            {
                **expected["application_statuses"][0],
                "transition_origin": transition_origin(last, application_id),
            },
        ],
    }


def test_activity_omits_status_for_ambiguous_ids_and_unverified_activity_times(
    client, database_path
):
    key = save_card(client)["card_key"]
    saved = post_application(client, key)
    assert saved.status_code == 201
    path = f"/home/applications/{saved.json()['application_id']}"
    for status in ("interviewing", "offer", "withdrawn"):
        assert client.patch(path, json={"status": status}).status_code == 200
    original = get_activity(client)
    recorded, mismatched, duplicated, supported = [
        event
        for event in original["events"]
        if event["kind"].startswith("application_")
    ]
    other_instant = datetime.fromisoformat(mismatched["occurred_at"]) + timedelta(
        seconds=1
    )
    same_instant = datetime.fromisoformat(supported["occurred_at"]).astimezone(
        timezone(timedelta(hours=2))
    )
    duplicate = {
        **next(event for event in original["events"] if event["kind"] == "card_saved"),
        "event_id": duplicated["event_id"],
        "subject_key": f"card_saved:{uuid4()}",
    }
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.executemany(
            "UPDATE home_activity_events SET occurred_at = ? WHERE event_id = ?",
            [
                ("invalid-time", recorded["event_id"]),
                (other_instant.isoformat(), mismatched["event_id"]),
                (same_instant.isoformat(), supported["event_id"]),
            ],
        )
        connection.execute(
            "INSERT INTO home_activity_events VALUES (?, ?, ?, ?)",
            (
                str(uuid4()),
                duplicate["subject_key"],
                duplicate["occurred_at"],
                json.dumps(duplicate),
            ),
        )

    legacy = get_activity(client)
    assert legacy["recording_started_at"] == original["recording_started_at"]
    assert len(legacy["events"]) == len(original["events"]) + 1
    assert all(event in legacy["events"] for event in original["events"])
    assert duplicate in legacy["events"]
    status = {"event_id": supported["event_id"], "status": "withdrawn"}
    params = {**WIDE_RANGE, "include_application_statuses": True}
    assert get_activity(client, params) == {
        **legacy,
        "application_statuses": [status],
    }
    assert get_activity(client, {**params, "include_application_origins": True}) == {
        **legacy,
        "application_statuses": [
            {
                **status,
                "transition_origin": transition_origin(
                    supported, saved.json()["application_id"]
                ),
            },
        ],
    }


def test_activity_projects_current_titles_only_for_linked_jobs_in_the_window(
    client, database_path
):
    outside_key = save_card(client, "Outside the selected range")["card_key"]
    live_key = save_card(client, "Original recorded title")["card_key"]
    unknown_key = save_card(client, "Title to be cleared")["card_key"]
    deleted_key = save_card(client, "Title of deleted job")["card_key"]
    assert post_application(client, live_key).status_code == 201
    assert (
        patch_current_card(
            client,
            f"/posting/card/{live_key}",
            json=make_card_update_request(
                position_title="Aktuelle Stelle", posting_alias="  Meine Auswahl  "
            ),
        ).status_code
        == 200
    )
    assert patch_current_card(
        client,
        f"/posting/card/{unknown_key}",
        json=make_card_update_request(position_title=None, posting_alias=None),
    ).status_code == 200
    assert client.delete(f"/posting/card/{deleted_key}").status_code == 204
    task_id = post_task(client).json()["task_id"]
    assert client.post(f"/home/tasks/{task_id}/complete").status_code == 200

    with closing(sqlite3.connect(database_path)) as connection, connection:
        # The Activity projection must not deserialize a Card outside the window.
        connection.execute(
            "UPDATE posting_cards SET payload_json = ? WHERE card_key = ?",
            ('{"synthetic-invalid":', outside_key),
        )

    wide = get_activity(client)
    start = next(
        event["occurred_at"]
        for event in wide["events"]
        if event["kind"] == "card_saved" and event["card_key"] == live_key
    )
    window = {**WIDE_RANGE, "from": start}
    legacy = get_activity(client, window)
    assert set(legacy) == {"events", "recording_started_at"}
    assert get_activity(client, {**window, "include_linked_jobs": False}) == legacy
    assert legacy["recording_started_at"] < start
    events = legacy["events"]
    assert sum(event["card_key"] == live_key for event in events) == 3
    assert any(event["card_key"] == deleted_key for event in events)
    assert any(event["card_key"] is None for event in events)

    enriched = get_activity(client, {**window, "include_linked_jobs": True})
    assert enriched == {
        **legacy,
        "linked_jobs": [
            {"card_key": live_key, "card_title": "  Meine Auswahl  ", "card_missing": False},
            {"card_key": unknown_key, "card_title": None, "card_missing": False},
            {"card_key": deleted_key, "card_title": None, "card_missing": True},
        ],
    }

    assert patch_current_card(
        client,
        f"/posting/card/{live_key}",
        json=make_card_update_request(position_title="Korrigierte Stelle", posting_alias=None),
    ).status_code == 200
    refreshed = get_activity(client, {**window, "include_linked_jobs": True})
    assert refreshed["linked_jobs"][0] == {
        "card_key": live_key,
        "card_title": "Korrigierte Stelle",
        "card_missing": False,
    }


@pytest.mark.parametrize(
    "alias",
    [
        pytest.param(" \t\u00a0", id="whitespace"),
        pytest.param("\u200b", id="zero-width"),
        pytest.param("\ufe0f", id="variation-selector"),
    ],
)
def test_home_title_projections_skip_invisible_card_aliases(client, alias):
    key = save_card(client, "Original job title")["card_key"]
    application = post_application(client, key)
    assert application.status_code == 201
    title = "Korrigierte Werkstudentenstelle"
    corrected = patch_current_card(
        client,
        f"/posting/card/{key}",
        json=make_card_update_request(position_title=title, posting_alias=alias),
    )
    assert corrected.status_code == 200
    assert corrected.json()["posting_alias"] == alias

    activity = get_activity(client, {**WIDE_RANGE, "include_linked_jobs": True})
    assert activity["linked_jobs"] == [
        {"card_key": key, "card_title": title, "card_missing": False}
    ]
    assert get_overview(client)["applications"] == [
        {"record": application.json(), "card_title": title, "card_missing": False}
    ]


def test_existing_cards_are_not_backfilled_into_activity(database_path, key_store):
    legacy = PostingCard(import_key=uuid4(), posting=make_posting_details())
    PostingCardStore(database_path).add(legacy)

    with TestClient(create_app(database_path=database_path, api_key_store=key_store)) as client:
        overview = get_overview(client)
        activity = get_activity(client)
        linked_activity = get_activity(client, {**WIDE_RANGE, "include_linked_jobs": True})

    # The Card is visible as a recent job but no history is invented for it.
    assert [job["card"]["card_key"] for job in overview["recent_jobs"]] == [str(legacy.card_key)]
    assert overview["recent_activity"] == []
    assert activity == {"events": [], "recording_started_at": None}
    assert linked_activity == {**activity, "linked_jobs": []}
    assert home_tables(database_path) == set()
