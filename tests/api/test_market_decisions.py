import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import UTC, datetime, timedelta
from shutil import copyfile
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tests.api.factories import make_posting_details
from tracer.api.app import create_app
from tracer.settings.api_key_store import ApiKeyStore
from tracer.workspace_archive import WorkspaceArchiveError, export_workspace, restore_workspace


DECISIONS = "/market/decisions"
OBSERVATION = "/market/observation"
EXPECTED_FILE = "Tracer-Expected-Card-Edit-Workspace-File"
RECEIPT_FILE = "Tracer-Card-Edit-Workspace-File"


def client_for(path):
    credentials = Mock(spec=ApiKeyStore)
    for method in ("get", "save", "delete"):
        getattr(credentials, method).side_effect = AssertionError("Decisions must not access credentials")
    return TestClient(create_app(database_path=path, api_key_store=credentials))


def checked(response, status=200):
    assert response.status_code == status, response.text
    return response.json()


def scope_headers(client):
    data = checked(client.get("/posting/card-creation-workspace"))
    return {EXPECTED_FILE: data["workspace_file"]}


def ordinary_card(client, title, source):
    posting = make_posting_details().model_dump(mode="json")
    posting["identity"].update(
        position_title={"value": title, "origin": "source"},
        canonical_posting_url={"value": source, "origin": "source"},
        source={"excerpts": [], "source_urls": [source]},
        published_on=None,
    )
    imported = checked(client.post("/posting/import", json={"kind": "url", "url": source}), 201)
    return checked(client.post("/posting/card", json={"import_key": imported["import_key"], "posting": posting}), 201)


def assessment(client, card):
    endpoint = f"/matching/card/{card['card_key']}"
    current = checked(client.get(endpoint))
    return checked(client.post(endpoint + "/evaluate", json={
        "expected_inputs": current["current_inputs"]["fingerprint"],
    }))["match"]


def ref(match):
    return {field: match[field] for field in ("card_key", "match_id", "revision")}


def save_goal(client, expected_revision=0):
    return checked(client.put("/goal", json={
        "expected_revision": expected_revision, "objective": f"Synthetic confirmed goal {expected_revision + 1}",
    }))


def prepare(client, first=None):
    checked(client.put("/profile", json={"expected_revision": 0, "evidence": [{
        "kind": "skill", "label": "Synthetic route planning",
    }]}))
    save_goal(client)
    left = first or ordinary_card(client, "First Berlin role", "https://example.test/jobs/first")
    right = ordinary_card(client, "Second Berlin role", "https://example.test/jobs/second")
    left_match, right_match = assessment(client, left), assessment(client, right)
    return {
        "decision_id": str(uuid4()), "reference": ref(left_match), "related": ref(right_match),
        "chosen_side": "related", "action": "follow_up", "reason": "The second job confirms the preferred scope.",
        "revisit_on": "2026-12-04",
    }


def sqlite_records(path):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as connection:
        tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
        return {
            table: [json.loads(row[0]) for row in connection.execute(f"SELECT payload_json FROM {table}")]
            if table in tables else []
            for table in ("market_saved_decisions", "home_tasks", "home_applications")
        }


def test_saved_decision_has_exact_assessments_and_one_task_through_retry_goal_change_and_restore(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    archive = tmp_path / "decision.tracer-workspace"
    restored = tmp_path / "restored"
    with client_for(database) as client:
        headers = scope_headers(client)
        assert checked(client.get(DECISIONS, headers=headers)) == {"items": []}
        request = prepare(client)
        path = f"{DECISIONS}/{request['decision_id']}"
        absent = client.get(path, headers=headers)
        assert checked(absent, 404) == {"detail": {"code": "market.decision_not_found"}}
        assert absent.headers[RECEIPT_FILE] == headers[EXPECTED_FILE]
        assert absent.headers["cache-control"] == "no-store"
        assert client.get(DECISIONS).status_code == 422
        assert client.post(DECISIONS, json=request).status_code == 422
        with ThreadPoolExecutor(max_workers=2) as pool:
            receipts = list(pool.map(lambda _: client.post(DECISIONS, json=request, headers=headers), range(2)))
        saved = checked(receipts[0], 201)
        assert all(checked(item, 201) == saved for item in receipts)
        assert saved["basis"] == {"profile_revision": 1, "goal_revision": 1, "rule_revision": "local-review-v1"}
        assert ref(saved["reference"]) == request["reference"] and ref(saved["related"]) == request["related"]
        assert saved["reference"]["title"] == "First Berlin role" and saved["related"]["title"] == "Second Berlin role"
        assert saved["source"] == {
            "kind": "card", "source_urls": ["https://example.test/jobs/second"], "published_on": None,
            "observed_on": None, "publisher": None, "publisher_url": None, "file_sha256": None, "posting_id": None,
        }
        assert saved["task"] == {
            "task_id": request["decision_id"], "title": "Follow up on Second Berlin role",
            "due_on": request["revisit_on"], "created_at": saved["captured_at"], "completed_at": None,
        }
        assert receipts[0].headers[RECEIPT_FILE] == headers[EXPECTED_FILE]
        assert sqlite_records(database) == {"market_saved_decisions": [saved], "home_tasks": [saved["task"]],
                                             "home_applications": []}
        due = datetime.fromisoformat(request["revisit_on"]).replace(tzinfo=UTC)
        overview = checked(client.get("/home/overview", params={
            "today": request["revisit_on"], "day_start": due.isoformat(), "day_end": (due + timedelta(days=1)).isoformat(),
            "upcoming_end": (due + timedelta(days=14)).isoformat(), "interviews_end": (due + timedelta(days=7)).isoformat(),
        }, headers=headers))
        assert overview["today"]["tasks"] == [saved["task"]]

        assert save_goal(client, 1)["revision"] == 2
        before = database.read_bytes()
        assert checked(client.post(DECISIONS, json=request, headers=headers), 201) == saved
        retry_wrong = {**request, "reason": "Different reason"}
        assert checked(client.post(DECISIONS, json=retry_wrong, headers=headers), 409) == {
            "detail": {"code": "market.decision_id_conflict"},
        }
        stale = {**request, "decision_id": str(uuid4())}
        assert checked(client.post(DECISIONS, json=stale, headers=headers), 409) == {
            "detail": {"code": "market.decision_inputs_changed"},
        }
        assert checked(client.get(path, headers=headers)) == saved
        assert checked(client.get(DECISIONS, headers=headers)) == {"items": [saved]}
        assert database.read_bytes() == before
        newer_match = assessment(client, {"card_key": request["related"]["card_key"]})
        assert newer_match["inputs"]["goal_revision"] == 2
        assert newer_match["match_id"] != saved["related"]["match_id"]
        assert checked(client.get(path, headers=headers)) == saved
        completed = checked(client.post(f"/home/tasks/{request['decision_id']}/complete"))
        assert completed["completed_at"]
        assert checked(client.get(path, headers=headers)) == saved

    export_workspace(database, archive)
    restore_workspace(archive, restored)
    with client_for(restored / "tracer.sqlite3") as client:
        restored_headers = scope_headers(client)
        assert restored_headers != headers
        assert client.get(path, headers=headers).status_code == 409
        assert checked(client.get(path, headers=restored_headers)) == saved
        assert sqlite_records(restored / "tracer.sqlite3")["home_tasks"] == [completed]


def test_decision_refuses_same_key_copy_and_rolls_back_an_unwritten_receipt(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    original = tmp_path / "original.sqlite3"
    copy = tmp_path / "copy.sqlite3"
    with client_for(database) as running:
        request = prepare(running)
        headers = scope_headers(running)
        before = database.read_bytes()
        copyfile(database, copy)
        database.rename(original)
        copy.rename(database)
        try:
            with client_for(database) as restarted:
                for client in (running, restarted):
                    for response in (
                        client.get(DECISIONS, headers=headers),
                        client.get(f"{DECISIONS}/{request['decision_id']}", headers=headers),
                        client.post(DECISIONS, json=request, headers=headers),
                    ):
                        assert checked(response, 409) == {"detail": {"code": "market.decision_workspace_changed"}}
                        assert RECEIPT_FILE not in response.headers
            assert database.read_bytes() == original.read_bytes() == before
        finally:
            database.rename(copy)
            original.rename(database)

        saved = checked(running.post(DECISIONS, json=request, headers=headers), 201)
        assert copy.read_bytes() == before
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute("""
                CREATE TRIGGER ignore_decision BEFORE INSERT ON market_saved_decisions
                BEGIN SELECT RAISE(IGNORE); END
                """)
        original_after = database.read_bytes()
        unsaved = running.post(DECISIONS, json={**request, "decision_id": str(uuid4())}, headers=headers)
        assert checked(unsaved, 503) == {"detail": {"code": "market.storage_unavailable"}}
        assert database.read_bytes() == original_after
        assert sqlite_records(database) == {"market_saved_decisions": [saved], "home_tasks": [saved["task"]],
                                             "home_applications": []}


def test_decision_keeps_dated_observation_and_later_choice_after_batch_replacement(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with client_for(database) as client:
        job = {"source_posting_id": "synthetic-berlin", "title": "Observed Berlin role", "role": "Transport",
               "source_url": "https://example.test/employer/one", "source_record_url": "https://example.test/source/one",
               "published_on": "2024-02-05"}
        batch = {
            "schema_version": 1, "observed_on": "2024-02-12",
            "source": {"name": "Synthetic Berlin bulletin", "url": "https://example.test/bulletin",
                       "reuse_basis": "user-provided"},
            "cohort": {"label": "Transport", "method_version": "1", "country_code": "DE"},
            "previous": {"start_on": "2024-01-15", "end_before": "2024-01-29", "complete": True},
            "current": {"start_on": "2024-01-29", "end_before": "2024-02-12", "complete": True},
            "jobs": [job],
        }
        accepted = checked(client.put(OBSERVATION, json=batch))
        observed = {"file_sha256": accepted["file_sha256"], "posting_id": job["source_posting_id"]}
        draft = checked(client.get(OBSERVATION + "/card-draft", params=observed))
        imported = checked(client.post("/posting/import", json={"kind": "url", "url": draft["source_url"]}), 201)
        card = checked(client.post("/posting/card", json={
            "creation_id": str(uuid4()), "import_key": imported["import_key"],
            "observed_posting": observed, "posting": draft["draft"]["postings"][0]["details"],
        }), 201)
        request = {**prepare(client, card), "action": "later", "observation": observed}
        headers = scope_headers(client)
        before = database.read_bytes()
        assert checked(client.post(DECISIONS, json=request, headers=headers), 409) == {
            "detail": {"code": "market.decision_observation_changed"},
        }
        malformed = client.post(DECISIONS, json={**request, "reason": "\u200b"}, headers=headers)
        assert checked(malformed, 422) == {"detail": {"code": "market.invalid_decision"}}
        assert database.read_bytes() == before

        request.update(chosen_side="reference", reason="Wait for the next confirmed worksite observation.")
        saved = checked(client.post(DECISIONS, json=request, headers=headers), 201)
        assert saved["source"] == {
            "kind": "observation", "source_urls": [job["source_url"], job["source_record_url"]],
            "published_on": job["published_on"], "observed_on": batch["observed_on"],
            "publisher": batch["source"]["name"], "publisher_url": batch["source"]["url"],
            **observed,
        }
        assert saved["task"]["title"] == "Revisit Observed Berlin role"
        checked(client.put(OBSERVATION, json={**batch, "jobs": []}))
        newer = client.post(DECISIONS, json={**request, "decision_id": str(uuid4())}, headers=headers)
        assert checked(newer, 409) == {"detail": {"code": "market.decision_observation_changed"}}
        assert checked(client.get(f"{DECISIONS}/{request['decision_id']}", headers=headers)) == saved

    export_workspace(database, tmp_path / "valid-observation.tracer-workspace")
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute("UPDATE market_saved_decisions SET payload_json = json_set(payload_json, '$.source.publisher', 'wrong')")
    with pytest.raises(WorkspaceArchiveError, match="Market comparison decisions"):
        export_workspace(database, tmp_path / "invalid-source.tracer-workspace")
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute("UPDATE market_saved_decisions SET payload_json = ?", (json.dumps(saved),))
        connection.execute("DELETE FROM match_revisions WHERE match_id=?", (request["reference"]["match_id"],))
    with pytest.raises(WorkspaceArchiveError, match="Market comparison decisions"):
        export_workspace(database, tmp_path / "invalid.tracer-workspace")
