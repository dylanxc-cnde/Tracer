import json
import sqlite3
from contextlib import closing
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tests.api.factories import make_posting_details
from tracer.api.app import create_app
from tracer.workspace_archive import (
    WorkspaceArchiveError,
    export_workspace,
    restore_workspace,
)

APPLICATIONS = "/home/applications"
OVERVIEW = {
    "today": "2030-06-10",
    "day_start": "2030-06-10T00:00:00Z",
    "day_end": "2030-06-11T00:00:00Z",
    "upcoming_end": "2030-06-24T00:00:00Z",
    "interviews_end": "2030-06-17T00:00:00Z",
}
ACTIVITY = {
    "from": "2000-01-01T00:00:00Z",
    "to": "2100-01-01T00:00:00Z",
    "include_application_statuses": True,
}


@pytest.fixture
def workspace(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        yield client, database


def application_request(client):
    imported = client.post(
        "/posting/import",
        json={"kind": "text", "text": "Synthetische Stellenausschreibung"},
    )
    assert imported.status_code == 201, imported.text
    card = client.post(
        "/posting/card",
        json={
            "import_key": imported.json()["import_key"],
            "posting": make_posting_details().model_dump(mode="json"),
        },
    )
    assert card.status_code == 201, card.text
    return {
        "application_id": str(uuid4()),
        "card_key": card.json()["card_key"],
        "applied_on": "2030-06-09",
    }


@pytest.mark.parametrize(
    ("body_field", "version_field"),
    [("cv_text", "cv_version"), ("cover_letter_text", "cover_letter_version")],
)
@pytest.mark.parametrize("invisible", [" \u200b\u2060\ufeff\n", "\u2800", "\u0600"])
def test_new_invisible_material_requires_visible_text(
    workspace, body_field, version_field, invisible
):
    client, database = workspace
    request = {
        **application_request(client),
        body_field: invisible,
        version_field: "Synthetische Version",
    }
    rejected = client.post(APPLICATIONS, json=request)
    assert (rejected.status_code, rejected.json()) == (
        422,
        {"detail": "home.invalid_request"},
    )
    assert client.get("/home/overview", params=OVERVIEW).json()["applications"] == []
    with closing(sqlite3.connect(database)) as connection:
        assert (
            connection.execute(
                "SELECT 1 FROM sqlite_master WHERE name='home_application_materials'"
            ).fetchone()
            is None
        )

    body = f"  {invisible}Mobilität 🚆 \n"
    corrected = client.post(APPLICATIONS, json={**request, body_field: body})
    assert corrected.status_code == 201, corrected.text
    path = f"{APPLICATIONS}/{request['application_id']}/materials"
    assert client.get(path).json()[body_field] == body


def test_legacy_invisible_material_still_reads_replays_and_restores_exactly(
    workspace, tmp_path
):
    client, database = workspace
    request = {
        **application_request(client),
        "cv_version": "Frühere Version",
        "cv_text": "Seed legacy receipt",
    }
    receipt = client.post(APPLICATIONS, json=request)
    assert receipt.status_code == 201, receipt.text
    invisible = "  \u200b\u2060\ufeff\n"
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute(
            "UPDATE home_application_materials SET cv_text=? WHERE application_id=?",
            (invisible, request["application_id"]),
        )
    path = f"{APPLICATIONS}/{request['application_id']}/materials"

    def check_snapshot(api):
        materials = api.get(path)
        assert materials.status_code == 200, materials.text
        assert materials.json()["cv_text"] == invisible
        previous = api.post(APPLICATIONS, json={**request, "cv_text": invisible})
        assert (previous.status_code, previous.json()) == (201, receipt.json())
        for replacement in (None, "\u200b"):
            conflict = api.post(APPLICATIONS, json={**request, "cv_text": replacement})
            assert (conflict.status_code, conflict.json()) == (
                409,
                {"detail": "home.id_conflict"},
            )
        record = api.get("/home/overview", params=OVERVIEW).json()["applications"][0][
            "record"
        ]
        assert record["has_cv_text"] is True
        assert api.get(path).json()["cv_text"] == invisible

    check_snapshot(client)
    archive = tmp_path / "legacy-material.tracer-workspace"
    restored = tmp_path / "legacy-material-restored"
    export_workspace(database, archive)
    restore_workspace(archive, restored)
    with TestClient(create_app(database_path=restored / "tracer.sqlite3")) as reopened:
        check_snapshot(reopened)


def test_exact_materials_are_scoped_to_creation_and_its_replays(workspace):
    client, database = workspace
    cv = "  Synthetischer Lebenslauf 👩🏽‍💻\nDatenanalyse  \n"
    letter = "\n  Synthetisches Anschreiben für Thüringen\nDanke.   "
    request = {
        **application_request(client),
        "cv_version": "  Lebenslauf v3 ",
        "cover_letter_version": "Anschreiben Juli",
        "cv_text": cv.replace("\n", "\r\n"),
        "cover_letter_text": letter.replace("\n", "\r"),
    }
    created = client.post(APPLICATIONS, json=request)
    assert created.status_code == 201, created.text
    expected = {
        "application_id": request["application_id"],
        "cv_version": "Lebenslauf v3",
        "cover_letter_version": "Anschreiben Juli",
        "cv_text": cv,
        "cover_letter_text": letter,
    }
    application_url = f"{APPLICATIONS}/{request['application_id']}"
    scoped = client.get(f"{application_url}/materials")
    assert (scoped.status_code, scoped.json()) == (200, expected)
    assert scoped.headers["Cache-Control"] == "no-store"
    assert created.json()["has_cv_text"] is True
    assert created.json()["has_cover_letter_text"] is True
    assert not {"cv_text", "cover_letter_text"} & created.json().keys()

    canonical = {**request, **expected}
    assert client.post(APPLICATIONS, json=canonical).json() == created.json()
    for changes in (
        {"cv_text": cv.strip()},
        {"cv_text": None},
        {"cover_letter_text": "Abweichender Text"},
        {"cover_letter_version": "Anderes Anschreiben"},
    ):
        conflict = client.post(APPLICATIONS, json={**canonical, **changes})
        assert (conflict.status_code, conflict.json()) == (
            409,
            {"detail": "home.id_conflict"},
        )
    status = client.patch(application_url, json={"status": "interviewing"})
    assert status.status_code == 200, status.text
    assert client.post(APPLICATIONS, json=canonical).json() == status.json()
    assert client.get(f"{application_url}/materials").json() == expected

    overview = client.get("/home/overview", params=OVERVIEW)
    assert overview.status_code == 200, overview.text
    assert overview.json()["applications"][0]["record"] == status.json()
    activity = client.get("/home/activity", params=ACTIVITY)
    assert activity.status_code == 200, activity.text
    assert (
        sum(
            event["kind"] == "application_recorded"
            for event in activity.json()["events"]
        )
        == 1
    )
    for response in (overview, activity, created, status):
        assert '"cv_text":' not in response.text
        assert '"cover_letter_text":' not in response.text
        assert "Synthetischer Lebenslauf" not in response.text
        assert "Synthetisches Anschreiben" not in response.text

    with closing(sqlite3.connect(database)) as connection:
        metadata = connection.execute(
            "SELECT request_json, payload_json FROM home_applications"
        ).fetchone()
        assert all(
            "Synthetisch" not in value
            and not {"cv_text", "cover_letter_text"} & json.loads(value).keys()
            for value in metadata
        )
        assert connection.execute(
            "SELECT cv_text, cover_letter_text FROM home_application_materials"
        ).fetchone() == (cv, letter)


def test_legacy_scope_does_not_create_material_storage(workspace):
    client, database = workspace
    request = {
        **application_request(client),
        "cv_version": "Lebenslauf bisher",
        "cv_text": " \n\t ",
        "cover_letter_text": None,
    }
    created = client.post(APPLICATIONS, json=request)
    assert created.status_code == 201, created.text
    assert "has_cv_text" not in created.json()
    assert "has_cover_letter_text" not in created.json()
    result = client.get(f"{APPLICATIONS}/{request['application_id']}/materials")
    assert (result.status_code, result.json()) == (
        200,
        {
            "application_id": request["application_id"],
            "cv_version": "Lebenslauf bisher",
            "cover_letter_version": None,
            "cv_text": None,
            "cover_letter_text": None,
        },
    )
    not_found = client.get(f"{APPLICATIONS}/{uuid4()}/materials")
    assert (not_found.status_code, not_found.json()) == (
        404,
        {"detail": "home.not_found"},
    )
    with closing(sqlite3.connect(database)) as connection:
        assert (
            connection.execute(
                "SELECT 1 FROM sqlite_master WHERE name='home_application_materials'"
            ).fetchone()
            is None
        )


def test_invalid_bodies_are_redacted_and_leave_exact_retry_available(workspace):
    client, _ = workspace
    request = application_request(client)
    cases = (
        {"cv_text": "Privater Testkörper"},
        {"cv_text": "Privater Testkörper", "cv_version": "\u200b"},
        {"cover_letter_text": "Privater Testkörper", "cv_version": "Wrong label"},
        {"cover_letter_text": 9, "cover_letter_version": "Version"},
        {"cv_text": ["Privater Testkörper"], "cv_version": "Version"},
        {"cv_text": "🚆" * 20001, "cv_version": "Version"},
        {"cover_letter_text": " " * 20001, "cover_letter_version": "Version"},
    )
    for extra in cases:
        invalid = client.post(APPLICATIONS, json={**request, **extra})
        assert (invalid.status_code, invalid.json()) == (
            422,
            {"detail": "home.invalid_request"},
        )
    assert client.get("/home/overview", params=OVERVIEW).json()["applications"] == []

    exact = "🚆" * 19999 + "\n"
    accepted = client.post(
        APPLICATIONS,
        json={
            **request,
            "cv_version": "Maximale Länge",
            "cv_text": exact[:-1] + "\r\n",
        },
    )
    assert accepted.status_code == 201, accepted.text
    scoped = client.get(f"{APPLICATIONS}/{request['application_id']}/materials")
    assert scoped.json()["cv_text"] == exact


def test_material_storage_failure_rolls_back_entire_application(workspace):
    client, database = workspace
    first = client.post(
        APPLICATIONS,
        json={
            **application_request(client),
            "cv_version": "v1",
            "cv_text": "Erster Text",
        },
    )
    assert first.status_code == 201, first.text
    request = {
        **application_request(client),
        "cover_letter_version": "Version B",
        "cover_letter_text": "Zweiter Text",
    }
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute("""
            CREATE TRIGGER reject_material BEFORE INSERT ON home_application_materials
            BEGIN SELECT RAISE(ABORT, 'Synthetic material failure'); END
        """)
    before_activity = client.get("/home/activity", params=ACTIVITY).json()
    rejected = client.post(APPLICATIONS, json=request)
    assert (rejected.status_code, rejected.json()) == (
        503,
        {"detail": "home.storage_unavailable"},
    )
    assert client.get("/home/activity", params=ACTIVITY).json() == before_activity
    assert (
        client.get(f"{APPLICATIONS}/{request['application_id']}/materials").status_code
        == 404
    )
    with closing(sqlite3.connect(database)) as connection, connection:
        assert connection.execute(
            "SELECT count(*) FROM home_applications"
        ).fetchone() == (1,)
        assert connection.execute(
            "SELECT count(*) FROM home_application_events"
        ).fetchone() == (1,)
        connection.execute("DROP TRIGGER reject_material")
    assert client.post(APPLICATIONS, json=request).status_code == 201


def test_application_materials_survive_isolated_archive_and_reopen(workspace, tmp_path):
    client, database = workspace
    request = {
        **application_request(client),
        "cv_version": "Lebenslauf Export",
        "cv_text": "  Erhalten 🎓\n  ",
    }
    receipt = client.post(APPLICATIONS, json=request)
    assert receipt.status_code == 201, receipt.text
    route = f"{APPLICATIONS}/{request['application_id']}/materials"
    before = client.get(route).json()
    archive = tmp_path / "workspace.tracer-workspace"
    restored = tmp_path / "restored"
    export_workspace(database, archive)
    restore_workspace(archive, restored)

    with TestClient(create_app(database_path=restored / "tracer.sqlite3")) as reopened:
        assert reopened.get(route).json() == before
        assert reopened.post(APPLICATIONS, json=request).json() == receipt.json()

    with (
        closing(sqlite3.connect(restored / "tracer.sqlite3")) as connection,
        connection,
    ):
        connection.execute(
            "INSERT INTO home_application_materials (application_id, cv_text) VALUES (?, ?)",
            (str(uuid4()), "Orphan test text"),
        )
    with pytest.raises(WorkspaceArchiveError):
        export_workspace(
            restored / "tracer.sqlite3", tmp_path / "invalid.tracer-workspace"
        )
