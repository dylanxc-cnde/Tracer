import json
import sqlite3
from contextlib import closing
from datetime import datetime
from unittest.mock import Mock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tracer.api.app import create_app
from tracer.settings.api_key_store import ApiKeyStore

from tests.api.factories import make_posting_details


@pytest.fixture
def workspace(tmp_path):
    database_path = tmp_path / "tracer.sqlite3"
    credentials = Mock(spec=ApiKeyStore)
    with TestClient(
        create_app(database_path=database_path, api_key_store=credentials)
    ) as client:
        yield client, database_path
    assert credentials.mock_calls == []


def save_card(client, eligibility="Nur für immatrikulierte Studierende"):
    imported = client.post(
        "/posting/import", json={"kind": "text", "text": "Synthetic vacancy"}
    )
    assert imported.status_code == 201, imported.text
    posting = make_posting_details().model_dump(mode="json")
    posting["classification"]["eligibility"] = {
        "origin": "source",
        "value": eligibility,
    }
    response = client.post(
        "/posting/card",
        json={"import_key": imported.json()["import_key"], "posting": posting},
    )
    assert response.status_code == 201, response.text
    return response.json()["card_key"]


def evaluate(client, matching_path):
    current = client.get(matching_path)
    assert current.status_code == 200, current.text
    evaluated = client.post(
        f"{matching_path}/evaluate",
        json={"expected_inputs": current.json()["current_inputs"]["fingerprint"]},
    )
    assert evaluated.status_code == 200, evaluated.text
    return evaluated.json()["match"]


def application_request(card_key):
    return {
        "application_id": str(uuid4()),
        "card_key": card_key,
        "applied_on": "2030-06-05",
        "cv_version": "Lebenslauf 2026",
        "cover_letter_version": "Anschreiben Mobilitätsplanung",
    }


@pytest.fixture(autouse=True)
def matching_clock(monkeypatch):
    class MatchClock:
        instant = datetime.fromisoformat("2026-11-29T22:58:00+00:00")

        @classmethod
        def now(cls, timezone):
            return cls.instant.astimezone(timezone)

    monkeypatch.setattr("tracer.matching.service.datetime", MatchClock)
    return MatchClock


def test_application_rejects_later_revision_and_allows_matching_older_same_day(
    workspace, matching_clock,
):
    client, database_path = workspace
    card_key = save_card(client)
    matching_path = f"/matching/card/{card_key}"
    original = evaluate(client, matching_path)
    match_id = original["match_id"]
    target_id = original["groups"][0]["targets"][0]["target_id"]
    matching_clock.instant = datetime.fromisoformat("2026-11-29T23:05:00+00:00")
    latest = client.put(
        f"{matching_path}/{match_id}/judgment/{target_id}",
        json={
            "expected_inputs": original["inputs"]["fingerprint"],
            "expected_revision": 1,
            "status": "not_applicable",
            "reason": "Betrifft diese Bewerbung nicht",
        },
    )
    assert latest.status_code == 200, latest.text
    assert latest.json()["match"]["revision"] == 2
    assert latest.json()["match"]["created_at"] == original["created_at"]
    assert latest.json()["match"]["updated_at"] == "2026-11-29T23:05:00Z"

    application = application_request(card_key)
    before = database_path.read_bytes()
    for applied_on, revision in (("2026-08-22", 1), ("2026-11-29", 2)):
        rejected = client.post("/home/applications", json={
            **application, "applied_on": applied_on,
            "assessment": {"match_id": match_id, "revision": revision},
        })
        assert (rejected.status_code, rejected.json()) == (
            409, {"detail": "home.assessment_after_application"},
        )
    assert database_path.read_bytes() == before

    reference = {"match_id": match_id, "revision": 1}
    selected = client.post("/home/applications", json={
        **application, "applied_on": "2026-11-29", "assessment": reference,
    })
    assert selected.status_code == 201, selected.text
    assert selected.json()["assessment"] == reference
    snapshot = client.get(f"/home/applications/{application['application_id']}/assessment")
    assert snapshot.status_code == 200, snapshot.text
    assert snapshot.json() == original

    unlinked_card = save_card(client)
    earlier = {**application_request(unlinked_card), "applied_on": "2026-08-22"}
    no_assessment = client.post("/home/applications", json=earlier)
    assert no_assessment.status_code == 201, no_assessment.text
    assert "assessment" not in no_assessment.json()


def test_existing_out_of_order_assessment_remains_readable_and_replayable(workspace):
    client, database_path = workspace
    card_key = save_card(client)
    original = evaluate(client, f"/matching/card/{card_key}")
    reference = {"match_id": original["match_id"], "revision": original["revision"]}
    application = {**application_request(card_key), "assessment": reference}
    saved = client.post("/home/applications", json=application)
    assert saved.status_code == 201, saved.text

    earlier = {**application, "applied_on": "2026-08-22"}
    saved_earlier = {**saved.json(), "applied_on": earlier["applied_on"]}
    with closing(sqlite3.connect(database_path)) as connection, connection:
        rows = connection.execute(
            "SELECT request_json, payload_json FROM home_applications WHERE application_id=?",
            (application["application_id"],),
        ).fetchone()
        # Change just the stored date to simulate a pre-guard receipt.
        request_json, payload_json = (
            value.replace('"applied_on":"2030-06-05"', '"applied_on":"2026-08-22"')
            for value in rows
        )
        connection.execute(
            "UPDATE home_applications SET request_json=?, payload_json=? WHERE application_id=?",
            (request_json, payload_json, application["application_id"]),
        )
    before = database_path.read_bytes()
    replay = client.post("/home/applications", json=earlier)
    assert (replay.status_code, replay.json()) == (201, saved_earlier)
    snapshot = client.get(f"/home/applications/{application['application_id']}/assessment")
    assert (snapshot.status_code, snapshot.json()) == (200, original)
    assert database_path.read_bytes() == before


def test_assessment_without_saved_time_offset_cannot_be_newly_attached(workspace):
    client, database_path = workspace
    card_key = save_card(client)
    match = evaluate(client, f"/matching/card/{card_key}")
    match["updated_at"] = "2026-11-29T22:58:00"
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute(
            "UPDATE match_revisions SET payload_json=? WHERE match_id=? AND revision=?",
            (json.dumps(match), match["match_id"], match["revision"]),
        )

    before = database_path.read_bytes()
    application = application_request(card_key)
    rejected = client.post("/home/applications", json={
        **application,
        "assessment": {"match_id": match["match_id"], "revision": match["revision"]},
    })
    assert (rejected.status_code, rejected.json()) == (
        409, {"detail": "home.assessment_unavailable"},
    )
    assert database_path.read_bytes() == before
    assert client.post("/home/applications", json=application).status_code == 201


@pytest.mark.parametrize("blank", ["", "  "])
def test_empty_eligibility_is_unknown_in_a_new_assessment(workspace, blank):
    client, _ = workspace
    card_key = save_card(client, eligibility=blank)
    match = evaluate(client, f"/matching/card/{card_key}")
    eligibility = next(group for group in match["groups"] if group["dimension"] == "qualification")
    assert len(eligibility["targets"]) == 1
    target = eligibility["targets"][0]
    assert target["label"] == "Eligibility not stated"
    assert target["posting_available"] is False
    assert match["posting_snapshot"]["classification"]["eligibility"]["value"] == blank
    judgment = next(item for item in match["judgments"] if item["target_id"] == target["target_id"])
    assert judgment["status"] == "unknown"
    assert judgment["evidence"] == []


def test_legacy_empty_eligibility_snapshot_keeps_its_exact_history(workspace):
    client, database_path = workspace
    card_key = save_card(client, eligibility="")
    matching_path = f"/matching/card/{card_key}"
    legacy = evaluate(client, matching_path)
    eligibility = next(group for group in legacy["groups"] if group["dimension"] == "qualification")
    eligibility["targets"][0]["label"] = ""
    with closing(sqlite3.connect(database_path)) as connection, connection:
        connection.execute(
            "UPDATE match_revisions SET payload_json=? WHERE match_id=? AND revision=?",
            (json.dumps(legacy), legacy["match_id"], legacy["revision"]),
        )
    reference = {"match_id": legacy["match_id"], "revision": legacy["revision"]}
    application = {**application_request(card_key), "assessment": reference}
    saved = client.post("/home/applications", json=application)
    assert saved.status_code == 201, saved.text

    before = database_path.read_bytes()
    history = client.get(f"{matching_path}/history", params={"include_revisions": True})
    assert history.status_code == 200, history.text
    assert [entry["match"] for entry in history.json()] == [legacy]
    snapshot = client.get(f"/home/applications/{application['application_id']}/assessment")
    assert (snapshot.status_code, snapshot.json()) == (200, legacy)
    assert database_path.read_bytes() == before


def test_application_reads_the_chosen_revision_after_new_evaluation_and_card_deletion(
    workspace,
):
    client, database_path = workspace
    card_key = save_card(client)
    matching_path = f"/matching/card/{card_key}"
    selected = evaluate(client, matching_path)
    target_id = selected["groups"][0]["targets"][0]["target_id"]
    mid = selected["match_id"]
    revised = client.put(
        f"{matching_path}/{mid}/judgment/{target_id}",
        json={
            "expected_inputs": selected["inputs"]["fingerprint"],
            "expected_revision": 1,
            "status": "not_applicable",
            "reason": "Nicht auf diese Bewerbung anwendbar",
        },
    )
    assert revised.status_code == 200, revised.text
    assert revised.json()["match"]["revision"] == 2

    goal = client.put(
        "/goal",
        json={
            "expected_revision": 0,
            "objective": "Mobilitätsplanung",
            "constraints": [],
        },
    )
    assert goal.status_code == 200, goal.text
    assert client.get(matching_path).json()["stale_reasons"] == ["goal"]
    replacement = evaluate(client, matching_path)
    assert replacement["version"] == 2
    assert replacement["match_id"] != mid
    history = client.get(f"{matching_path}/history")
    all_revisions = client.get(
        f"{matching_path}/history", params={"include_revisions": True}
    )
    assert history.status_code == all_revisions.status_code == 200
    assert [entry["match"] for entry in history.json()] == [
        replacement,
        revised.json()["match"],
    ]
    assert [entry["match"] for entry in all_revisions.json()] == [
        replacement,
        revised.json()["match"],
        selected,
    ]

    assessment = {"match_id": mid, "revision": 1}
    request = {**application_request(card_key), "assessment": assessment}
    saved = client.post("/home/applications", json=request)
    assert saved.status_code == 201, saved.text
    assert saved.json()["assessment"] == assessment
    assert saved.json()["cv_version"] == request["cv_version"]
    assert saved.json()["cover_letter_version"] == request["cover_letter_version"]
    path = f"/home/applications/{request['application_id']}"

    before_read = database_path.read_bytes()
    exact = client.get(f"{path}/assessment")
    assert exact.status_code == 200, exact.text
    assert exact.json() == selected
    assert database_path.read_bytes() == before_read

    status = client.patch(path, json={"status": "interviewing"})
    assert status.status_code == 200, status.text
    assert status.json()["assessment"] == assessment
    assert client.post("/home/applications", json=request).json() == status.json()
    changed_reference = client.post(
        "/home/applications",
        json={**request, "assessment": {"match_id": mid, "revision": 2}},
    )
    assert changed_reference.status_code == 409
    assert changed_reference.json() == {"detail": "home.id_conflict"}
    assert client.delete(f"/posting/card/{card_key}").status_code == 204
    assert client.get(f"{path}/assessment").json() == selected
    assert client.post("/home/applications", json=request).json() == status.json()

    overview = client.get(
        "/home/overview",
        params={
            "today": "2030-06-05",
            "day_start": "2030-06-05T00:00:00Z",
            "day_end": "2030-06-06T00:00:00Z",
            "upcoming_end": "2030-06-19T00:00:00Z",
            "interviews_end": "2030-06-12T00:00:00Z",
        },
    )
    assert overview.status_code == 200, overview.text
    assert overview.json()["applications"] == [
        {"record": status.json(), "card_missing": True, "card_title": None}
    ]

    activity_params = {
        "from": "2000-01-01T00:00:00Z",
        "to": "2100-01-01T00:00:00Z",
        "include_application_statuses": True,
    }
    activity = client.get("/home/activity", params=activity_params)
    assert activity.status_code == 200, activity.text
    recorded = next(
        event
        for event in activity.json()["events"]
        if event["kind"] == "application_recorded"
    )
    recorded_status, changed_status = activity.json()["application_statuses"]
    assert recorded_status == {
        "event_id": recorded["event_id"],
        "application_id": request["application_id"],
        "applied_on": request["applied_on"],
        "status": "applied",
        "cv_version": request["cv_version"],
        "cover_letter_version": request["cover_letter_version"],
        "assessment": assessment,
    }
    assert set(changed_status) == {"event_id", "status"}
    assert changed_status["status"] == "interviewing"
    with_origins = client.get(
        "/home/activity",
        params={**activity_params, "include_application_origins": True},
    )
    transition = next(
        event
        for event in activity.json()["events"]
        if event["kind"] == "application_status_changed"
    )
    assert (with_origins.status_code, with_origins.json()) == (
        200,
        {
            **activity.json(),
            "application_statuses": [
                recorded_status,
                {
                    **changed_status,
                    "transition_origin": {
                        "application_id": request["application_id"],
                        "transition_id": transition["subject_key"].split(":", 1)[1],
                    },
                },
            ],
        },
    )


def test_unavailable_reference_keeps_the_application_retryable(workspace):
    client, database_path = workspace
    missing = client.get(f"/home/applications/{uuid4()}/assessment")
    assert (missing.status_code, missing.json()) == (404, {"detail": "home.not_found"})
    card_key = save_card(client)
    another = save_card(client)
    match = evaluate(client, f"/matching/card/{card_key}")
    request = application_request(card_key)
    correct = {"match_id": match["match_id"], "revision": 1}
    before_rejections = database_path.read_bytes()
    for body in (
        {"card_key": another, "assessment": correct},
        {"assessment": {**correct, "match_id": str(uuid4())}},
        {"assessment": {**correct, "revision": 2}},
        {"assessment": {**correct, "revision": 2**63}},
    ):
        rejected = client.post("/home/applications", json={**request, **body})
        assert (rejected.status_code, rejected.json()) == (
            409,
            {"detail": "home.assessment_unavailable"},
        )
    for revision in (0, True, "1"):
        invalid = client.post(
            "/home/applications",
            json={**request, "assessment": {**correct, "revision": revision}},
        )
        assert (invalid.status_code, invalid.json()) == (
            422,
            {"detail": "home.invalid_request"},
        )
    assert database_path.read_bytes() == before_rejections
    retried = client.post("/home/applications", json={**request, "assessment": correct})
    assert retried.status_code == 201, retried.text


def test_legacy_omission_and_explicit_null_keep_the_exact_creation_receipt(workspace):
    client, database_path = workspace
    request = application_request(save_card(client))
    saved = client.post("/home/applications", json=request)
    assert saved.status_code == 201, saved.text
    assert "assessment" not in saved.json()
    before_replay = database_path.read_bytes()
    replay = client.post("/home/applications", json={**request, "assessment": None})
    assert replay.status_code == 201, replay.text
    assert replay.content == saved.content
    application_id = request["application_id"]
    no_snapshot = client.get(f"/home/applications/{application_id}/assessment")
    assert (no_snapshot.status_code, no_snapshot.json()) == (
        404,
        {"detail": "home.assessment_not_found"},
    )
    with closing(sqlite3.connect(database_path)) as connection:
        stored = connection.execute(
            "SELECT request_json, payload_json FROM home_applications WHERE application_id=?",
            (application_id,),
        ).fetchone()
        assert all('"assessment"' not in payload for payload in stored)
    assert database_path.read_bytes() == before_replay
