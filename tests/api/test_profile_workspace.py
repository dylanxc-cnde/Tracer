from uuid import UUID

from fastapi.testclient import TestClient

from tracer.api.app import create_app


WORKSPACE = "X-Tracer-Profile-Workspace"
EXPECTED_WORKSPACE = "X-Tracer-Expected-Profile-Workspace"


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
