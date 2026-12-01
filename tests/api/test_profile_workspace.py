from re import fullmatch
from shutil import copyfile
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from tests.api.factories import make_posting_details
from tracer.api.app import create_app
from tracer.workspace_archive import DATABASE_FILENAME, export_workspace, restore_workspace


WORKSPACE = "X-Tracer-Profile-Workspace"
EXPECTED_WORKSPACE = "X-Tracer-Expected-Profile-Workspace"
WORKSPACE_FILE = "X-Tracer-Profile-Workspace-File"
EXPECTED_WORKSPACE_FILE = "X-Tracer-Expected-Profile-Workspace-File"
ORIGIN = {"Origin": "http://127.0.0.1:5173"}


def test_scoped_profile_write_requires_a_workspace_and_baseline(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        settings = client.get("/settings")
        before = database.read_bytes()
        url = "/settings/user/scoped"
        edit = {"display_name": "Synthetischer Name", "expected": {"display_name": None}}
        missing_scope = client.patch(url, json=edit)
        assert missing_scope.status_code == 409
        assert missing_scope.json()["detail"]["code"] == "settings.profile_workspace_changed"
        missing_baseline = client.patch(url, json={"display_name": edit["display_name"]}, headers={
            EXPECTED_WORKSPACE_FILE: settings.headers[WORKSPACE_FILE],
        })
        assert missing_baseline.status_code == 409
        assert missing_baseline.json()["detail"]["code"] == "settings.user_baseline_required"
        assert database.read_bytes() == before
        saved = client.patch(url, json=edit, headers={
            EXPECTED_WORKSPACE: settings.headers[WORKSPACE],
        })
        assert saved.status_code == 200, saved.text
        assert saved.json()["user"]["display_name"] == edit["display_name"]


def test_profile_settings_receipts_and_edits_identify_the_active_workspace(tmp_path):
    first_db = tmp_path / "first.sqlite3"
    restored_db = tmp_path / "restored.sqlite3"
    origin = {"Origin": "http://127.0.0.1:5173"}

    with TestClient(create_app(database_path=first_db)) as first:
        before = first.get("/settings", headers=origin)
        namespace = before.headers[WORKSPACE]
        assert UUID(namespace).version == 4
        assert (
            WORKSPACE.lower() in before.headers["Access-Control-Expose-Headers"].lower()
        )
        changes = {"surname": "Neumann", "expected": {"surname": None}}
        written = first.patch(
            "/settings/user",
            json=changes,
            headers={
                **origin,
                EXPECTED_WORKSPACE: namespace,
            },
        )
        assert written.status_code == 200, written.text
        assert written.headers[WORKSPACE] == namespace
        assert (
            first.get("/settings?include_identity=true").headers[WORKSPACE] == namespace
        )

    with TestClient(create_app(database_path=restored_db)) as restored:
        current = restored.get("/settings", headers=origin)
        restored_namespace = current.headers[WORKSPACE]
        assert UUID(restored_namespace).version == 4
        assert restored_namespace != namespace
        assert current.headers["X-Tracer-Profile-Revision"] == "0"
        original_database = restored_db.read_bytes()
        stale = restored.patch(
            "/settings/user", json=changes, headers={EXPECTED_WORKSPACE: namespace}
        )
        assert stale.status_code == 409
        assert stale.json()["detail"]["code"] == "settings.profile_workspace_changed"
        assert restored_db.read_bytes() == original_database
        assert restored.get("/settings").json()["user"] == {"display_name": None}
        matching = restored.patch(
            "/settings/user",
            json=changes,
            headers={EXPECTED_WORKSPACE: restored_namespace},
        )
        assert matching.status_code == 200, matching.text
        assert matching.headers[WORKSPACE] == restored_namespace
        assert matching.json()["user"]["surname"] == "Neumann"


def test_profile_file_scope_survives_restart_and_preserves_runtime_card_scope(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    edits = {"surname": "Neumann", "expected": {"surname": None}}
    with TestClient(create_app(database_path=database)) as first:
        baseline = first.get("/settings?include_identity=true", headers=ORIGIN)
        runtime = baseline.headers[WORKSPACE]
        file_scope = baseline.headers[WORKSPACE_FILE]
        assert fullmatch(r"[0-9a-f]{64}", file_scope)
        assert WORKSPACE_FILE.lower() in baseline.headers["Access-Control-Expose-Headers"].lower()
        imported = first.post("/posting/import", json={"kind": "text", "text": "Werkstudent (DEMO)"})
        assert imported.status_code == 201
        assert imported.headers["Tracer-Card-Creation-Workspace"] == runtime
        import_key = imported.json()["import_key"]

    before = database.read_bytes()
    with TestClient(create_app(database_path=database)) as restarted:
        assert database.read_bytes() == before
        guard = {**ORIGIN, EXPECTED_WORKSPACE: runtime, EXPECTED_WORKSPACE_FILE: file_scope}
        saved = restarted.patch("/settings/user/scoped?include_identity=true", json=edits, headers=guard)
        assert saved.status_code == 200, saved.text
        assert saved.json()["user"]["surname"] == "Neumann"
        assert saved.headers[WORKSPACE] != runtime
        assert saved.headers[WORKSPACE_FILE] == file_scope
        assert saved.headers["X-Tracer-Profile-Revision"] == "1"
        assert WORKSPACE_FILE.lower() in saved.headers["Access-Control-Expose-Headers"].lower()

        stale_baseline = restarted.patch("/settings/user", json=edits, headers=guard)
        assert stale_baseline.status_code == 409
        assert stale_baseline.json()["detail"]["code"] == "settings.user_revision_conflict"
        invalid_scope = restarted.patch("/settings/user", json=edits, headers={
            EXPECTED_WORKSPACE: saved.headers[WORKSPACE], EXPECTED_WORKSPACE_FILE: "not-a-file-scope",
        })
        assert invalid_scope.status_code == 409
        assert invalid_scope.json()["detail"]["code"] == "settings.profile_workspace_changed"
        stale_runtime = restarted.patch(
            "/settings/user", json={"display_name": "Synthetischer Name", "expected": {"display_name": None}},
            headers={EXPECTED_WORKSPACE: runtime},
        )
        assert stale_runtime.status_code == 409
        assert stale_runtime.json()["detail"]["code"] == "settings.profile_workspace_changed"
        card = restarted.post("/posting/card", json={
            "import_key": import_key,
            "posting": make_posting_details().model_dump(mode="json"),
            "expected_workspace_id": runtime,
        })
        assert card.status_code == 409
        assert card.json() == {"detail": "posting.card_creation_workspace_changed"}
        assert restarted.get("/posting/card").json() == []


@pytest.mark.parametrize("restore", [False, True], ids=["byte-copy", "archive"])
def test_profile_file_scope_rejects_copies_with_matching_profile_baseline(tmp_path, restore):
    database = tmp_path / "tracer.sqlite3"
    edits = {"display_name": "Synthetischer Name", "expected": {"display_name": None}}
    with TestClient(create_app(database_path=database)) as first:
        original = first.get("/settings")
        guard = {
            EXPECTED_WORKSPACE: original.headers[WORKSPACE],
            EXPECTED_WORKSPACE_FILE: original.headers[WORKSPACE_FILE],
        }

    if restore:
        archive = tmp_path / "copy.tracer-workspace"
        restored = tmp_path / "restored"
        export_workspace(database, archive)
        restore_workspace(archive, restored)
        copied = restored / DATABASE_FILENAME
    else:
        copied = tmp_path / "copied.sqlite3"
        copyfile(database, copied)
        assert copied.read_bytes() == database.read_bytes()

    with TestClient(create_app(database_path=copied)) as client:
        current = client.get("/settings")
        assert current.json() == original.json()
        assert current.headers[WORKSPACE_FILE] != original.headers[WORKSPACE_FILE]
        assert current.headers["X-Tracer-Profile-Revision"] == original.headers["X-Tracer-Profile-Revision"]
        before = copied.read_bytes()
        stale = client.patch("/settings/user/scoped", json=edits, headers=guard)
        assert stale.status_code == 409
        assert stale.json()["detail"]["code"] == "settings.profile_workspace_changed"
        assert copied.read_bytes() == before
        verified = client.patch("/settings/user/scoped", json=edits, headers={
            EXPECTED_WORKSPACE: current.headers[WORKSPACE],
            EXPECTED_WORKSPACE_FILE: current.headers[WORKSPACE_FILE],
        })
        assert verified.status_code == 200, verified.text
        assert verified.json()["user"]["display_name"] == "Synthetischer Name"


def test_running_settings_router_rejects_a_replaced_database_file(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    replacement = tmp_path / "replacement.sqlite3"
    with TestClient(create_app(database_path=database)) as running:
        original = running.get("/settings")
        guard = {
            EXPECTED_WORKSPACE: original.headers[WORKSPACE],
            EXPECTED_WORKSPACE_FILE: original.headers[WORKSPACE_FILE],
        }
        copyfile(database, replacement)
        replacement.replace(database)
        before = database.read_bytes()
        rejected = running.patch("/settings/user", json={
            "display_name": "Synthetischer Name", "expected": {"display_name": None},
        }, headers=guard)
        assert rejected.status_code == 409
        assert rejected.json()["detail"]["code"] == "settings.profile_workspace_changed"
        assert running.get("/settings").status_code == 409
        assert database.read_bytes() == before

    with TestClient(create_app(database_path=database)) as reopened:
        current = reopened.get("/settings")
        assert current.status_code == 200
        assert current.json() == original.json()
        assert current.headers[WORKSPACE_FILE] != original.headers[WORKSPACE_FILE]
