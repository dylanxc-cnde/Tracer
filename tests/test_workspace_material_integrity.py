import hashlib
import json
import sqlite3
from contextlib import closing
from uuid import uuid4
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from tests.api.factories import make_posting_details
from tracer.api.app import create_app
from tracer.workspace_archive import (
    WorkspaceArchiveError,
    export_workspace,
    restore_workspace,
    verify_workspace,
)


ERROR = "The database contains incompatible application materials."


def record_application(client, *, cv=None, letter=None):
    imported = client.post(
        "/posting/import", json={"kind": "text", "text": "Nur synthetische Testdaten"}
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
    application = client.post(
        "/home/applications",
        json={
            "application_id": str(uuid4()),
            "card_key": card.json()["card_key"],
            "applied_on": "2030-06-09",
            "cv_version": "Lebenslauf Version 2",
            "cover_letter_version": "Anschreiben Version 3",
            "cv_text": cv,
            "cover_letter_text": letter,
        },
    )
    assert application.status_code == 201, application.text
    return application.json()


def write_archive_with_current_checksum(database, archive_path):
    snapshot = database.read_bytes()
    with ZipFile(archive_path, "w") as archive:
        archive.writestr(
            "manifest.json",
            json.dumps(
                {
                    "format": "tracer-workspace",
                    "version": 1,
                    "database_sha256": hashlib.sha256(snapshot).hexdigest(),
                }
            ),
        )
        archive.writestr("tracer.sqlite3", snapshot)


@pytest.mark.parametrize(
    "damage",
    [
        "UPDATE home_application_materials SET cv_text = NULL",
        "UPDATE home_application_materials SET cover_letter_text = NULL",
        "DELETE FROM home_application_materials",
        "DROP TABLE home_application_materials",
        "UPDATE home_application_materials SET cv_text = x'3132'",
        "UPDATE home_application_materials SET cv_text = ''",
        "UPDATE home_application_materials SET cover_letter_text = char(9, 10, 160, 8195)",
        "UPDATE home_application_materials SET cv_text = char(13) || 'Lebenslauf'",
        "UPDATE home_application_materials SET cv_text = printf('%.*c', 20001, 'x')",
        "UPDATE home_application_materials SET cover_letter_text = printf('%.*c', 80001, 'y')",
        "UPDATE home_applications SET payload_json = "
        "json_set(payload_json, '$.application_id', 'another-id')",
        "UPDATE home_applications SET payload_json = "
        "json_set(payload_json, '$.has_cv_text', json('false'))",
        "UPDATE home_applications SET request_json = "
        "json_set(request_json, '$.application_id', '11111111-aaaa-4aaa-8aaa-111111111111')",
        "UPDATE home_applications SET request_json = "
        "json_set(request_json, '$.card_key', '22222222-aaaa-4aaa-8aaa-222222222222')",
        "UPDATE home_applications SET request_json = "
        "json_set(request_json, '$.cv_version', 'Other version')",
        "UPDATE home_applications SET request_json = "
        "json_remove(request_json, '$.cover_letter_version')",
        "UPDATE home_applications SET card_key = '33333333-aaaa-4aaa-8aaa-333333333333'",
    ],
)
def test_verify_rejects_a_missing_or_incompatible_declared_body(tmp_path, damage):
    database = tmp_path / "source.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        receipt = record_application(client, cv="Lebenslauf", letter="Anschreiben")
    assert receipt["has_cv_text"] is True and receipt["has_cover_letter_text"] is True
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute(damage)
        assert connection.execute("PRAGMA integrity_check").fetchone() == ("ok",)

    with pytest.raises(WorkspaceArchiveError, match=ERROR):
        verify_workspace(database)


def test_verify_checks_each_application_and_material_kind(tmp_path):
    database = tmp_path / "source.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        first = record_application(client, cv="Lebenslauf")
        second = record_application(client, letter="Anschreiben")
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute(
            "UPDATE home_application_materials SET cv_text = NULL, cover_letter_text = ? "
            "WHERE application_id = ?",
            ("Anschreiben", first["application_id"]),
        )
        connection.execute(
            "UPDATE home_application_materials SET cv_text = ?, cover_letter_text = NULL "
            "WHERE application_id = ?",
            ("Lebenslauf", second["application_id"]),
        )

    with pytest.raises(WorkspaceArchiveError, match=ERROR):
        verify_workspace(database)


def test_current_receipt_does_not_accept_an_undeclared_companion_body(tmp_path):
    database = tmp_path / "source.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        receipt = record_application(client, cv="Lebenslauf")
    assert receipt["has_cv_text"] is True and "has_cover_letter_text" not in receipt
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute(
            "UPDATE home_application_materials SET cover_letter_text = ?",
            ("Nicht ausgewähltes Anschreiben",),
        )

    with pytest.raises(WorkspaceArchiveError, match=ERROR):
        verify_workspace(database)


@pytest.mark.parametrize(
    "damage",
    [
        "DELETE FROM home_application_materials",
        "UPDATE home_applications SET payload_json = json_remove(payload_json, '$.has_cv_text')",
        "UPDATE home_applications SET request_json = "
        "json_set(request_json, '$.application_id', '11111111-aaaa-4aaa-8aaa-111111111111')",
    ],
)
def test_invalid_materials_never_publish_export_or_restore(tmp_path, damage):
    database = tmp_path / "source.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        record_application(client, cv="Lebenslauf")
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute(damage)

    output = tmp_path / "export.tracer-workspace"
    with pytest.raises(WorkspaceArchiveError, match=ERROR):
        export_workspace(database, output)
    assert not output.exists()
    output.write_bytes(b"preserve the existing archive")
    with pytest.raises(WorkspaceArchiveError, match=ERROR):
        export_workspace(database, output)
    assert output.read_bytes() == b"preserve the existing archive"

    archive = tmp_path / "invalid.tracer-workspace"
    write_archive_with_current_checksum(database, archive)
    destination = tmp_path / "restored"
    with pytest.raises(WorkspaceArchiveError, match=ERROR):
        restore_workspace(archive, destination)
    assert not destination.exists()
    destination.mkdir()
    existing = destination / "keep.txt"
    existing.write_text("keep me", encoding="utf-8")
    with pytest.raises(WorkspaceArchiveError, match=ERROR):
        restore_workspace(archive, destination)
    assert list(destination.iterdir()) == [existing]
    assert existing.read_text(encoding="utf-8") == "keep me"
    assert not list(tmp_path.glob(".tracer-*-*"))


def test_legacy_and_current_materials_round_trip_with_exact_scoped_reads(tmp_path):
    database = tmp_path / "source.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        legacy = record_application(client)
        one_cv = record_application(client, cv="Lebenslauf für Berlin\n")
        one_letter = record_application(client, letter="Anschreiben für Köln")
        both = record_application(client, cv="Erhalten 🎓", letter="Anschreiben\n")
        legacy_invisible = record_application(client, cv="Alter Text")
        unicode_limit = record_application(client, cv="🚆" * 20000)
    assert "has_cv_text" not in legacy and "has_cover_letter_text" not in legacy
    historical_body = "\u200b\u2060"
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute(
            "UPDATE home_application_materials SET cv_text = ? WHERE application_id = ?",
            (historical_body, legacy_invisible["application_id"]),
        )

    archive = tmp_path / "export.tracer-workspace"
    destination = tmp_path / "restored"
    export_workspace(database, archive)
    restore_workspace(archive, destination)
    for _ in range(2):
        reopened = create_app(database_path=destination / "tracer.sqlite3")
        with TestClient(reopened) as client:
            for receipt, cv, letter in (
                (legacy, None, None),
                (one_cv, "Lebenslauf für Berlin\n", None),
                (one_letter, None, "Anschreiben für Köln"),
                (both, "Erhalten 🎓", "Anschreiben\n"),
                (legacy_invisible, historical_body, None),
                (unicode_limit, "🚆" * 20000, None),
            ):
                application_id = receipt["application_id"]
                scoped = client.get(f"/home/applications/{application_id}/materials")
                assert scoped.status_code == 200, scoped.text
                assert scoped.json() == {
                    "application_id": application_id,
                    "cv_version": receipt["cv_version"],
                    "cover_letter_version": receipt["cover_letter_version"],
                    "cv_text": cv,
                    "cover_letter_text": letter,
                }
