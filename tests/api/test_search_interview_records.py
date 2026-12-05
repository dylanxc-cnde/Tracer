import sqlite3
from contextlib import closing
from hashlib import sha256
from shutil import copy2
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tests.api.factories import make_posting_details
from tracer.api.app import create_app
from tracer.workspace_archive import (
    DATABASE_FILENAME,
    export_workspace,
    restore_workspace,
)


def save_application(client):
    imported = client.post(
        "/posting/import", json={"kind": "text", "text": "Synthetic role"}
    )
    assert imported.status_code == 201
    card = client.post(
        "/posting/card",
        json={
            "import_key": imported.json()["import_key"],
            "posting": make_posting_details().model_dump(mode="json"),
        },
    )
    assert card.status_code == 201
    application = client.post(
        "/home/applications",
        json={
            "application_id": str(uuid4()),
            "card_key": card.json()["card_key"],
            "applied_on": "2030-06-01",
        },
    )
    assert application.status_code == 201
    return application.json()


def save_event(client, *, kind="interview", application=None, card=None):
    event_id = str(uuid4())
    event = {
        "event_id": event_id,
        "kind": kind,
        "title": "Gleiches Gespräch",
        "starts_at": "2030-06-10T10:00:00+02:00",
    }
    if application is not None:
        event["application_id"] = application["application_id"]
        event["card_key"] = application["card_key"]
    elif card is not None:
        event["card_key"] = card
    response = client.post("/home/events", json=event)
    assert response.status_code == 201, response.text
    return event_id


def note_url(application, event_id, kind="reflection"):
    application_id = application["application_id"]
    return f"/home/applications/{application_id}/interviews/{event_id}/{kind}"


def search_event(client, event_id):
    response = client.get(f"/search/records/event/{event_id}")
    assert response.status_code == 200, response.text
    return response.json()


def save_note(client, url, text, revision=0):
    response = client.put(url, json={"text": text, "expected_revision": revision})
    assert (response.status_code, response.json()) == (
        200,
        {"text": text, "revision": revision + 1},
    )


def assert_note_missing(response):
    assert (response.status_code, response.json()) == (
        404,
        {"detail": "home.not_found"},
    )
    assert response.headers["Cache-Control"] == "no-store"


def test_search_results_bind_the_original_physical_interview_workspace(tmp_path):
    original = tmp_path / "original.sqlite3"
    copied = tmp_path / "copied.sqlite3"
    expected = "Tracer-Expected-Card-Edit-Workspace-File"
    receipt = "Tracer-Card-Edit-Workspace-File"
    query = {"q": "Gleiches Gespräch"}
    with TestClient(create_app(database_path=original)) as client:
        application = save_application(client)
        event_id = save_event(client, application=application)
        record = f"/search/records/event/{event_id}"
        results = client.get("/search", params=query)
        assert results.status_code == 200
        assert results.headers["Cache-Control"] == "no-store"
        scope = results.headers[receipt]
        assert results.json()["results"][0]["target"] == {"kind": "event", "id": event_id}
        assert client.get(record, headers={expected: scope}).headers[receipt] == scope
        empty = client.get("/search", params={"q": "nothing here"}, headers={expected: scope})
        assert empty.json() == {"results": [], "has_more": False}
        assert empty.headers[receipt] == scope

    copy2(original, copied)
    before = (original.read_bytes(), copied.read_bytes())
    with TestClient(create_app(database_path=copied)) as client:
        for path, params in (("/search", query), (record, {})):
            rejected = client.get(path, params=params, headers={expected: scope})
            assert rejected.status_code == 409
            assert rejected.json() == {"detail": "posting.card_edit_workspace_changed"}
            assert receipt not in rejected.headers
        replacement = client.get("/search", params=query)
        assert replacement.json() == results.json()
        assert replacement.headers[receipt] != scope
    assert (original.read_bytes(), copied.read_bytes()) == before


def test_confirmed_interview_detail_and_note_reject_a_same_key_workspace_copy(tmp_path):
    original = tmp_path / "original.sqlite3"
    copied = tmp_path / "copied.sqlite3"
    proof_header = "Tracer-Card-Edit-Workspace-File"
    request_header = "Tracer-Expected-Card-Edit-Workspace-File"
    original_date = "2030-06-10T08:00:00+00:00"
    copied_date = "2030-06-12T12:00:00+00:00"
    original_note = "Original workspace preparation."
    copied_note = "Copied workspace preparation."

    with TestClient(create_app(database_path=original)) as client:
        application = save_application(client)
        event = save_event(client, application=application)
        detail_path = f"/search/records/event/{event}"
        preparation_path = note_url(application, event, "preparation")
        save_note(client, preparation_path, original_note)
        detail = client.get(detail_path)
        assert detail.status_code == 200
        assert {"label": "Starts at", "value": original_date} in detail.json()["fields"]
        original_file = detail.headers[proof_header]
        assert detail.headers["cache-control"] == "no-store"
        original_digest = sha256(original.read_bytes()).digest()

    copy2(original, copied)
    with TestClient(create_app(database_path=copied)) as client:
        response = client.patch(
            f"/home/events/{event}", json={
                "starts_at": copied_date,
                "cancelled": True,
                "expected_revision": 0,
                "adjustment_id": str(uuid4()),
            },
        )
        assert response.status_code == 200, response.text
        save_note(client, preparation_path, copied_note, revision=1)
        copied_digest = sha256(copied.read_bytes()).digest()

        for path in (detail_path, preparation_path):
            refusal = client.get(path, headers={request_header: original_file})
            assert (refusal.status_code, refusal.json()) == (
                409, {"detail": "posting.card_edit_workspace_changed"},
            )
            assert proof_header not in refusal.headers
            assert refusal.headers["cache-control"] == "no-store"

        current = client.get(detail_path)
        assert current.headers[proof_header] != original_file
        assert {"label": "Starts at", "value": copied_date} in current.json()["fields"]
        assert {"label": "Status", "value": "Cancelled"} in current.json()["fields"]
        note = client.get(preparation_path, headers={request_header: current.headers[proof_header]})
        assert note.json()["text"] == copied_note
        assert note.headers[proof_header] == current.headers[proof_header]
        activity = client.get("/home/activity", params={
            "from": "2000-01-01T00:00:00Z", "to": "2100-01-01T00:00:00Z", "include_interview_origins": "true",
        })
        assert activity.status_code == 200, activity.text
        records = activity.json()
        recording = next(entry for entry in records["events"] if entry["subject_key"] == f"event_recorded:{event}")
        origin = next(entry for entry in records["interview_origins"] if entry["activity_id"] == recording["event_id"])
        assert (origin["recorded_title"], origin["recorded_starts_at"], origin["recorded_cancelled"]) == (
            "Gleiches Gespräch", original_date, False,
        )
        assert (origin["starts_at"], origin["cancelled"]) == (copied_date, True)
        assert sha256(copied.read_bytes()).digest() == copied_digest

    with TestClient(create_app(database_path=original)) as reopened:
        expected = {request_header: original_file}
        restored = reopened.get(detail_path, headers=expected)
        assert restored.headers[proof_header] == original_file
        assert restored.json() == detail.json()
        note = reopened.get(preparation_path, headers=expected)
        assert note.headers[proof_header] == original_file
        assert note.json()["text"] == original_note
        missing = reopened.get(f"/search/records/event/{uuid4()}", headers=expected)
        assert (missing.status_code, missing.json()) == (404, {"detail": "search.not_found"})
        assert missing.headers[proof_header] == original_file
        assert sha256(original.read_bytes()).digest() == original_digest


def test_reading_unrecorded_reflections_does_not_initialize_home_storage(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        application = {"application_id": str(uuid4())}
        event = str(uuid4())
        before = sha256(database.read_bytes()).digest()
        target = client.get(f"/search/records/event/{event}")
        assert (target.status_code, target.json()) == (
            404,
            {"detail": "search.not_found"},
        )
        assert_note_missing(client.get(note_url(application, event)))
        assert_note_missing(client.get(note_url(application, event, "preparation")))
        assert sha256(database.read_bytes()).digest() == before

        application = save_application(client)
        event = save_event(client, application=application)
        before = sha256(database.read_bytes()).digest()
        assert search_event(client, event)["interview"]["has_saved_reflection"] is False
        assert_note_missing(client.get(note_url(application, event)))
        assert_note_missing(client.get(note_url(application, event, "preparation")))
        assert sha256(database.read_bytes()).digest() == before


def test_search_interview_detail_and_scoped_reflection_resolve_the_original_application(
    tmp_path,
):
    database = tmp_path / "tracer.sqlite3"
    original = "  ReflektiertFeldauswahl\n\nMein nächster Schritt.  "
    other = "ProbeKundenpriorität"
    preparation = "VertraulicheVorbereitung"
    with TestClient(create_app(database_path=database)) as client:
        first_app = save_application(client)
        other_app = save_application(client)
        first = save_event(client, application=first_app)
        second = save_event(client, application=other_app)
        same_app_unwritten = save_event(client, application=first_app)
        legacy = save_event(client, card=first_app["card_key"])
        standalone = save_event(client, kind="other")
        task = str(uuid4())
        assert (
            client.post(
                "/home/tasks",
                json={
                    "task_id": task,
                    "title": "Gleiches Gespräch",
                },
            ).status_code
            == 201
        )
        first_note = note_url(first_app, first)
        second_note = note_url(other_app, second)
        save_note(
            client, first_note.removesuffix("reflection") + "preparation", preparation
        )
        save_note(client, first_note, original)
        save_note(client, second_note, other)
        assert (
            client.delete(f"/posting/card/{first_app['card_key']}").status_code == 204
        )

    with TestClient(create_app(database_path=database)) as reopened:
        before = sha256(database.read_bytes()).digest()
        linked = search_event(reopened, first)
        assert linked["card_missing"] is True
        assert linked["interview"] == {
            "application_id": first_app["application_id"],
            "applied_on": first_app["applied_on"],
            "has_saved_reflection": True,
            "has_saved_preparation": True,
        }
        assert search_event(reopened, second)["interview"] == {
            "application_id": other_app["application_id"],
            "applied_on": other_app["applied_on"],
            "has_saved_reflection": True,
        }
        assert search_event(reopened, same_app_unwritten)["interview"] == {
            "application_id": first_app["application_id"],
            "applied_on": first_app["applied_on"],
            "has_saved_reflection": False,
        }
        assert "interview" not in search_event(reopened, legacy)
        assert "interview" not in search_event(reopened, standalone)
        assert "interview" not in reopened.get(f"/search/records/task/{task}").json()
        application_path = f"/search/records/application/{first_app['application_id']}"
        assert "interview" not in reopened.get(application_path).json()

        for note, event, application, text in (
            (first_note, first, first_app, original),
            (second_note, second, other_app, other),
        ):
            exact = reopened.get(note)
            assert exact.headers["Cache-Control"] == "no-store"
            assert (exact.status_code, exact.json()) == (
                200,
                {
                    "application_id": application["application_id"],
                    "event_id": event,
                    "text": text,
                    "revision": 1,
                },
            )
        for application, event in (
            (other_app, first),
            (first_app, second),
            (first_app, legacy),
            (first_app, standalone),
            (first_app, same_app_unwritten),
            (first_app, str(uuid4())),
        ):
            assert_note_missing(reopened.get(note_url(application, event)))

        results = reopened.get("/search", params={"q": "Gleiches Gespräch"}).json()
        assert {
            item["target"]["id"]
            for item in results["results"]
            if item["type"] == "event"
        } == {
            first,
            second,
            same_app_unwritten,
            legacy,
            standalone,
        }
        assert all("interview" not in item for item in results["results"])
        for word in ("ReflektiertFeldauswahl", preparation, other):
            assert word not in str(linked)
            assert word not in str(results)
            assert reopened.get("/search", params={"q": word}).json() == {
                "results": [],
                "has_more": False,
            }
        assert sha256(database.read_bytes()).digest() == before

        save_note(reopened, first_note, "", revision=1)
        assert_note_missing(reopened.get(first_note))
        assert (
            search_event(reopened, first)["interview"]["has_saved_reflection"] is False
        )


@pytest.mark.parametrize(
    ("application_id", "event_id"),
    [
        ("not-a-uuid", "00000000-0000-4000-8000-000000000001"),
        ("00000000-0000-4000-8000-000000000001", "not-a-uuid"),
    ],
)
def test_preparation_path_errors_use_no_store(tmp_path, application_id, event_id):
    with TestClient(create_app(database_path=tmp_path / "tracer.sqlite3")) as client:
        response = client.get(
            f"/home/applications/{application_id}/interviews/{event_id}/preparation"
        )
    assert (response.status_code, response.json()) == (
        422,
        {"detail": "home.invalid_request"},
    )
    assert response.headers.get("cache-control") == "no-store"


def test_exact_saved_preparation_survives_restore_and_shows_only_availability_in_search(
    tmp_path,
):
    database = tmp_path / "tracer.sqlite3"
    first_text = "  ErsteDatenfrage fu\u0308r Berlin.\n\n Nachfrage.  "
    second_text = "ZweitePrioritätenfrage für die Fachabteilung."
    with TestClient(create_app(database_path=database)) as client:
        application = save_application(client)
        another = save_application(client)
        first = save_event(client, application=application)
        second = save_event(client, application=application)
        first_path = note_url(application, first, "preparation")
        second_path = note_url(application, second, "preparation")
        save_note(client, first_path, first_text)
        save_note(client, second_path, "Alte zweite Frage")
        save_note(client, second_path, second_text, revision=1)
        stale = client.put(
            second_path, json={"text": "Veraltete Änderung", "expected_revision": 0}
        )
        assert (stale.status_code, stale.json()) == (
            409,
            {"detail": "home.preparation_conflict"},
        )
        assert (
            client.delete(f"/posting/card/{application['card_key']}").status_code == 204
        )

    archive = tmp_path / "saved-preparation.tracer-workspace"
    restored = tmp_path / "restored"
    export_workspace(database, archive)
    restore_workspace(archive, restored)
    restored_database = restored / DATABASE_FILENAME
    with TestClient(create_app(database_path=restored_database)) as reopened:
        before = sha256(restored_database.read_bytes()).digest()
        for event, url, text, revision in (
            (first, first_path, first_text, 1),
            (second, second_path, second_text, 2),
        ):
            saved = reopened.get(url)
            assert (saved.status_code, saved.json()) == (
                200,
                {
                    "application_id": application["application_id"],
                    "event_id": event,
                    "text": text,
                    "revision": revision,
                },
            )
            assert saved.headers["Cache-Control"] == "no-store"
            detail = search_event(reopened, event)
            assert detail["title"] == "Gleiches Gespräch"
            assert detail["card_missing"] is True
            assert detail["interview"] == {
                "application_id": application["application_id"],
                "applied_on": application["applied_on"],
                "has_saved_reflection": False,
                "has_saved_preparation": True,
            }
            assert text not in str(detail)
        assert_note_missing(reopened.get(note_url(another, first, "preparation")))
        for private_word in ("ErsteDatenfrage", "ZweitePrioritätenfrage"):
            assert reopened.get("/search", params={"q": private_word}).json() == {
                "results": [],
                "has_more": False,
            }
        assert sha256(restored_database.read_bytes()).digest() == before
        save_note(reopened, first_path, "", revision=1)
        assert_note_missing(reopened.get(first_path))
        assert "has_saved_preparation" not in search_event(reopened, first)["interview"]
        assert reopened.get(second_path).json()["text"] == second_text


@pytest.mark.parametrize(
    "saved_text,revision",
    [
        (" \u0085\u2003\t\n ", 1),
        (b"Malformed body", 1),
        ("Prepared", "invalid"),
        ("ü" * 8001, 1),
    ],
    ids=["blank", "blob", "revision", "oversize"],
)
def test_invalid_stored_preparation_never_returns_the_note(
    tmp_path, saved_text, revision
):
    database = tmp_path / "tracer.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        application = save_application(client)
        event = save_event(client, application=application)
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute(
                "UPDATE home_application_interviews SET preparation_text=?, preparation_revision=? WHERE event_id=?",
                (saved_text, revision, event),
            )
        before = sha256(database.read_bytes()).digest()
        assert_note_missing(client.get(note_url(application, event, "preparation")))
        details = search_event(client, event)
        assert "text" not in details["interview"]
        if not isinstance(saved_text, str) or not isinstance(revision, int):
            assert "has_saved_preparation" not in details["interview"]
        assert sha256(database.read_bytes()).digest() == before


@pytest.mark.parametrize(
    "corruption",
    [
        "missing link",
        "wrong link",
        "wrong event",
        "different creation",
        "different application creation",
        "different current application",
        "blank reflection",
    ],
)
def test_unconfirmed_interview_relationship_or_reflection_never_exposes_private_text(
    tmp_path, corruption
):
    database = tmp_path / "tracer.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        original = save_application(client)
        another = save_application(client)
        event = save_event(client, application=original)
        url = note_url(original, event)
        save_note(client, url, "Private original reflection")
        preparation = note_url(original, event, "preparation")
        save_note(client, preparation, "Private original preparation")
        with closing(sqlite3.connect(database)) as connection, connection:
            if corruption == "missing link":
                connection.execute(
                    "DELETE FROM home_application_interviews WHERE event_id=?", (event,)
                )
            elif corruption == "wrong link":
                connection.execute(
                    "UPDATE home_application_interviews SET application_id=? WHERE event_id=?",
                    (another["application_id"], event),
                )
            elif corruption == "wrong event":
                connection.execute(
                    "UPDATE home_events SET payload_json=json_set(payload_json, '$.event_id', ?) "
                    "WHERE event_id=?",
                    (str(uuid4()), event),
                )
            elif corruption == "different creation":
                connection.execute(
                    "UPDATE home_events SET request_json=json_set(request_json, '$.kind', 'other') "
                    "WHERE event_id=?",
                    (event,),
                )
            elif corruption == "different application creation":
                connection.execute(
                    "UPDATE home_applications SET request_json=json_set(request_json, '$.card_key', ?) "
                    "WHERE application_id=?",
                    (another["card_key"], original["application_id"]),
                )
            elif corruption == "different current application":
                connection.execute(
                    "UPDATE home_applications SET payload_json=json_set(payload_json, '$.application_id', ?) "
                    "WHERE application_id=?",
                    (another["application_id"], original["application_id"]),
                )
            else:
                connection.execute(
                    "UPDATE home_interview_reflections SET text=? WHERE event_id=?",
                    (" \n\t", event),
                )
        before = sha256(database.read_bytes()).digest()
        target = client.get(f"/search/records/event/{event}")
        if corruption == "wrong event":
            assert (target.status_code, target.json()) == (
                404,
                {"detail": "search.not_found"},
            )
        else:
            assert target.status_code == 200, target.text
            if corruption == "blank reflection":
                assert target.json()["interview"] == {
                    "application_id": original["application_id"],
                    "applied_on": original["applied_on"],
                    "has_saved_reflection": False,
                    "has_saved_preparation": True,
                }
            else:
                assert "interview" not in target.json()
        if corruption == "different current application":
            application_id = original["application_id"]
            application = client.get(f"/search/records/application/{application_id}")
            assert (application.status_code, application.json()) == (
                404,
                {"detail": "search.not_found"},
            )
        assert_note_missing(client.get(url))
        assert_note_missing(client.get(note_url(another, event)))
        assert_note_missing(client.get(note_url(another, event, "preparation")))
        if corruption != "blank reflection":
            assert_note_missing(client.get(preparation))
        assert sha256(database.read_bytes()).digest() == before
