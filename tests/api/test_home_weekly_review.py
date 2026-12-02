import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import date, datetime, timedelta
from shutil import copy2
from threading import Barrier
from unittest.mock import Mock
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from tracer.api.app import create_app
from tracer.settings.api_key_store import ApiKeyStore
from tracer.workspace_archive import WorkspaceArchiveError, export_workspace, restore_workspace, verify_workspace_archive

from tests.api.test_home_application_assessments import evaluate, save_card
from tests.api.test_market_tracking import CONDITIONS, FIRST, SECOND, TRACKING, accept, configure, posting, snapshot, start_tracking


PATH = "/home/weekly-review"
PROOF = "Tracer-Card-Edit-Workspace-File"
EXPECTED = "Tracer-Expected-Card-Edit-Workspace-File"
BERLIN = ZoneInfo("Europe/Berlin")
WEEK = date(2024, 10, 28)
UPDATED_CONDITIONS = {"region": "DE-HH", "role": "Werkstudent"}
THIRD_CONDITIONS = {"region": "DE-BE", "role": "Data Analytics"}


def check(response, status=200):
    assert response.status_code == status, response.text
    return response.json()


def proof(client):
    return {EXPECTED: check(client.get("/posting/card-creation-workspace"))["workspace_file"]}


def read_week(client, headers, week=WEEK):
    response = client.get(PATH, params={"week_start": week.isoformat()}, headers=headers)
    result = check(response)
    assert response.headers[PROOF] == headers[EXPECTED]
    assert response.headers["Cache-Control"] == "no-store"
    return result


def save_review(client, headers, request, week=WEEK):
    return client.post(PATH, params={"week_start": week.isoformat()}, headers=headers, json=request)


def make_request(tracking, **values):
    return {
        "operation_id": str(uuid4()), "expected_week_revision": 0, "note": "Confirm next observations.",
        "event_id": None, "expected_event_revision": None, "expected_reflection_revision": None,
        "expected_tracking_revision": tracking["settings"]["revision"],
        "expected_tracking_file_sha256": tracking["latest"]["file_sha256"],
        "conditions": UPDATED_CONDITIONS,
        **values,
    }


def open_workspace(path):
    credentials = Mock(spec=ApiKeyStore)
    for method in ("save", "get", "delete"):
        getattr(credentials, method).side_effect = AssertionError("Unexpected credential access")
    return TestClient(create_app(database_path=path, api_key_store=credentials))


def application(client, *, applied_on, attach_assessment=False):
    card_key = save_card(client)
    fields = {
        "application_id": str(uuid4()), "card_key": card_key, "applied_on": applied_on.isoformat(),
        "cv_version": "Saved CV revision", "cover_letter_version": "Saved cover letter revision",
        "cv_text": "Sensitive synthetic CV.", "cover_letter_text": "Sensitive synthetic letter.",
    }
    if attach_assessment:
        match = evaluate(client, f"/matching/card/{card_key}")
        fields["assessment"] = {"match_id": match["match_id"], "revision": match["revision"]}
    return check(client.post("/home/applications", json=fields), 201)


def interview(client, original, starts, text=None):
    event = check(client.post("/home/events", json={
        "event_id": str(uuid4()), "kind": "interview", "title": "Gleiches Gespräch", "starts_at": starts,
        "card_key": original["card_key"], "application_id": original["application_id"],
    }), 201)
    key = event["event_id"]
    reflection = f"/home/applications/{original['application_id']}/interviews/{key}/reflection"
    if text is not None:
        check(client.put(reflection, json={"text": text, "expected_revision": 0}))
    return event, reflection


def adjust(client, event, **changes):
    return check(client.patch(f"/home/events/{event['event_id']}", json={
        "expected_revision": event["revision"], "adjustment_id": str(uuid4()), **changes,
    }))


def assert_error(response, code, status=409):
    assert check(response, status) == {"detail": code}
    assert response.headers["Cache-Control"] == "no-store"


def test_weekly_review_uses_berlin_civil_week_and_read_has_no_writes(tmp_path):
    database = tmp_path / "work.sqlite3"
    with open_workspace(database) as client:
        headers = proof(client)
        for value in (None, "2024-10-27", "2024-2-05", "2024-02-31", "9999-12-06", "1729459200"):
            params = {} if value is None else {"week_start": value}
            assert_error(client.get(PATH, params=params, headers=headers), "home.invalid_request", 422)
        assert_error(client.get(PATH, params={"week_start": WEEK.isoformat()}), "home.invalid_request", 422)
        assert read_week(client, headers) == {
            "week_start": WEEK.isoformat(), "week_revision": 0, "interviews": [], "reviews": [], "tracking": None,
        }
        original = application(client, applied_on=date(2024, 10, 25))
        excluded, _ = interview(client, original, "2024-10-27T22:59:59Z", "Before Berlin Monday")
        included, _ = interview(client, original, "2024-10-27T23:00:00Z", "Monday reflection")
        cancelled, _ = interview(client, original, "2024-11-03T22:59:59Z", "Late Sunday reflection")
        cancelled = adjust(client, cancelled, cancelled=True)
        after, _ = interview(client, original, "2024-11-03T23:00:00Z", "After Berlin Sunday")
        blank, _ = interview(client, original, "2024-10-29T10:00:00Z", "  \n  ")
        response = client.delete(f"/posting/card/{original['card_key']}")
        assert response.status_code == 204
        before = database.read_bytes()
        view = read_week(client, headers)
        assert [item["event"] for item in view["interviews"]] == [included, cancelled]
        assert [item["reflection"]["text"] for item in view["interviews"]] == ["Monday reflection", "Late Sunday reflection"]
        assert {item["event"]["event_id"] for item in view["interviews"]}.isdisjoint(
            event["event_id"] for event in (excluded, after, blank)
        )
        assert all(item["application"]["card_key"] == original["card_key"] for item in view["interviews"])
        request = make_request({"settings": {"revision": 1}, "latest": {"file_sha256": "a" * 64}})
        assert_error(save_review(client, headers, request), "home.weekly_review_tracking_required")
        assert database.read_bytes() == before


def test_weekly_review_captures_reflection_and_exact_application_then_restores(tmp_path):
    database = tmp_path / "original" / "tracer.sqlite3"
    before_week = datetime.now(BERLIN).date()
    week = before_week - timedelta(days=before_week.weekday())
    with open_workspace(database) as client:
        headers = proof(client)
        original = application(client, applied_on=before_week, attach_assessment=True)
        event, reflection = interview(client, original, f"{week.isoformat()}T09:00:00+01:00", "  Exact saved reflection.\nTwo lines.  ")
        event = adjust(client, event, title="Historically rescheduled interview")
        observation, tracking = start_tracking(client, snapshot(FIRST))
        data = read_week(client, headers, week)
        feedback = data["interviews"][0]
        assert feedback["event"] == event
        assert feedback["application"] == {
            "application_id": original["application_id"], "card_key": original["card_key"],
            "applied_on": original["applied_on"], "cv_version": "Saved CV revision",
            "cover_letter_version": "Saved cover letter revision", "has_cv_text": True,
            "has_cover_letter_text": True, "assessment": original["assessment"],
        }
        assert feedback["reflection"] == {"text": "  Exact saved reflection.\nTwo lines.  ", "revision": 1}
        assert "Sensitive synthetic" not in json.dumps(data)
        request = make_request(
            tracking, event_id=event["event_id"], expected_event_revision=1, expected_reflection_revision=1,
            note="  Review Germany coverage.\nAdd Hamburg.  ",
        )
        response = save_review(client, headers, request, week)
        review = check(response)
        assert response.headers[PROOF] == headers[EXPECTED] and response.headers["Cache-Control"] == "no-store"
        assert review["revision"] == 1 and review["feedback"] == feedback
        assert review["previous_conditions"] == CONDITIONS and review["conditions"] == UPDATED_CONDITIONS
        assert review["tracking_revision"] == 2 and review["tracking_snapshot"] == tracking["latest"]
        assert review["note"] == "Review Germany coverage.\nAdd Hamburg."
        assert review["applies_from"] == datetime.fromisoformat(review["saved_at"]).astimezone(BERLIN).date().isoformat()
        assert check(client.get("/market/observation")) == observation
        settings = check(client.get(TRACKING))
        assert settings["settings"]["conditions"] == UPDATED_CONDITIONS
        assert settings["latest"] == tracking["latest"]
        assert settings["comparison"] is None
        accept(client, snapshot(SECOND,
            posting("hamburg", region="DE-HH", published_on="2024-02-05"),
            posting("berlin", region="DE-BE", published_on="2024-02-06"),
        ))
        assert [item["job"]["source_posting_id"] for item in check(client.get(TRACKING))["comparison"]["changes"]] == ["hamburg"]
        check(client.put(reflection, json={"text": "Changed independently", "expected_revision": 1}))
        adjust(client, event, cancelled=True)
        latest = read_week(client, headers, week)
        assert latest["interviews"][0]["reflection"]["revision"] == 2
        assert latest["interviews"][0]["event"]["cancelled"] is True
        assert latest["reviews"] == [review]
        repeated = save_review(client, headers, request, week)
        assert check(repeated) == review
        assert_error(save_review(client, headers, {**request, "note": "Other content"}, week), "home.weekly_review_id_conflict")
        second = check(save_review(client, headers, make_request(
            latest["tracking"], expected_week_revision=1,
        ), week))
        assert second["revision"] == 2 and second["feedback"] is None and second["tracking_revision"] == 2

    archive = tmp_path / "portable.tracer-workspace"
    export_workspace(database, archive)
    verify_workspace_archive(archive)
    restored = tmp_path / "restored"
    restore_workspace(archive, restored)
    with open_workspace(restored / database.name) as recovered:
        new_headers = proof(recovered)
        assert new_headers != headers
        stored = read_week(recovered, new_headers, week)
        assert stored["reviews"] == [second, review]
        assert stored["tracking"] == latest["tracking"]
        assert check(save_review(recovered, new_headers, request, week)) == review
        application_id = original["application_id"]
        materials = check(recovered.get(f"/home/applications/{application_id}/materials", headers=new_headers))
        assessment = check(recovered.get(f"/home/applications/{application_id}/assessment", headers=new_headers))
        assert materials["cv_text"] == "Sensitive synthetic CV."
        assert assessment["match_id"] == feedback["application"]["assessment"]["match_id"]
        assert assessment["revision"] == feedback["application"]["assessment"]["revision"]

    for record, field, changed in (
        ("application", "cv_version", "Unverified original application version"),
        ("event", "title", "Unverified historical interview title"),
        ("event", "starts_at", f"{week.isoformat()}T08:15:00Z"),
    ):
        with closing(sqlite3.connect(database)) as connection, connection:
            edited = json.loads(json.dumps(review))
            edited["feedback"][record][field] = changed
            connection.execute("UPDATE home_weekly_reviews SET payload_json=? WHERE revision=1", (json.dumps(edited),))
        with pytest.raises(WorkspaceArchiveError, match="weekly review"):
            export_workspace(database, tmp_path / "invalid-lineage.tracer-workspace")
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute("UPDATE home_weekly_reviews SET payload_json=? WHERE revision=1", (json.dumps(review),))
        removed = connection.execute(
            "DELETE FROM home_event_adjustments WHERE event_id=? AND json_extract(payload_json, '$.revision')=1",
            (event["event_id"],),
        )
        assert removed.rowcount == 1
    with pytest.raises(WorkspaceArchiveError, match="weekly review"):
        export_workspace(database, tmp_path / "missing-lineage.tracer-workspace")


def test_weekly_review_preserves_legacy_adjustment_without_a_receipt(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with open_workspace(database) as client:
        headers = proof(client)
        original = application(client, applied_on=date(2024, 10, 25))
        event, _ = interview(client, original, "2024-10-29T10:00:00Z", "Saved feedback from an older client")
        request = {"expected_revision": 0, "title": "Legacy reschedule"}
        adjusted = check(client.patch(f"/home/events/{event['event_id']}", json=request))
        assert adjusted["revision"] == 1
        _, tracking = start_tracking(client, snapshot(FIRST))
        review = check(save_review(client, headers, make_request(
            tracking, event_id=event["event_id"], expected_event_revision=1, expected_reflection_revision=1,
        )))
        assert review["feedback"]["event"] == adjusted
        assert adjust(client, adjusted, title="Newer reschedule")["revision"] == 2
    archive = tmp_path / "legacy-adjustment.tracer-workspace"
    export_workspace(database, archive)
    verify_workspace_archive(archive)


def test_weekly_review_rejects_stale_in_week_evidence_and_tracking_tip(tmp_path):
    database = tmp_path / "work.sqlite3"
    with open_workspace(database) as client:
        headers = proof(client)
        original = application(client, applied_on=date(2024, 10, 25))
        event, reflection = interview(client, original, "2024-10-29T10:00:00Z", "Original feedback")
        _, tracking = start_tracking(client, snapshot(FIRST))
        request = make_request(tracking, event_id=event["event_id"], expected_event_revision=0, expected_reflection_revision=1)
        assert_error(save_review(client, headers, {**request, "expected_event_revision": None}), "home.invalid_request", 422)
        assert_error(save_review(client, headers, {**request, "note": "\u200b"}), "home.invalid_request", 422)
        adjust(client, event, starts_at="2024-10-30T11:00:00Z")
        unchanged = database.read_bytes()
        assert_error(save_review(client, headers, request), "home.weekly_review_feedback_changed")
        assert database.read_bytes() == unchanged
        updated = {**request, "expected_event_revision": 1}
        check(client.put(reflection, json={"text": "Updated", "expected_revision": 1}))
        assert_error(save_review(client, headers, updated), "home.weekly_review_feedback_changed")
        updated["expected_reflection_revision"] = 2
        accept(client, snapshot(SECOND, posting("new", published_on="2024-02-05")))
        assert_error(save_review(client, headers, updated), "home.weekly_review_tracking_changed")
        view = read_week(client, headers)
        assert view["interviews"][0]["reflection"]["revision"] == 2
        assert view["tracking"]["settings"]["revision"] == tracking["settings"]["revision"]
        updated["expected_tracking_file_sha256"] = view["tracking"]["latest"]["file_sha256"]
        check(save_review(client, headers, updated))
        assert_error(save_review(client, headers, {**updated, "operation_id": str(uuid4())}), "home.weekly_review_revision_conflict")


def test_weekly_review_keeps_both_sqlite_files_unchanged_after_scope_swap(tmp_path):
    database = tmp_path / "active.sqlite3"
    original = tmp_path / "original.sqlite3"
    copy = tmp_path / "copy.sqlite3"
    with open_workspace(database) as client:
        headers = proof(client)
        _, tracking = start_tracking(client, snapshot(FIRST))
        request = make_request(tracking)
        copy2(database, copy)
        original_bytes, copy_bytes = database.read_bytes(), copy.read_bytes()
        database.rename(original)
        copy.rename(database)
        try:
            with open_workspace(database) as restarted:
                assert proof(restarted) != headers
                for app in (client, restarted):
                    assert_error(app.get(PATH, params={"week_start": WEEK.isoformat()}, headers=headers),
                                 "posting.card_edit_workspace_changed")
                    assert_error(save_review(app, headers, request), "posting.card_edit_workspace_changed")
            assert original.read_bytes() == original_bytes
            assert database.read_bytes() == copy_bytes
        finally:
            database.rename(copy)
            original.rename(database)
        assert read_week(client, headers)["week_revision"] == 0
        check(save_review(client, headers, request))


def test_weekly_review_has_one_committed_winner_and_rolls_back_failed_save(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with open_workspace(database) as client:
        headers = proof(client)
        start_tracking(client, snapshot(FIRST))
        tracking = check(configure(client, 1, state="paused"))
        barrier = Barrier(2)

        def submit(conditions):
            request = make_request(tracking, conditions=conditions)
            barrier.wait(timeout=5)
            return save_review(client, headers, request)

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(submit, (UPDATED_CONDITIONS, THIRD_CONDITIONS)))
        assert sorted(response.status_code for response in outcomes) == [200, 409]
        saved = next(response.json() for response in outcomes if response.status_code == 200)
        assert_error(next(response for response in outcomes if response.status_code == 409), "home.weekly_review_revision_conflict")
        view = read_week(client, headers)
        assert view["reviews"] == [saved]
        assert view["tracking"]["settings"]["conditions"] == saved["conditions"]
        assert view["tracking"]["settings"]["state"] == "paused"

        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute("""
                CREATE TRIGGER suppress_weekly_receipt BEFORE INSERT ON home_weekly_reviews
                BEGIN SELECT RAISE(IGNORE); END
            """)
        request = make_request(view["tracking"], expected_week_revision=1, conditions=CONDITIONS)
        unchanged = database.read_bytes()
        assert_error(save_review(client, headers, request), "home.storage_unavailable", 503)
        assert database.read_bytes() == unchanged
        assert read_week(client, headers) == view
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute("DROP TRIGGER suppress_weekly_receipt")
        check(save_review(client, headers, request))

        with closing(sqlite3.connect(database)) as connection, connection:
            payload = connection.execute("SELECT payload_json FROM home_weekly_reviews WHERE revision=1").fetchone()[0]
            edited = json.loads(payload)
            edited["note"] = "Unverified review"
            connection.execute("UPDATE home_weekly_reviews SET payload_json=? WHERE revision=1", (json.dumps(edited),))
        with pytest.raises(WorkspaceArchiveError, match="weekly review"):
            export_workspace(database, tmp_path / "invalid.tracer-workspace")


@pytest.mark.parametrize("mutation", [
    "settings_json=json_set(settings_json, '$.conditions.role', 'Unconfirmed role')",
    "latest_json=json_set(latest_json, '$.observed_on', '2024-01-30')",
])
def test_weekly_review_rolls_back_when_final_tracking_differs_from_receipt(tmp_path, mutation):
    database = tmp_path / "tracer.sqlite3"
    with open_workspace(database) as client:
        headers = proof(client)
        _, tracking = start_tracking(client, snapshot(FIRST))
        check(save_review(client, headers, make_request(tracking)))
        before = read_week(client, headers)
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute(f"""
                CREATE TRIGGER rewrite_weekly_tracking AFTER INSERT ON home_weekly_reviews
                BEGIN UPDATE market_observation_tracking SET {mutation}; END
            """)
        original_bytes = database.read_bytes()
        request = make_request(before["tracking"], expected_week_revision=1, conditions=THIRD_CONDITIONS)
        assert_error(save_review(client, headers, request), "home.storage_unavailable", 503)
        assert database.read_bytes() == original_bytes
        assert read_week(client, headers) == before
