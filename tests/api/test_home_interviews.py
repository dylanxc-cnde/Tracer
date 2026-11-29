import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tracer.api.app import create_app
from tracer.settings.api_key_store import ApiKeyStore

from tests.api.factories import make_posting_details


@pytest.fixture
def database_path(tmp_path):
    return tmp_path / "tracer.sqlite3"


def open_workspace(database_path):
    return TestClient(
        create_app(database_path=database_path, api_key_store=Mock(spec=ApiKeyStore))
    )


def save_application(client):
    imported = client.post(
        "/posting/import", json={"kind": "text", "text": "Synthetic role"}
    )
    assert imported.status_code == 201, imported.text
    card = client.post(
        "/posting/card",
        json={
            "import_key": imported.json()["import_key"],
            "posting": make_posting_details().model_dump(mode="json"),
            "posting_alias": None,
            "user_notes": None,
            "tags": [],
        },
    )
    assert card.status_code == 201, card.text
    application = client.post(
        "/home/applications",
        json={
            "application_id": str(uuid4()),
            "card_key": card.json()["card_key"],
            "applied_on": "2030-06-05",
        },
    )
    assert application.status_code == 201, application.text
    return application.json()


def interview(application, *, day=10, title="Gespräch mit der Fachabteilung"):
    return {
        "event_id": str(uuid4()),
        "kind": "interview",
        "title": title,
        "starts_at": f"2030-06-{day}T10:00:00+02:00",
        "card_key": application["card_key"],
        "application_id": application["application_id"],
    }


def schedule(client, body):
    response = client.post("/home/events", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def expected_creation(request, starts_at):
    return {**request, "starts_at": starts_at, "ends_at": None, "cancelled": False}


def test_interviews_are_linked_to_an_exact_application_and_replay_old_events(
    database_path,
):
    with open_workspace(database_path) as client:
        assert client.get(f"/home/applications/{uuid4()}/interviews").status_code == 404
        application = save_application(client)
        another = save_application(client)
        application_id = application["application_id"]
        path = f"/home/applications/{application_id}/interviews"
        another_path = f"/home/applications/{another['application_id']}/interviews"
        legacy = interview(application, title="Legacy Card-only event")
        del legacy["application_id"]
        saved_legacy = schedule(client, legacy)
        assert "application_id" not in saved_legacy
        assert schedule(client, {**legacy, "application_id": None}) == saved_legacy
        assert client.get(path).json() == {
            "application_id": application_id,
            "interviews": [],
        }
        with closing(sqlite3.connect(database_path)) as connection:
            assert (
                connection.execute(
                    "SELECT 1 FROM sqlite_master WHERE name='home_application_interviews'"
                ).fetchone()
                is None
            )

        first = interview(application, day=10, title="Erstes Gespräch")
        second = interview(application, day=25, title="Zweites Gespräch")
        missing_app = client.post(
            "/home/events", json={**first, "application_id": str(uuid4())}
        )
        assert (missing_app.status_code, missing_app.json()) == (
            404,
            {"detail": "home.not_found"},
        )
        for mismatched in (
            {"application_id": another["application_id"]},
            {"card_key": None},
            {"kind": "deadline"},
        ):
            invalid = client.post("/home/events", json={**first, **mismatched})
            assert (invalid.status_code, invalid.json()) == (
                422,
                {"detail": "home.invalid_request"},
            )

        saved_second = schedule(client, second)
        saved_first = schedule(client, first)
        assert (
            saved_first["application_id"]
            == saved_second["application_id"]
            == application_id
        )
        assert saved_first["event_id"] != saved_second["event_id"]
        assert saved_first["starts_at"] == "2030-06-10T08:00:00Z"
        assert schedule(client, first) == saved_first
        conflict = client.post("/home/events", json={**first, "application_id": None})
        assert (conflict.status_code, conflict.json()) == (
            409,
            {"detail": "home.id_conflict"},
        )
        event_path = f"/home/events/{first['event_id']}"
        for change in (
            {"application_id": another["application_id"]},
            {"card_key": another["card_key"]},
            {"card_key": None},
            {"kind": "other"},
        ):
            assert client.patch(event_path, json={**change, "expected_revision": 0}).status_code == 422
        with open_workspace(database_path) as another_client:
            adjusted = another_client.patch(
                event_path,
                json={
                    "title": "Neu angesetztes Gespräch",
                    "starts_at": "2030-06-18T10:00:00+02:00",
                    "cancelled": True,
                    "expected_revision": 0,
                },
            )
        assert adjusted.status_code == 200, adjusted.text
        current_event = {
            **saved_first,
            "title": "Neu angesetztes Gespräch",
            "starts_at": "2030-06-18T08:00:00Z",
            "cancelled": True,
            "revision": 1,
        }
        assert adjusted.json() == current_event
        expected_history = {
            "application_id": application_id,
            "interviews": [
                {
                    "event": current_event,
                    "creation": expected_creation(first, "2030-06-10T08:00:00Z"),
                    "preparation": None,
                },
                {
                    "event": saved_second,
                    "creation": expected_creation(second, "2030-06-25T08:00:00Z"),
                    "preparation": None,
                },
            ],
        }
        assert client.get(path).json() == expected_history
        assert schedule(client, first) == current_event
        assert client.get(path).json() == expected_history
        assert client.get(another_path).json()["interviews"] == []
        for unrelated_event in (legacy, first):
            scope = path if unrelated_event is legacy else another_path
            response = client.put(
                f"{scope}/{unrelated_event['event_id']}/preparation",
                json={"text": "Private", "expected_revision": 0},
            )
            assert (response.status_code, response.json()) == (
                404,
                {"detail": "home.not_found"},
            )


def test_preparation_is_private_replayed_revisioned_and_restored_after_card_deletion(
    database_path,
):
    first_text = "  Fragen zur Datenanalyse\n\nKonkrete Beispiele vorbereiten.  "
    second_text = "Fallstudie für das Zweitgespräch vorbereiten."
    with open_workspace(database_path) as client:
        application = save_application(client)
        path = f"/home/applications/{application['application_id']}/interviews"
        first_request = interview(application)
        second_request = interview(application, day=25)
        first = schedule(client, first_request)
        second = schedule(client, second_request)
        first_path = f"{path}/{first['event_id']}/preparation"
        second_path = f"{path}/{second['event_id']}/preparation"
        activity_params = {"from": "2000-01-01T00:00:00Z", "to": "2100-01-01T00:00:00Z"}
        before = client.get("/home/activity", params=activity_params).json()

        first_write = {"text": first_text, "expected_revision": 0}
        for body in (first_write, first_write, {**first_write, "expected_revision": 1}):
            response = client.put(first_path, json=body)
            assert (response.status_code, response.json()) == (
                200,
                {"text": first_text, "revision": 1},
            )
        assert client.put(
            second_path, json={"text": second_text, "expected_revision": 0}
        ).json() == {
            "text": second_text,
            "revision": 1,
        }
        stale = client.put(
            first_path, json={"text": "Stale edit", "expected_revision": 0}
        )
        assert (stale.status_code, stale.json()) == (
            409,
            {"detail": "home.preparation_conflict"},
        )
        for invalid in (
            {"expected_revision": True},
            {"expected_revision": -1},
            {"text": "ü" * 8001},
        ):
            assert (
                client.put(first_path, json={**first_write, **invalid}).status_code
                == 422
            )
        assert client.get("/home/activity", params=activity_params).json() == before
        overview = client.get(
            "/home/overview",
            params={
                "today": "2030-06-10",
                "day_start": "2030-06-10T00:00:00Z",
                "day_end": "2030-06-11T00:00:00Z",
                "upcoming_end": "2030-06-24T00:00:00Z",
                "interviews_end": "2030-06-17T00:00:00Z",
            },
        )
        assert overview.status_code == 200, overview.text
        assert overview.json()["today"]["events"] == [
            {"event": first, "card_missing": False}
        ]
        assert overview.json()["applications"] == [
            {
                "record": application,
                "card_missing": False,
                "card_title": "Working Student Data Analytics",
            }
        ]
        assert "preparation" not in overview.text
        assert "creation" not in overview.text

        assert (
            client.delete(f"/posting/card/{application['card_key']}").status_code == 204
        )
        assert schedule(client, first_request) == first
        missing_card = client.post("/home/events", json=interview(application, day=27))
        assert (missing_card.status_code, missing_card.json()) == (
            404,
            {"detail": "home.card_not_found"},
        )

    with open_workspace(database_path) as reopened:
        history = reopened.get(path)
        assert (history.status_code, history.json()) == (
            200,
            {
                "application_id": application["application_id"],
                "interviews": [
                    {
                        "event": first,
                        "creation": expected_creation(
                            first_request, "2030-06-10T08:00:00Z"
                        ),
                        "preparation": {"text": first_text, "revision": 1},
                    },
                    {
                        "event": second,
                        "creation": expected_creation(
                            second_request, "2030-06-25T08:00:00Z"
                        ),
                        "preparation": {"text": second_text, "revision": 1},
                    },
                ],
            },
        )
        clear = {"text": " \n\t ", "expected_revision": 1}
        for body in (clear, clear):
            response = reopened.put(second_path, json=body)
            assert (response.status_code, response.json()) == (
                200,
                {"text": "", "revision": 2},
            )
        assert reopened.get(path).json()["interviews"][1]["preparation"] == {
            "text": "",
            "revision": 2,
        }


@pytest.mark.parametrize("field", ["application_id", "card_key", "event_id"])
def test_interview_read_rejects_creation_receipt_for_different_identity(
    database_path, field
):
    with open_workspace(database_path) as client:
        application = save_application(client)
        event = schedule(client, interview(application))
        with closing(sqlite3.connect(database_path)) as connection, connection:
            connection.execute(
                "UPDATE home_events SET request_json=json_set(request_json, ?, ?) WHERE event_id=?",
                (f"$.{field}", str(uuid4()), event["event_id"]),
            )
        path = f"/home/applications/{application['application_id']}/interviews"
        response = client.get(path)
        assert (response.status_code, response.json()) == (
            503,
            {"detail": "home.storage_unavailable"},
        )


def test_concurrent_preparation_writes_commit_only_one_different_value(database_path):
    with open_workspace(database_path) as client:
        application = save_application(client)
        saved = schedule(client, interview(application))
        path = f"/home/applications/{application['application_id']}/interviews"
        preparation_path = f"{path}/{saved['event_id']}/preparation"

        def write(text):
            return client.put(
                preparation_path, json={"text": text, "expected_revision": 0}
            )

        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = sorted(
                pool.map(write, ("First editor", "Second editor")),
                key=lambda r: r.status_code,
            )
        accepted, rejected = responses
        assert accepted.status_code == 200, accepted.text
        assert accepted.json()["revision"] == 1
        assert (rejected.status_code, rejected.json()) == (
            409,
            {"detail": "home.preparation_conflict"},
        )
        assert (
            client.get(path).json()["interviews"][0]["preparation"] == accepted.json()
        )
