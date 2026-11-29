import sqlite3
from contextlib import closing
from hashlib import sha256
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tests.api.factories import make_posting_details
from tracer.api.app import create_app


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


def note_url(application, event_id):
    application_id = application["application_id"]
    return f"/home/applications/{application_id}/interviews/{event_id}/reflection"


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


def assert_reflection_missing(response):
    assert (response.status_code, response.json()) == (
        404,
        {"detail": "home.not_found"},
    )
    assert response.headers["Cache-Control"] == "no-store"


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
        assert_reflection_missing(client.get(note_url(application, event)))
        assert sha256(database.read_bytes()).digest() == before

        application = save_application(client)
        event = save_event(client, application=application)
        before = sha256(database.read_bytes()).digest()
        assert search_event(client, event)["interview"]["has_saved_reflection"] is False
        assert_reflection_missing(client.get(note_url(application, event)))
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
            "has_saved_reflection": True,
        }
        assert search_event(reopened, second)["interview"] == {
            "application_id": other_app["application_id"],
            "has_saved_reflection": True,
        }
        assert search_event(reopened, same_app_unwritten)["interview"] == {
            "application_id": first_app["application_id"],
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
            assert_reflection_missing(reopened.get(note_url(application, event)))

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
        assert_reflection_missing(reopened.get(first_note))
        assert (
            search_event(reopened, first)["interview"]["has_saved_reflection"] is False
        )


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
                    "has_saved_reflection": False,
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
        assert_reflection_missing(client.get(url))
        assert_reflection_missing(client.get(note_url(another, event)))
        assert sha256(database.read_bytes()).digest() == before
