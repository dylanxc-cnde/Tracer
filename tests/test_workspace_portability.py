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
from zipfile import ZIP_DEFLATED, ZipFile

import pytest
from fastapi.testclient import TestClient

from tests.api.factories import make_posting_details
from tests.api.test_home_application_assessments import application_request, evaluate, save_card
from tests.api.test_home_weekly_review import make_request, open_workspace, proof, save_review
from tests.api.test_market_tracking import FIRST, REVIEW, SECOND, THIRD, accept, posting, snapshot, start_tracking
from tests.test_workspace_material_integrity import write_archive_with_current_checksum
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


def _save_observed_archive_card(client, digest, posting_id):
    reference = {"file_sha256": digest, "posting_id": posting_id}
    draft = client.get("/market/observation/card-draft", params=reference)
    assert draft.status_code == 200, draft.text
    imported = client.post(
        "/posting/import", json={"kind": "url", "url": draft.json()["source_url"]}
    )
    assert imported.status_code == 201, imported.text
    request = {
        "creation_id": str(uuid4()),
        "import_key": imported.json()["import_key"],
        "posting": draft.json()["draft"]["postings"][0]["details"],
        "observed_posting": reference,
    }
    saved = client.post("/posting/card", json=request)
    assert saved.status_code == 201, saved.text
    return saved.json(), request


@pytest.fixture
def relinked_workspace(tmp_path):
    source = tmp_path / "relinked.sqlite3"
    batch = {
        "schema_version": 1,
        "observed_on": "2026-11-29",
        "source": {
            "name": "Synthetic source",
            "url": "https://example.test/observation",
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
                "source_posting_id": name,
                "title": f"Werkstudent {name} (DEMO)",
                "role": "Werkstudent",
                "source_url": "https://example.test/two-openings",
                "workplace": {
                    "latitude": 52.48,
                    "longitude": 13.41,
                    "label": "Berlin",
                    "precision": "city",
                    "source_url": "https://example.test/places/berlin",
                },
            }
            for name in ("one", "two")
        ],
    }
    with TestClient(create_app(database_path=source)) as client:
        original = client.put("/market/observation", json=batch)
        assert original.status_code == 200, original.text
        digest = original.json()["file_sha256"]
        card, request = _save_observed_archive_card(client, digest, "one")
        target = client.put(
            "/market/observation",
            content=json.dumps(batch, indent=2).encode(),
            headers={"Content-Type": "application/json"},
        )
        assert target.status_code == 200, target.text
        link = {
            "file_sha256": target.json()["file_sha256"],
            "posting_id": "one",
            "original_file_sha256": digest,
            "card_key": card["card_key"],
        }
        assert link["file_sha256"] != digest
        confirmed = client.put("/market/observation/relink", params=link)
        assert confirmed.status_code == 200, confirmed.text
    return source, batch, card, request, link


@pytest.mark.parametrize("legacy_original", [False, True])
def test_market_alias_archive_round_trip_preserves_original_receipt(
    tmp_path, relinked_workspace, legacy_original
):
    source, _, card, request, link = relinked_workspace
    with closing(sqlite3.connect(source)) as database, database:
        if legacy_original:
            database.execute(
                "UPDATE market_observation_relink_evidence SET raw_json = NULL WHERE file_sha256 = ?",
                (link["original_file_sha256"],),
            )
        original_receipt = database.execute(
            "SELECT creation_id, card_key, request_hash FROM posting_card_creation_receipts"
        ).fetchone()

    archive = tmp_path / "market.tracer-workspace"
    exported = command(tmp_path, "export", "--database", source, "--output", archive)
    assert exported.returncode == 0, exported.stderr
    destination = tmp_path / "moved"
    restored = command(
        tmp_path, "restore", "--archive", archive, "--destination", destination
    )
    assert restored.returncode == 0, restored.stderr
    moved = destination / "tracer.sqlite3"
    with TestClient(create_app(database_path=moved)) as client:
        observation = client.get("/market/observation")
        assert observation.status_code == 200
        assert observation.json()["file_sha256"] == link["file_sha256"]
        assert {
            job["source_posting_id"]: job["card_key"]
            for job in observation.json()["jobs"]
        } == {
            "one": card["card_key"],
            "two": None,
        }
        replay = client.post("/posting/card", json=request)
        assert replay.status_code == 200 and replay.json() == card
        assert replay.headers["Tracer-Card-Creation-Id"] == request["creation_id"]
        assert replay.headers["Tracer-Card-Creation-Key"] == card["card_key"]
    with closing(sqlite3.connect(moved)) as database:
        assert database.execute(
            "SELECT file_sha256, posting_id, card_key FROM market_observation_card_links"
        ).fetchall() == [(link["original_file_sha256"], "one", card["card_key"])]
        assert database.execute(
            "SELECT creation_id, card_key, request_hash FROM posting_card_creation_receipts"
        ).fetchall() == [original_receipt]
        assert database.execute(
            "SELECT file_sha256, posting_id, original_file_sha256 FROM market_observation_card_aliases"
        ).fetchall() == [(link["file_sha256"], "one", link["original_file_sha256"])]


@pytest.mark.parametrize(
    "corruption",
    [
        "missing_evidence",
        "raw_checksum",
        "wrong_evidence_column",
        "wrong_fk",
        "active_differs",
        "different_worksite",
        "forged_legacy_draft",
        "direct_collision",
    ],
)
def test_export_rejects_inconsistent_market_relink(
    tmp_path, relinked_workspace, corruption
):
    source, batch, _, _, link = relinked_workspace
    digest = link["file_sha256"]
    original = link["original_file_sha256"]
    with closing(sqlite3.connect(source)) as database, database:
        if corruption == "missing_evidence":
            database.execute(
                "DELETE FROM market_observation_relink_evidence WHERE file_sha256 = ?",
                (original,),
            )
        elif corruption == "raw_checksum":
            database.execute(
                "UPDATE market_observation_relink_evidence SET raw_json = X'7b7d' WHERE file_sha256 = ?",
                (original,),
            )
        elif corruption == "wrong_evidence_column":
            database.execute(
                "ALTER TABLE market_observation_relink_evidence RENAME COLUMN raw_json TO unrelated"
            )
        elif corruption == "wrong_fk":
            database.execute(
                "ALTER TABLE market_observation_card_aliases RENAME TO invalid_old_aliases"
            )
            database.execute("""
                CREATE TABLE market_observation_card_aliases (
                    file_sha256 TEXT NOT NULL,
                    posting_id TEXT NOT NULL,
                    original_file_sha256 TEXT NOT NULL,
                    PRIMARY KEY (file_sha256, posting_id),
                    FOREIGN KEY (original_file_sha256, posting_id)
                        REFERENCES market_observation_card_links (file_sha256, posting_id)
                )
                """)
            database.execute(
                "INSERT INTO market_observation_card_aliases SELECT * FROM invalid_old_aliases"
            )
            database.execute("DROP TABLE invalid_old_aliases")
        elif corruption == "active_differs":
            database.execute(
                "UPDATE market_observation SET payload_json = json_set(payload_json, '$.jobs[0].title', 'Altered (DEMO)')"
            )
        elif corruption == "direct_collision":
            database.execute("DELETE FROM market_observation_card_aliases")

    if corruption in {"different_worksite", "forged_legacy_draft", "direct_collision"}:
        if corruption == "different_worksite":
            batch["jobs"][0]["workplace"]["latitude"] = 52.77
        elif corruption == "forged_legacy_draft":
            batch["jobs"][0]["title"] = "Forged title (DEMO)"
        with TestClient(create_app(database_path=source)) as client:
            if corruption == "direct_collision":
                _save_observed_archive_card(client, digest, "one")
            else:
                changed = client.put("/market/observation", json=batch)
                assert changed.status_code == 200, changed.text
                digest = changed.json()["file_sha256"]
        with closing(sqlite3.connect(source)) as database, database:
            if corruption == "forged_legacy_draft":
                database.execute(
                    """
                    UPDATE market_observation_relink_evidence SET raw_json = NULL,
                    payload_json = (SELECT payload_json FROM market_observation_relink_evidence WHERE file_sha256 = ?)
                    WHERE file_sha256 = ?
                    """,
                    (digest, original),
                )
            if corruption == "direct_collision":
                database.execute(
                    "INSERT INTO market_observation_card_aliases VALUES (?, 'one', ?)",
                    (digest, original),
                )
            else:
                database.execute(
                    "UPDATE market_observation_card_aliases SET file_sha256 = ?",
                    (digest,),
                )

    archive = tmp_path / "refused.tracer-workspace"
    with closing(sqlite3.connect(source)) as database:
        assert database.execute("PRAGMA integrity_check(1)").fetchone() == ("ok",)
    exported = command(tmp_path, "export", "--database", source, "--output", archive)
    assert exported.returncode == 2, exported.stdout
    assert exported.stderr.splitlines()[-1].endswith(
        "error: The database contains inconsistent Market Card links."
    )
    assert not archive.exists()


def test_restore_rejects_market_alias_without_original_evidence(
    tmp_path, relinked_workspace, monkeypatch
):
    source, _, _, _, link = relinked_workspace
    archive = tmp_path / "tampered.tracer-workspace"
    with closing(sqlite3.connect(source)) as database, database:
        database.execute(
            "DELETE FROM market_observation_relink_evidence WHERE file_sha256 = ?",
            (link["original_file_sha256"],),
        )
    content = source.read_bytes()
    with ZipFile(archive, "w") as zipped:
        zipped.writestr("tracer.sqlite3", content)
        zipped.writestr(
            "manifest.json",
            json.dumps(
                {
                    "format": "tracer-workspace",
                    "version": 1,
                    "database_sha256": hashlib.sha256(content).hexdigest(),
                }
            ),
        )

    scratch = tmp_path / "scratch"
    scratch.mkdir()
    monkeypatch.setenv("TMPDIR", str(scratch))
    before = archive.read_bytes()
    verified = command(tmp_path, "verify", "--archive", archive)
    assert verified.returncode == 2, verified.stdout
    assert "The database contains inconsistent Market Card links." in verified.stderr
    assert archive.read_bytes() == before
    assert not list(scratch.iterdir())

    destination = tmp_path / "not-restored"
    restored = command(
        tmp_path, "restore", "--archive", archive, "--destination", destination
    )
    assert restored.returncode == 2, restored.stdout
    assert "The database contains inconsistent Market Card links." in restored.stderr
    assert not destination.exists()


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


def test_export_restore_reopens_saved_workspace_with_uncheckpointed_records(
    tmp_path, monkeypatch
):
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

    transferred = tmp_path / "transferred"
    transferred.mkdir()
    moved_archive = archive.rename(transferred / archive.name)
    scratch = tmp_path / "scratch"
    scratch.mkdir()
    monkeypatch.setenv("TMPDIR", str(scratch))
    workspace_before = source.read_bytes()
    archive_before = moved_archive.read_bytes()
    files_before = set(tmp_path.iterdir())

    verified = command(tmp_path, "verify", "--archive", moved_archive)
    assert verified.returncode == 0, verified.stderr
    assert verified.stdout.strip() == f"Verified workspace archive: {moved_archive}"
    assert not verified.stderr
    assert set(tmp_path.iterdir()) == files_before
    assert list(transferred.iterdir()) == [moved_archive]
    assert not list(scratch.iterdir())
    assert source.read_bytes() == workspace_before
    assert moved_archive.read_bytes() == archive_before

    restore = command(
        tmp_path, "restore", "--archive", moved_archive, "--destination", destination
    )
    assert restore.returncode == 0, restore.stderr
    with ZipFile(moved_archive) as exported:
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


def assert_rejected_portable_receipt(tmp_path, source, description):
    exported = tmp_path / "refused.tracer-workspace"
    database_bytes = source.read_bytes()
    result = command(tmp_path, "export", "--database", source, "--output", exported)
    assert result.returncode == 2, result.stdout
    assert description in result.stderr
    assert not exported.exists()

    incoming = tmp_path / "incoming"
    incoming.mkdir()
    received = incoming / "transferred.tracer-workspace"
    write_archive_with_current_checksum(source, received)
    before = received.read_bytes()
    result = command(tmp_path, "verify", "--archive", received)
    assert result.returncode == 2, result.stdout
    assert description in result.stderr
    destination = tmp_path / "refused"
    result = command(tmp_path, "restore", "--archive", received, "--destination", destination)
    assert result.returncode == 2, result.stdout
    assert description in result.stderr
    assert received.read_bytes() == before
    assert source.read_bytes() == database_bytes
    assert not destination.exists()


@pytest.mark.parametrize("bound", [True, False], ids=["bound-assessment", "legacy-unbound"])
def test_portable_application_requires_an_existing_exact_assessment_only_when_bound(tmp_path, bound):
    source = tmp_path / "source.sqlite3"
    with open_workspace(source) as client:
        card_key = save_card(client)
        request = application_request(card_key)
        if bound:
            evaluation = evaluate(client, f"/matching/card/{card_key}")
            request["assessment"] = {"match_id": evaluation["match_id"], "revision": evaluation["revision"]}
        created = client.post("/home/applications", json=request)
        assert created.status_code == 201, created.text

    archive = tmp_path / "valid.tracer-workspace"
    exported = command(tmp_path, "export", "--database", source, "--output", archive)
    assert exported.returncode == 0, exported.stderr
    transferred = tmp_path / "received"
    transferred.mkdir()
    moved = archive.rename(transferred / archive.name)
    verified = command(tmp_path, "verify", "--archive", moved)
    assert verified.returncode == 0, verified.stderr
    restored = tmp_path / "restored"
    result = command(tmp_path, "restore", "--archive", moved, "--destination", restored)
    assert result.returncode == 0, result.stderr
    if not bound:
        assert "assessment" not in created.json()
        return

    path = f"/home/applications/{request['application_id']}/assessment"
    with open_workspace(restored / "tracer.sqlite3") as reopened:
        assert reopened.get(path).json() == evaluation
    with closing(sqlite3.connect(source)) as connection, connection:
        removed = connection.execute("DELETE FROM match_revisions").rowcount
        assert removed == 1
        assert connection.execute("PRAGMA integrity_check(1)").fetchone() == ("ok",)
    assert_rejected_portable_receipt(tmp_path, source, "application assessments")


@pytest.mark.parametrize("conflict", ["weekly-snapshot", "prior-change"])
def test_portable_history_refuses_two_observation_dates_for_the_same_file(tmp_path, conflict):
    source = tmp_path / "source.sqlite3"
    with open_workspace(source) as client:
        _, tracking = start_tracking(client, snapshot(
            FIRST, posting("changed", region="DE-BE", work_mode="onsite")
        ))
        headers = proof(client)
        review = save_review(client, headers, make_request(
            tracking, conditions=tracking["settings"]["conditions"]
        ))
        assert review.status_code == 200, review.text
        accept(client, snapshot(
            SECOND, posting("changed", region="DE-BE", work_mode="hybrid")
        ))

    original = tmp_path / "valid.tracer-workspace"
    exported = command(tmp_path, "export", "--database", source, "--output", original)
    assert exported.returncode == 0, exported.stderr
    with closing(sqlite3.connect(source)) as connection, connection:
        if conflict == "weekly-snapshot":
            connection.execute(
                "UPDATE home_weekly_reviews SET payload_json = "
                "json_set(payload_json, '$.tracking_snapshot.observed_on', '2024-01-30')"
            )
        else:
            connection.execute(
                "UPDATE market_observation_tracking_review SET change_json = "
                "json_set(change_json, '$.prior_observation.observed_on', '2024-01-30')"
            )
        assert connection.execute("PRAGMA integrity_check(1)").fetchone() == ("ok",)

    assert_rejected_portable_receipt(tmp_path, source, "conflicting Market observation dates")


@pytest.mark.parametrize("defect", ["pre-observation-date", "consecutive-handled-revisions", "posting-evidence"])
def test_portable_history_rejects_damaged_handling_receipt(tmp_path, defect):
    source = tmp_path / "source.sqlite3"
    with open_workspace(source) as client:
        _, tracking = start_tracking(client, snapshot(FIRST))
        headers = proof(client)
        accepted = accept(client, snapshot(SECOND, *(
            posting(key, region="DE-BE", published_on="2024-02-05")
            for key in ("historical", "legacy")
        )))
        key = {"file_sha256": accepted["file_sha256"], "posting_id": "historical"}
        for revision, status in enumerate(("handled", "later", "handled")):
            changed = client.put(REVIEW, headers=headers, json={
                **key, "status": status, "expected_revision": revision,
                "expected_tracking_revision": tracking["settings"]["revision"],
            })
            assert changed.status_code == 200, changed.text
        accept(client, snapshot(THIRD))

    with closing(sqlite3.connect(source)) as connection, connection:
        connection.execute(
            "UPDATE market_observation_tracking_review SET status='handled', revision=1 WHERE posting_id='legacy'"
        )
    valid = tmp_path / "valid-handling.tracer-workspace"
    exported = command(tmp_path, "export", "--database", source, "--output", valid)
    assert exported.returncode == 0, exported.stderr
    verified = command(tmp_path, "verify", "--archive", valid)
    assert verified.returncode == 0, verified.stderr
    restored = tmp_path / "restored"
    result = command(tmp_path, "restore", "--archive", valid, "--destination", restored)
    assert result.returncode == 0, result.stderr
    with closing(sqlite3.connect(restored / "tracer.sqlite3")) as connection:
        assert connection.execute(
            "SELECT posting_id, revision FROM market_observation_handling ORDER BY revision"
        ).fetchall() == [("historical", 1), ("historical", 3)]
        assert connection.execute(
            "SELECT status, revision FROM market_observation_tracking_review WHERE posting_id='legacy'"
        ).fetchone() == ("handled", 1)
    with closing(sqlite3.connect(source)) as connection, connection:
        if defect == "pre-observation-date":
            connection.execute(
                "UPDATE market_observation_handling SET handled_at='2024-02-11T22:59:59+00:00' "
                "WHERE posting_id='historical' AND revision=1"
            )
        elif defect == "consecutive-handled-revisions":
            connection.execute(
                "UPDATE market_observation_handling SET revision=2 WHERE posting_id='historical' AND revision=1"
            )
        else:
            connection.execute(
                "UPDATE market_observation_tracking_review SET change_json = "
                "json_set(change_json, '$.job.source_url', 'https://example.test/jobs/another') "
                "WHERE posting_id='historical'"
            )
        assert connection.execute("PRAGMA integrity_check(1)").fetchone() == ("ok",)

    assert_rejected_portable_receipt(tmp_path, source, "Market change reviews")


@pytest.mark.parametrize(
    ("defect", "message"),
    [
        ("not_zip", "The archive is not a supported Tracer workspace archive."),
        ("damaged_stream", "The archive is not a supported Tracer workspace archive."),
        ("malformed_manifest", "The archive contains an unreadable workspace manifest."),
        ("wrong_digest", "The archive format or database checksum does not match."),
        ("not_sqlite", "The archived database is not a readable Tracer workspace."),
    ],
)
def test_verify_rejects_invalid_archive_without_installing_it(
    tmp_path, monkeypatch, defect, message
):
    archive = tmp_path / "invalid.tracer-workspace"
    if defect == "not_zip":
        archive.write_bytes(b"not a ZIP archive")
    else:
        if defect == "not_sqlite":
            content = b"not a SQLite database"
        else:
            source = tmp_path / "source.sqlite3"
            create_app(database_path=source)
            content = source.read_bytes()
        manifest = {
            "format": "tracer-workspace",
            "version": 1,
            "database_sha256": hashlib.sha256(content).hexdigest(),
        }
        packed_manifest = b"{" if defect == "malformed_manifest" else json.dumps(manifest)
        packed_content = content + b"changed" if defect == "wrong_digest" else content
        with ZipFile(archive, "w", compression=ZIP_DEFLATED) as zipped:
            zipped.writestr("manifest.json", packed_manifest)
            zipped.writestr("tracer.sqlite3", packed_content)
            member = zipped.getinfo("tracer.sqlite3")
        if defect == "damaged_stream":
            with archive.open("r+b") as data:
                data.seek(member.header_offset + len(member.FileHeader()))
                # A reserved DEFLATE block type makes the compressed stream unreadable.
                data.write(b"\x07")
    scratch = tmp_path / "scratch"
    scratch.mkdir()
    monkeypatch.setenv("TMPDIR", str(scratch))
    before = archive.read_bytes()
    files_before = set(tmp_path.iterdir())

    verified = command(tmp_path, "verify", "--archive", archive)

    assert verified.returncode == 2, verified.stdout
    assert not verified.stdout
    assert verified.stderr.splitlines()[-1].endswith(f"error: {message}")
    assert "Traceback" not in verified.stderr
    assert archive.read_bytes() == before
    assert set(tmp_path.iterdir()) == files_before
    assert not list(scratch.iterdir())

    destination = tmp_path / "not-restored"
    restored = command(
        tmp_path, "restore", "--archive", archive, "--destination", destination
    )
    assert restored.returncode == 2, restored.stderr
    assert restored.stderr.splitlines()[-1].endswith(f"error: {message}")
    assert "Traceback" not in restored.stderr
    assert not destination.exists()
    assert set(tmp_path.iterdir()) == files_before
    assert archive.read_bytes() == before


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
