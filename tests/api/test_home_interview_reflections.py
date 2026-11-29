import sqlite3
from contextlib import closing
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tracer.api.app import create_app
from tracer.settings.api_key_store import ApiKeyStore

from tests.api.factories import make_posting_details


def workspace(database):
    return TestClient(
        create_app(database_path=database, api_key_store=Mock(spec=ApiKeyStore))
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
            "applied_on": "2030-06-01",
            "cv_version": "CV-Datenanalyse-v2",
        },
    )
    assert application.status_code == 201, application.text
    return application.json()


def interview(client, application, *, day=10, linked=True, cancelled=False):
    response = client.post(
        "/home/events",
        json={
            "event_id": str(uuid4()),
            "kind": "interview",
            "title": f"Gespräch am {day}. Juni",
            "starts_at": f"2030-06-{day:02d}T10:00:00+02:00",
            "card_key": application["card_key"],
            "cancelled": cancelled,
            **({"application_id": application["application_id"]} if linked else {}),
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def write_note(client, path, text, revision):
    return client.put(path, json={"text": text, "expected_revision": revision})


def test_reflections_keep_exact_sessions_and_preparation_after_restart(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    preparation = "  Fragen zur Produktstrategie\n\nZusatzfrage zur Datenqualität.  "
    first_note = (
        "  Wir sprachen ausführlich über Datenqualität.\n\nBeispiel auswählen.  "
    )
    second_note = "Das zweite Gespräch wurde abgesagt. Keine Rückmeldung erhalten."
    with workspace(database) as client:
        application = save_application(client)
        first = interview(client, application)
        second = interview(client, application, day=18, cancelled=True)
        application_id = application["application_id"]
        path = f"/home/applications/{application_id}/interviews"
        first_path = f"{path}/{first['event_id']}"
        second_path = f"{path}/{second['event_id']}"
        prep = write_note(client, f"{first_path}/preparation", preparation, 0)
        assert (prep.status_code, prep.json()) == (
            200,
            {"text": preparation, "revision": 1},
        )
        initial = client.get(path).json()
        assert initial["application_id"] == application_id
        assert [item["event"] for item in initial["interviews"]] == [first, second]
        assert all("reflection" not in item for item in initial["interviews"])
        activity_window = {"from": "2000-01-01T00:00:00Z", "to": "2100-01-01T00:00:00Z"}
        activity_before = client.get("/home/activity", params=activity_window).json()
        overview_window = {
            "today": "2030-06-10",
            "day_start": "2030-06-10T00:00:00Z",
            "day_end": "2030-06-11T00:00:00Z",
            "upcoming_end": "2030-06-24T00:00:00Z",
            "interviews_end": "2030-06-17T00:00:00Z",
        }
        overview_before = client.get("/home/overview", params=overview_window).json()
        for revision in (0, 0, 1):
            receipt = write_note(
                client, f"{first_path}/reflection", first_note, revision
            )
            assert (receipt.status_code, receipt.json()) == (
                200,
                {"text": first_note, "revision": 1},
            )
        cancelled_receipt = write_note(
            client, f"{second_path}/reflection", second_note, 0
        )
        assert (cancelled_receipt.status_code, cancelled_receipt.json()) == (
            200,
            {"text": second_note, "revision": 1},
        )
        stale = write_note(
            client, f"{first_path}/reflection", "Uneingelesene Änderung", 0
        )
        assert (stale.status_code, stale.json()) == (
            409,
            {"detail": "home.reflection_conflict"},
        )
        assert (
            client.get("/home/activity", params=activity_window).json()
            == activity_before
        )
        assert (
            client.get("/home/overview", params=overview_window).json()
            == overview_before
        )
        assert (
            client.delete(f"/posting/card/{application['card_key']}").status_code == 204
        )

    with workspace(database) as reopened:
        readback = reopened.get(path)
        expected = initial
        expected["interviews"][0]["reflection"] = {"text": first_note, "revision": 1}
        expected["interviews"][1]["reflection"] = {"text": second_note, "revision": 1}
        assert (readback.status_code, readback.json()) == (200, expected)
        for revision in (1, 1, 2):
            cleared = write_note(
                reopened, f"{first_path}/reflection", "  \n\t  ", revision
            )
            assert (cleared.status_code, cleared.json()) == (
                200,
                {"text": "", "revision": 2},
            )
        expected["interviews"][0]["reflection"] = {"text": "", "revision": 2}
        assert reopened.get(path).json() == expected
        assert reopened.get("/home/overview", params=overview_window).json()[
            "applications"
        ] == [
            {
                "record": application,
                "card_missing": True,
                "card_title": None,
            }
        ]


def test_wrong_scope_and_invalid_reflections_do_not_create_reflection_storage(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with workspace(database) as client:
        application = save_application(client)
        another = save_application(client)
        linked = interview(client, application)
        legacy = interview(client, application, linked=False)
        path = f"/home/applications/{application['application_id']}/interviews"
        for application_id, event_id in (
            (another["application_id"], linked["event_id"]),
            (application["application_id"], legacy["event_id"]),
            (application["application_id"], str(uuid4())),
            (str(uuid4()), linked["event_id"]),
        ):
            response = write_note(
                client,
                f"/home/applications/{application_id}/interviews/{event_id}/reflection",
                "Private",
                0,
            )

            assert (response.status_code, response.json()) == (
                404,
                {"detail": "home.not_found"},
            )
        reflection = f"{path}/{linked['event_id']}/reflection"
        for text, revision in (("ü" * 8001, 0), ("Ungültig", True), ("Ungültig", -1)):
            response = write_note(client, reflection, text, revision)
            assert (response.status_code, response.json()) == (
                422,
                {"detail": "home.invalid_request"},
            )
        future_revision = write_note(client, reflection, "Not yet recorded", 1)
        assert (future_revision.status_code, future_revision.json()) == (
            409,
            {"detail": "home.reflection_conflict"},
        )
        assert "reflection" not in client.get(path).json()["interviews"][0]
        with closing(sqlite3.connect(database)) as connection:
            assert (
                connection.execute(
                    "SELECT 1 FROM sqlite_master WHERE name='home_interview_reflections'",
                ).fetchone()
                is None
            )


@pytest.mark.parametrize("kind", ["preparation", "reflection"])
def test_interview_note_writes_reject_a_misassociated_saved_link(tmp_path, kind):
    database = tmp_path / "tracer.sqlite3"
    with workspace(database) as client:
        application = save_application(client)
        another = save_application(client)
        linked = interview(client, application)
        event_id = linked["event_id"]
        original_path = f"/home/applications/{application['application_id']}/interviews"
        prepared = write_note(
            client, f"{original_path}/{event_id}/preparation", "Eigene Vorbereitung", 0
        )
        assert (prepared.status_code, prepared.json()) == (
            200,
            {"text": "Eigene Vorbereitung", "revision": 1},
        )

        another_id = another["application_id"]
        with closing(sqlite3.connect(database)) as connection, connection:
            result = connection.execute(
                "UPDATE home_application_interviews SET application_id=? WHERE event_id=?",
                (another_id, event_id),
            )
            assert result.rowcount == 1
        snapshot = database.read_bytes()
        path = f"/home/applications/{another_id}/interviews"
        unavailable = (503, {"detail": "home.storage_unavailable"})
        listing = client.get(path)
        assert (listing.status_code, listing.json()) == unavailable
        revision = 1 if kind == "preparation" else 0
        response = write_note(
            client, f"{path}/{event_id}/{kind}", "Fremde Änderung", revision
        )
        assert (response.status_code, response.json()) == unavailable
        assert database.read_bytes() == snapshot
