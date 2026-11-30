import hashlib
import json
import signal
import socket
import sqlite3
import subprocess
import sys
import time
from contextlib import closing, contextmanager
from pathlib import Path
from unittest.mock import Mock
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from uuid import uuid4
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from tests.api.factories import make_posting_details
from tracer.api.app import create_app
from tracer.settings.api_key_store import ApiKeyStore


CLI = [sys.executable, "-W", "error", "-m", "tracer.workspace"]


def command(cwd: Path, *arguments: str | Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [*CLI, *arguments], cwd=cwd, capture_output=True, text=True, timeout=30
    )


@contextmanager
def restored_service(cwd: Path, workspace: Path):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    with subprocess.Popen(
        [*CLI, "serve", "--workspace", workspace, "--port", str(port)],
        cwd=cwd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    ) as process:
        try:
            deadline = time.monotonic() + 15
            while process.poll() is None and time.monotonic() < deadline:
                try:
                    assert read(url, "/health") == {"status": "ok"}
                except URLError:
                    time.sleep(0.05)
                else:
                    break
            else:
                raise AssertionError("The isolated workspace did not start")
            yield url
        finally:
            if process.poll() is None:
                process.terminate()
            try:
                output, _ = process.communicate(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.communicate(timeout=5)
                raise
            assert "Application startup complete" in output, output
            assert process.returncode in (0, -15), output


def read(url: str, path: str):
    with urlopen(f"{url}{path}", timeout=2) as response:
        return json.load(response)


def test_export_rejects_an_orphaned_market_observation_card_link(tmp_path):
    source = tmp_path / "source.sqlite3"
    archive = tmp_path / "saved.tracer-workspace"
    create_app(database_path=source)
    with closing(sqlite3.connect(source)) as database, database:
        database.execute(
            """
            CREATE TABLE IF NOT EXISTS market_observation_card_links (
                file_sha256 TEXT NOT NULL,
                posting_id TEXT NOT NULL,
                card_key TEXT NOT NULL UNIQUE REFERENCES posting_cards(card_key) ON DELETE CASCADE,
                PRIMARY KEY (file_sha256, posting_id)
            )
            """
        )
        database.execute("PRAGMA foreign_keys=OFF")
        database.execute(
            "INSERT INTO market_observation_card_links VALUES (?, ?, ?)",
            ("a" * 64, "synthetic-posting", str(uuid4())),
        )
        assert database.execute("PRAGMA integrity_check(1)").fetchone() == ("ok",)

    exported = command(tmp_path, "export", "--database", source, "--output", archive)

    assert exported.returncode == 2, exported.stdout
    assert exported.stderr.splitlines()[-1].endswith(
        "error: The database contains inconsistent Market Card links."
    )
    assert not archive.exists()


def test_export_rejects_swapped_links_to_two_existing_market_cards(tmp_path):
    source = tmp_path / "source.sqlite3"
    archive = tmp_path / "swapped.tracer-workspace"
    original_url = "https://example.test/two-openings"
    observation = {
        "schema_version": 1,
        "observed_on": "2026-11-29",
        "source": {
            "name": "Synthetic source",
            "url": original_url,
            "reuse_basis": "user-provided",
        },
        "cohort": {
            "label": "Synthetic scope",
            "method_version": "1",
            "country_code": "DE",
        },
        "previous": {
            "start_on": "2026-11-15",
            "end_before": "2026-11-22",
            "complete": False,
        },
        "current": {
            "start_on": "2026-11-22",
            "end_before": "2026-11-29",
            "complete": False,
        },
        "jobs": [
            {
                "source_posting_id": label,
                "title": f"Werkstudent {label} (DEMO)",
                "role": "Werkstudent",
                "source_url": original_url,
            }
            for label in ("one", "two")
        ],
    }
    with TestClient(create_app(database_path=source)) as client:
        accepted = client.put("/market/observation", json=observation)
        assert accepted.status_code == 200, accepted.text
        digest = accepted.json()["file_sha256"]
        imported = client.post(
            "/posting/import", json={"kind": "url", "url": original_url}
        )
        assert imported.status_code == 201, imported.text
        for posting_id in ("one", "two"):
            reference = {"file_sha256": digest, "posting_id": posting_id}
            draft = client.get("/market/observation/card-draft", params=reference)
            assert draft.status_code == 200, draft.text
            saved = client.post(
                "/posting/card",
                json={
                    "creation_id": str(uuid4()),
                    "import_key": imported.json()["import_key"],
                    "posting": draft.json()["draft"]["postings"][0]["details"],
                    "observed_posting": reference,
                    "user_notes": "Original note (DEMO)",
                },
            )
            assert saved.status_code == 201, saved.text
        observation["cohort"]["label"] = "Synthetic later scope"
        later = client.put("/market/observation", json=observation)
        assert later.status_code == 200 and later.json()["file_sha256"] != digest

    with closing(sqlite3.connect(source)) as database, database:
        database.execute(
            "UPDATE posting_cards SET payload_json = json_set(payload_json, '$.user_notes', 'Edited note', '$.revision', 1)"
        )
    healthy = command(
        tmp_path,
        "export",
        "--database",
        source,
        "--output",
        tmp_path / "healthy.tracer-workspace",
    )
    assert healthy.returncode == 0, healthy.stderr

    with closing(sqlite3.connect(source)) as database, database:
        database.execute(
            "UPDATE market_observation_card_links SET posting_id = 'before-' || posting_id"
        )
        database.execute(
            "UPDATE market_observation_card_links SET posting_id = CASE posting_id WHEN 'before-one' THEN 'two' ELSE 'one' END"
        )
        assert database.execute("PRAGMA integrity_check(1)").fetchone() == ("ok",)
        assert database.execute("PRAGMA foreign_key_check").fetchall() == []

    rejected = command(tmp_path, "export", "--database", source, "--output", archive)

    assert rejected.returncode == 2, rejected.stdout
    assert rejected.stderr.splitlines()[-1].endswith(
        "error: The database contains inconsistent Market Card links."
    )
    assert not archive.exists()


@pytest.mark.parametrize("occupied", [False, True])
def test_export_interrupt_exits_while_the_database_is_still_locked(tmp_path, occupied):
    source = tmp_path / "source.sqlite3"
    archive = tmp_path / "saved.tracer-workspace"
    existing = b"existing archive must remain intact"
    if occupied:
        archive.write_bytes(existing)
    create_app(database_path=source)
    export = ("export", "--database", source, "--output", archive)

    with closing(sqlite3.connect(source)) as lock:
        assert lock.execute("PRAGMA journal_mode = DELETE").fetchone() == ("delete",)
        lock.execute("BEGIN EXCLUSIVE")
        with subprocess.Popen(
            [*CLI, *export],
            cwd=tmp_path,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        ) as process:
            try:
                deadline = time.monotonic() + 10
                while not list(tmp_path.glob(".tracer-export-*/tracer.sqlite3")):
                    assert process.poll() is None
                    assert time.monotonic() < deadline, (
                        "Export did not start its snapshot"
                    )
                    time.sleep(0.02)
                with pytest.raises(subprocess.TimeoutExpired):
                    process.wait(timeout=0.35)
                process.send_signal(signal.SIGINT)
                stdout, stderr = process.communicate(timeout=2)
                assert process.returncode == 130, stderr
                assert not stdout
                assert stderr.strip() == "Workspace export cancelled."
            finally:
                if process.poll() is None:
                    process.kill()
                    process.communicate()

    assert not list(tmp_path.glob(".tracer-export-*"))
    if occupied:
        assert archive.read_bytes() == existing
    else:
        assert not archive.exists()
        assert command(tmp_path, *export).returncode == 0


def test_export_restore_reopens_saved_workspace_with_uncheckpointed_records(tmp_path):
    source = tmp_path / "source.sqlite3"
    archive = tmp_path / "saved.tracer-workspace"
    destination = tmp_path / "restored"
    secret = "synthetic-token-for-portability-test"
    credentials = Mock(spec=ApiKeyStore)
    with closing(sqlite3.connect(source)) as hold_wal:
        assert hold_wal.execute("PRAGMA journal_mode=WAL").fetchone() == ("wal",)
        app = create_app(database_path=source, api_key_store=credentials)
        hold_wal.execute("BEGIN")
        assert hold_wal.execute("SELECT count(*) FROM app_settings").fetchone() == (0,)
        with TestClient(app) as client:
            assert (
                client.patch(
                    "/settings/user", json={"display_name": "Demo Rückkehr"}
                ).status_code
                == 200
            )
            imported = client.post(
                "/posting/import", json={"kind": "text", "text": "Nur Testdaten"}
            )
            assert imported.status_code == 201, imported.text
            provider = client.post(
                "/settings/ai/providers",
                json={
                    "display_name": "Demo provider",
                    "provider": "openai",
                    "api_key": secret,
                },
            )
            assert provider.status_code == 201, provider.text
            credentials.save.assert_called_once()
            saved = client.post(
                "/posting/card",
                json={
                    "import_key": imported.json()["import_key"],
                    "posting": make_posting_details().model_dump(mode="json"),
                    "posting_alias": "Verkehrsdaten (DEMO)",
                    "tags": [],
                },
            )
            assert saved.status_code == 201, saved.text
            application_id = str(uuid4())
            application = client.post(
                "/home/applications",
                json={
                    "application_id": application_id,
                    "card_key": saved.json()["card_key"],
                    "applied_on": "2026-11-29",
                    "cv_version": "Deutsch v2",
                },
            )
            assert application.status_code == 201, application.text
            job_path = f"/posting/card/{saved.json()['card_key']}"
            interviews_path = f"/home/applications/{application_id}/interviews"
            overview_path = (
                "/home/overview?today=2026-11-29&day_start=2026-11-29T00:00:00Z"
                "&day_end=2026-11-30T00:00:00Z&upcoming_end=2026-12-06T00:00:00Z"
                "&interviews_end=2026-12-06T00:00:00Z"
            )
            overview = client.get(overview_path).json()
            assert overview["applications"][0]["record"]["cv_version"] == "Deutsch v2"
            assert Path(f"{source}-wal").stat().st_size > 0
            assert (
                command(
                    tmp_path, "export", "--database", source, "--output", archive
                ).returncode
                == 0
            )
            assert (
                client.patch(
                    "/settings/user", json={"display_name": "Changed after export"}
                ).status_code
                == 200
            )

    restore = command(
        tmp_path, "restore", "--archive", archive, "--destination", destination
    )
    assert restore.returncode == 0, restore.stderr
    with ZipFile(archive) as exported:
        assert secret.encode() not in exported.read("tracer.sqlite3")
    for _ in range(2):
        with restored_service(tmp_path, destination) as url:
            settings = read(url, "/settings")
            assert settings["user"]["display_name"] == "Demo Rückkehr"
            assert settings["ai"]["providers"][0]["display_name"] == "Demo provider"
            assert read(url, job_path) == saved.json()
            assert read(url, interviews_path) == {
                "application_id": application_id,
                "interviews": [],
            }
            assert read(url, overview_path)["applications"] == overview["applications"]
            parse = Request(
                f"{url}/posting/import/{imported.json()['import_key']}/parse-results",
                method="POST",
            )
            with pytest.raises(HTTPError) as disabled:
                urlopen(parse, timeout=2).close()
            assert disabled.value.code == 503
            disabled.value.close()
    assert not (tmp_path / ".local").exists()


def test_export_and_restore_refuse_overwrite_and_reject_a_changed_archive(tmp_path):
    source = tmp_path / "source.sqlite3"
    create_app(database_path=source)
    archive = tmp_path / "saved.tracer-workspace"
    export = ("export", "--database", source, "--output", archive)
    first = command(tmp_path, *export)
    assert first.returncode == 0, first.stderr
    original = archive.read_bytes()
    assert command(tmp_path, *export).returncode == 2
    assert archive.read_bytes() == original

    occupied = tmp_path / "existing"
    occupied.mkdir()
    before = occupied / "keep.txt"
    before.write_text("keep me", encoding="utf-8")
    assert (
        command(
            tmp_path, "restore", "--archive", archive, "--destination", occupied
        ).returncode
        == 2
    )
    assert list(occupied.iterdir()) == [before]
    assert before.read_text(encoding="utf-8") == "keep me"

    invalid = tmp_path / "changed.tracer-workspace"
    with ZipFile(archive) as good, ZipFile(invalid, "w") as bad:
        bad.writestr("manifest.json", good.read("manifest.json"))
        bad.writestr("tracer.sqlite3", good.read("tracer.sqlite3") + b"changed")
    destination = tmp_path / "not-restored"
    assert (
        command(
            tmp_path, "restore", "--archive", invalid, "--destination", destination
        ).returncode
        == 2
    )
    assert not destination.exists()

    invalid_sqlite = b"not a SQLite database"
    with ZipFile(archive) as good, ZipFile(invalid, "w") as bad:
        manifest = json.loads(good.read("manifest.json"))
        manifest["database_sha256"] = hashlib.sha256(invalid_sqlite).hexdigest()
        bad.writestr("manifest.json", json.dumps(manifest))
        bad.writestr("tracer.sqlite3", invalid_sqlite)
    assert (
        command(
            tmp_path, "restore", "--archive", invalid, "--destination", destination
        ).returncode
        == 2
    )
    assert not destination.exists()
