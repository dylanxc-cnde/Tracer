import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from unittest.mock import Mock
from uuid import uuid4

from fastapi.testclient import TestClient

from tracer.api.app import create_app
from tracer.settings.api_key_store import ApiKeyStore


def open_workspace(path):
    return TestClient(
        create_app(database_path=path, api_key_store=Mock(spec=ApiKeyStore))
    )


def create_event(client):
    body = {
        "event_id": str(uuid4()),
        "kind": "interview",
        "title": "Gespräch mit der Fachabteilung",
        "starts_at": "2030-06-10T08:00:00Z",
    }
    response = client.post("/home/events", json=body)
    assert response.status_code == 201, response.text
    assert response.json()["revision"] == 0
    return f"/home/events/{body['event_id']}", body, response.json()


def get_adjusted_activity(client):
    response = client.get(
        "/home/activity",
        params={
            "from": "2000-01-01T00:00:00Z",
            "to": "2100-01-01T00:00:00Z",
        },
    )
    assert response.status_code == 200, response.text
    return [
        event
        for event in response.json()["events"]
        if event["kind"] == "event_adjusted"
    ]


def test_legacy_event_retry_cannot_reactivate_a_cancelled_interview(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with open_workspace(database) as old, open_workspace(database) as new:
        path, _, original = create_event(old)
        legacy_retry = {
            "title": original["title"],
            "kind": "interview",
            "starts_at": "2030-06-11T08:00:00Z",
            "ends_at": None,
            "cancelled": False,
        }
        # Model a committed adjustment whose acknowledgement the old tab lost.
        original_change = {
            **legacy_retry, "expected_revision": 0, "adjustment_id": str(uuid4())
        }
        assert old.patch(path, json=original_change).status_code == 200
        cancelled = new.patch(
            path, json={"cancelled": True, "expected_revision": 1},
        )
        assert cancelled.status_code == 200
        assert old.get(path).json()["cancelled"] is True
        rejected = old.patch(path, json=legacy_retry)

    with open_workspace(database) as reopened:
        assert reopened.get(path).json() == cancelled.json()
        assert len(get_adjusted_activity(reopened)) == 2
        assert (rejected.status_code, rejected.json()) == (
            409, {"detail": "home.event_revision_required"},
        )
        receipt = reopened.get(f"{path}/adjustments/{original_change['adjustment_id']}")
        assert receipt.json()["starts_at"] == legacy_retry["starts_at"]
        assert receipt.json()["cancelled"] is False


def test_legacy_title_only_editor_cannot_restore_an_old_date(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with open_workspace(database) as old, open_workspace(database) as new:
        path, _, original = create_event(old)
        moved = new.patch(path, json={
            "starts_at": "2030-06-12T08:00:00Z", "expected_revision": 0,
        })
        assert moved.status_code == 200
        rejected = old.patch(path, json={
            "title": "Synthetischer neuer Titel", "kind": "interview",
            "starts_at": original["starts_at"], "ends_at": None, "cancelled": False,
        })

    with open_workspace(database) as reopened:
        assert reopened.get(path).json() == moved.json()
        assert len(get_adjusted_activity(reopened)) == 1
        assert (rejected.status_code, rejected.json()) == (
            409, {"detail": "home.event_revision_required"},
        )


def test_stale_event_update_cannot_overwrite_a_confirmed_change(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with open_workspace(database) as first, open_workspace(database) as second:
        path, _, original = create_event(first)
        first_read, second_read = first.get(path), second.get(path)
        assert first_read.json() == second_read.json() == original
        first_change = {
            "expected_revision": first_read.json()["revision"],
            "adjustment_id": str(uuid4()),
            "title": "Neuer bestätigter Titel",
        }
        second_change = {
            "expected_revision": second_read.json()["revision"],
            "adjustment_id": str(uuid4()),
            "title": original["title"],
            "starts_at": "2030-06-12T10:00:00+02:00",
        }
        applied = first.patch(path, json=first_change)
        confirmed = {**original, "title": first_change["title"], "revision": 1}
        assert (applied.status_code, applied.json()) == (200, confirmed)
        stale = second.patch(path, json=second_change)
        assert (stale.status_code, stale.json()) == (
            409,
            {"detail": "home.event_revision_conflict"},
        )
        before = get_adjusted_activity(first)
        assert len(before) == 1
        assert second.get(path).json() == confirmed
        absent = second.get(f"{path}/adjustments/{second_change['adjustment_id']}")
        assert (absent.status_code, absent.json()) == (
            404,
            {"detail": "home.adjustment_not_found"},
        )
        assert get_adjusted_activity(first) == before


def test_event_adjustment_receipt_replays_after_later_update_and_restart(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with open_workspace(database) as client:
        path, creation, original = create_event(client)
        adjustment_id = str(uuid4())
        receipt_path = f"{path}/adjustments/{adjustment_id}"
        change = {
            "expected_revision": 0,
            "adjustment_id": adjustment_id,
            "starts_at": "2030-06-11T10:00:00+02:00",
            "ends_at": None,
        }
        absent = client.get(receipt_path)
        assert (absent.status_code, absent.json()) == (
            404,
            {"detail": "home.adjustment_not_found"},
        )
        assert client.patch(path, json=change).status_code == 200
        receipt = {**original, "starts_at": "2030-06-11T08:00:00Z", "revision": 1}
        later = client.patch(
            path,
            json={
                "expected_revision": 1,
                "adjustment_id": str(uuid4()),
                "title": "Spätere Änderung",
                "cancelled": True,
            },
        )
        latest = {
            **receipt,
            "title": "Spätere Änderung",
            "cancelled": True,
            "revision": 2,
        }
        assert (later.status_code, later.json()) == (200, latest)
        before = get_adjusted_activity(client)
        assert len(before) == 2

    with open_workspace(database) as reopened:
        assert reopened.get(receipt_path).json() == receipt
        assert reopened.get(path).json() == latest
        replay = reopened.patch(
            path, json={**change, "starts_at": "2030-06-11T08:00:00Z"}
        )
        assert (replay.status_code, replay.json()) == (200, receipt)
        conflict = reopened.patch(path, json={**change, "title": "Other operation"})
        assert (conflict.status_code, conflict.json()) == (
            409,
            {"detail": "home.id_conflict"},
        )
        no_op = {
            "expected_revision": 2,
            "adjustment_id": str(uuid4()),
            "cancelled": True,
        }
        assert reopened.patch(path, json=no_op).json() == latest
        assert (
            reopened.get(f"{path}/adjustments/{no_op['adjustment_id']}").json()
            == latest
        )
        assert reopened.get(path).json() == latest
        assert reopened.post("/home/events", json=creation).json() == latest
        assert get_adjusted_activity(reopened) == before
        another_path, _, _ = create_event(reopened)
        assert reopened.get(f"{another_path}/adjustments/{adjustment_id}").json() == {
            "detail": "home.adjustment_not_found",
        }


def test_exact_reads_leave_no_adjustment_table_and_legacy_event_starts_at_zero(
    tmp_path,
):
    database = tmp_path / "tracer.sqlite3"
    with open_workspace(database) as client:
        missing_path = f"/home/events/{uuid4()}"
        for path in (missing_path, f"{missing_path}/adjustments/{uuid4()}"):
            response = client.get(path)
            assert (response.status_code, response.json()) == (
                404,
                {"detail": "home.not_found"},
            )
        path, body, original = create_event(client)
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute(
                "UPDATE home_events SET payload_json=json_remove(payload_json, '$.revision') WHERE event_id=?",
                (body["event_id"],),
            )
        assert client.get(path).json() == original
        assert client.get(f"{path}/adjustments/{uuid4()}").status_code == 404
        unguarded = client.patch(path, json={"title": "Alte Aufrufweise"})
        assert (unguarded.status_code, unguarded.json()) == (
            409, {"detail": "home.event_revision_required"},
        )
        assert client.get(path).json() == original
        guarded = client.patch(path, json={"title": "Alte Aufrufweise", "expected_revision": 0})
        assert (guarded.status_code, guarded.json()) == (
            200,
            {**original, "title": "Alte Aufrufweise", "revision": 1},
        )
        assert (
            client.patch(path, json={"expected_revision": 1}).json() == guarded.json()
        )
        assert client.patch(path, json={"expected_revision": 0}).status_code == 409
        for invalid in (
            {"expected_revision": True},
            {"expected_revision": -1},
            {"adjustment_id": str(uuid4())},
        ):
            assert client.patch(path, json=invalid).status_code == 422
        with closing(sqlite3.connect(database)) as connection:
            assert (
                connection.execute(
                    "SELECT 1 FROM sqlite_master WHERE name='home_event_adjustments'",
                ).fetchone()
                is None
            )


def test_concurrent_guarded_event_updates_can_only_apply_one_revision(tmp_path):
    with open_workspace(tmp_path / "tracer.sqlite3") as client:
        path, _, _ = create_event(client)

        def update(title):
            return client.patch(
                path,
                json={
                    "title": title,
                    "expected_revision": 0,
                    "adjustment_id": str(uuid4()),
                },
            )

        with ThreadPoolExecutor(max_workers=2) as pool:
            accepted, rejected = sorted(
                pool.map(update, ("First editor", "Second editor")),
                key=lambda receipt: receipt.status_code,
            )
        assert accepted.status_code == 200, accepted.text
        assert accepted.json()["revision"] == 1
        assert (rejected.status_code, rejected.json()) == (
            409,
            {"detail": "home.event_revision_conflict"},
        )
        assert client.get(path).json() == accepted.json()
        assert len(get_adjusted_activity(client)) == 1
