import json
import shutil
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import date, timedelta
from hashlib import sha256

import pytest
from fastapi.testclient import TestClient

from tracer.api.app import create_app
from tracer.workspace_archive import WorkspaceArchiveError, export_workspace, restore_workspace


OBSERVATION = "/market/observation"
TRACKING = f"{OBSERVATION}/tracking"
WORKSPACE_SAVE = f"{TRACKING}/workspace-save"
REVIEW = f"{TRACKING}/review"
EXPECTED_WORKSPACE = "Tracer-Expected-Card-Edit-Workspace-File"
WORKSPACE_RECEIPT = "Tracer-Card-Edit-Workspace-File"
FIRST = date(2024, 1, 29)
SECOND = date(2024, 2, 12)
THIRD = date(2024, 2, 26)
CONDITIONS = {"region": "DE-BE", "role": "Werkstudent"}
BERLIN = {
    "latitude": 52.52,
    "longitude": 13.41,
    "label": "Berlin",
    "region": "DE-BE",
    "precision": "city",
    "source_url": "https://example.test/locations/berlin",
}
HAMBURG = {
    "latitude": 53.55,
    "longitude": 10.00,
    "label": "Hamburg",
    "region": "DE-HH",
    "precision": "city",
    "source_url": "https://example.test/locations/hamburg",
}


def posting(identity, **fields):
    return {
        "source_posting_id": identity,
        "title": f"Werkstudent {identity}",
        "role": "Werkstudent",
        "source_url": f"https://example.test/jobs/{identity}",
        **fields,
    }


def snapshot(observed_on, *jobs, days=14, complete=True):
    duration = timedelta(days=days)
    middle = observed_on - duration
    return {
        "schema_version": 1,
        "observed_on": observed_on.isoformat(),
        "source": {
            "name": "Synthetic Jobs Bulletin",
            "url": "https://example.test/bulletin",
            "reuse_basis": "user-provided",
            "posting_id_namespace": "bulletin-stable-job-id",
        },
        "cohort": {
            "label": "German student jobs",
            "method_version": "1",
            "country_code": "DE",
        },
        "previous": {
            "start_on": (middle - duration).isoformat(),
            "end_before": middle.isoformat(),
            "complete": True,
        },
        "current": {
            "start_on": middle.isoformat(),
            "end_before": observed_on.isoformat(),
            "complete": complete,
        },
        "jobs": jobs,
    }


def accept(client, batch):
    response = client.put(OBSERVATION, json=batch)
    assert response.status_code == 200, response.text
    return response.json()


def configure(client, revision, *, state="active", conditions=CONDITIONS, **fields):
    return client.put(
        TRACKING,
        json={
            "expected_revision": revision,
            "state": state,
            "conditions": conditions,
            **fields,
        },
    )


def start_tracking(client, batch, *, conditions=CONDITIONS):
    accepted = accept(client, batch)
    response = configure(
        client, 0, conditions=conditions, baseline_file_sha256=accepted["file_sha256"]
    )
    assert response.status_code == 200, response.text
    return accepted, response.json()


def ref(snapshot):
    return {
        name: snapshot[name] for name in ("file_sha256", "observed_on", "imported_at")
    }


def change_ids(tracking):
    return [
        change["job"]["source_posting_id"]
        for change in tracking["comparison"]["changes"]
    ]


def test_tracking_review_reads_and_writes_against_the_same_batch(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with TestClient(create_app(database_path=database)) as first, TestClient(create_app(database_path=database)) as second:
        start_tracking(first, snapshot(FIRST, posting("berlin", region="DE-BE", work_mode="onsite")))
        previous = accept(first, snapshot(SECOND, posting("berlin", region="DE-BE", work_mode="hybrid")))
        scope = first.get("/posting/card-creation-workspace").json()["workspace_file"]
        headers = {EXPECTED_WORKSPACE: scope}
        review = first.get(REVIEW, headers=headers).json()
        assert review["tracking"] == first.get(TRACKING, headers=headers).json()
        assert review["tracking"]["latest"] == ref(previous)

        latest = accept(second, snapshot(THIRD, posting("berlin", region="DE-BE", work_mode="remote")))
        before = database.read_bytes()
        request = {
            "file_sha256": previous["file_sha256"], "posting_id": "berlin", "status": "handled",
            "expected_revision": 0, "expected_tracking_revision": review["settings"]["revision"],
            "expected_latest_file_sha256": previous["file_sha256"],
        }
        refused = first.put(REVIEW, json=request, headers=headers)
        assert (refused.status_code, refused.json()) == (
            409, {"detail": {"code": "market.tracking_review_batch_conflict"}},
        )
        assert database.read_bytes() == before
        refreshed = first.get(REVIEW, headers=headers).json()
        assert refreshed["tracking"] == second.get(TRACKING, headers=headers).json()
        assert refreshed["tracking"]["latest"] == ref(latest)
        assert refreshed["settings"] == review["settings"]
        assert [(item["snapshot"], item["status"]) for item in refreshed["items"]] == [
            (ref(latest), "pending"), (ref(previous), "pending"),
        ]
        saved = first.put(REVIEW, json={**request, "expected_latest_file_sha256": latest["file_sha256"]}, headers=headers)
        assert saved.status_code == 200
        assert saved.json() == {**review["items"][0], "status": "handled", "revision": 1}
        assert second.get(REVIEW, headers=headers).json()["items"][1] == saved.json()


def test_tracking_review_refuses_a_prior_settings_revision_in_the_same_file(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with TestClient(create_app(database_path=database)) as first, TestClient(create_app(database_path=database)) as second:
        conditions = {"region": "DE-BE", "role": "Werkstudent"}
        start_tracking(first, snapshot(FIRST, posting("kept", region="DE-BE", work_mode="onsite")))
        accepted = accept(first, snapshot(
            SECOND,
            posting("kept", region="DE-BE", work_mode="hybrid"),
            posting("outside", region="DE-HH", published_on="2024-02-08"),
        ))
        scope = first.get("/posting/card-creation-workspace").json()["workspace_file"]
        headers = {EXPECTED_WORKSPACE: scope}
        original = first.get(REVIEW, headers=headers).json()
        assert original["settings"]["revision"] == 1 and original["settings"]["conditions"] == conditions
        assert [item["change"]["job"]["source_posting_id"] for item in original["items"]] == ["kept"]

        request = {"file_sha256": accepted["file_sha256"], "posting_id": "kept", "status": "handled",
                   "expected_revision": 0, "expected_tracking_revision": original["settings"]["revision"]}
        handled = first.put(REVIEW, json=request, headers=headers)
        assert handled.status_code == 200 and handled.json()["revision"] == 1
        assert handled.json()["status"] == "handled"
        retained_draft = {**request, "status": "later", "expected_revision": 1}

        # The posting stays in scope when a second tab widens the saved region filter.
        widened = configure(second, 1, conditions={"region": None, "role": "Werkstudent"}).json()
        current = second.get(REVIEW, headers=headers).json()
        assert current["settings"] == widened["settings"] and current["settings"]["revision"] == 2
        assert current["items"][0] == handled.json()
        assert [item["change"]["job"]["source_posting_id"] for item in current["items"]] == ["kept", "outside"]
        before = database.read_bytes()
        refused = first.put(REVIEW, json=retained_draft, headers=headers)
        assert (refused.status_code, refused.json()) == (
            409, {"detail": {"code": "market.tracking_review_settings_conflict"}},
        )
        obsolete_client = {field: value for field, value in retained_draft.items() if field != "expected_tracking_revision"}
        invalid = first.put(REVIEW, json=obsolete_client, headers=headers)
        assert (invalid.status_code, invalid.json()) == (422, {"detail": {"code": "market.invalid_tracking_review"}})
        assert database.read_bytes() == before
        assert second.get(REVIEW, headers=headers).json() == current

        # The same conditions after a second edit still require a new settings receipt.
        restored = configure(second, 2, conditions=conditions).json()
        before = database.read_bytes()
        refused = first.put(REVIEW, json=retained_draft, headers=headers)
        assert (refused.status_code, refused.json()) == (
            409, {"detail": {"code": "market.tracking_review_settings_conflict"}},
        )
        assert WORKSPACE_RECEIPT not in refused.headers
        assert database.read_bytes() == before
        reloaded = first.get(REVIEW, headers=headers).json()
        assert reloaded == {"settings": restored["settings"], "tracking": restored, "items": [handled.json()]}
        saved = first.put(REVIEW, json={**retained_draft, "expected_tracking_revision": 3}, headers=headers)
        assert saved.status_code == 200 and saved.json() == {**handled.json(), "status": "later", "revision": 2}
        assert first.get(REVIEW, headers=headers).json() == {**reloaded, "items": [saved.json()]}


def test_tracking_review_lists_dated_versions_and_keeps_decisions_across_imports(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    conditions = {"region": "DE-BE", "role": "Werkstudent"}
    first = snapshot(
        FIRST,
        posting("changed", region="DE-BE", work_mode="onsite"),
        posting("repost", region="DE-BE", published_on="2024-01-20"),
        posting("unchanged", region="DE-BE", employer="Same employer"),
    )
    second = snapshot(
        SECOND,
        posting("changed", region="DE-BE", work_mode="hybrid"),
        posting("repost", region="DE-BE", published_on="2024-02-08"),
        posting("unchanged", region="DE-BE", employer="Same employer"),
        posting("new", region="DE-BE", published_on="2024-02-08"),
        posting("outside", region="DE-HH", published_on="2024-02-08"),
    )
    third = snapshot(
        THIRD,
        posting("changed", region="DE-BE", work_mode="remote"),
        posting("repost", region="DE-BE", published_on="2024-02-08"),
        posting("unchanged", region="DE-BE", employer="Same employer"),
        posting("new", region="DE-BE", published_on="2024-02-08"),
    )
    with TestClient(create_app(database_path=database)) as client:
        scope = client.get("/posting/card-creation-workspace").json()["workspace_file"]
        headers = {EXPECTED_WORKSPACE: scope}
        assert client.get(REVIEW).status_code == 422
        no_tracking = {"settings": None, "latest": None, "comparison": None}
        assert client.get(REVIEW, headers=headers).json() == {"items": [], "settings": None, "tracking": no_tracking}
        baseline, tracking = start_tracking(client, first, conditions=conditions)
        accepted = accept(client, second)
        initial = client.get(REVIEW, headers=headers)
        assert initial.status_code == 200 and initial.headers[WORKSPACE_RECEIPT] == scope
        assert initial.headers["Cache-Control"] == "no-store"
        assert initial.json()["settings"] == tracking["settings"]
        items = {item["change"]["job"]["source_posting_id"]: item for item in initial.json()["items"]}
        assert {key: item["change"]["kind"] for key, item in items.items()} == {
            "changed": "changed", "repost": "reposted", "new": "new",
        }
        assert items["changed"]["change"]["previous_evidence"]["work_mode"]["observation"] == ref(baseline)
        assert all(item["snapshot"] == ref(accepted) and item["status"] == "pending" and item["revision"] == 0
                   for item in items.values())

        for key, state in (("changed", "handled"), ("repost", "later")):
            request = {"file_sha256": accepted["file_sha256"], "posting_id": key, "status": state,
                       "expected_revision": 0, "expected_tracking_revision": 1}
            response = client.put(REVIEW, json=request, headers=headers)
            assert response.status_code == 200 and response.headers[WORKSPACE_RECEIPT] == scope
            assert response.json() == {**items[key], "status": state, "revision": 1}
            before = database.read_bytes()
            rejected = client.put(REVIEW, json={**request, "status": "pending"}, headers=headers)
            assert (rejected.status_code, rejected.json()) == (
                409, {"detail": {"code": "market.tracking_review_revision_conflict"}},
            )
            assert database.read_bytes() == before

        assert accept(client, second) == accepted
        latest = accept(client, third)
        assert accept(client, third) == latest
    with TestClient(create_app(database_path=database)) as client:
        output = client.get(REVIEW, headers=headers).json()["items"]
        assert [(item["snapshot"]["observed_on"], item["change"]["job"]["source_posting_id"], item["status"], item["revision"])
                for item in output] == [
            (THIRD.isoformat(), "changed", "pending", 0),
            (SECOND.isoformat(), "changed", "handled", 1),
            (SECOND.isoformat(), "new", "pending", 0),
            (SECOND.isoformat(), "repost", "later", 1),
        ]
        assert output[0]["change"]["previous_evidence"]["work_mode"]["observation"] == ref(accepted)
        assert configure(client, 1, conditions={"region": "DE-HH", "role": "Werkstudent"}).status_code == 200
        visible = client.get(REVIEW, headers=headers).json()["items"]
        assert [item["change"]["job"]["source_posting_id"] for item in visible] == ["outside"]
        before = database.read_bytes()
        hidden = client.put(REVIEW, json={
            "file_sha256": accepted["file_sha256"], "posting_id": "changed", "status": "pending", "expected_revision": 1,
            "expected_tracking_revision": 2,
        }, headers=headers)
        assert (hidden.status_code, hidden.json()) == (404, {"detail": {"code": "market.tracking_review_item_missing"}})
        assert database.read_bytes() == before
        restored = configure(client, 2, conditions=conditions)
        assert restored.status_code == 200
        assert client.get(REVIEW, headers=headers).json() == {
            "items": output, "settings": restored.json()["settings"], "tracking": restored.json(),
        }


@pytest.mark.parametrize("decide_before_import", [False, True], ids=["migrate-on-import", "migrate-on-decision"])
def test_tracking_review_preserves_a_legacy_comparison_without_writing_on_read(tmp_path, decide_before_import):
    database = tmp_path / "tracer.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        start_tracking(client, snapshot(FIRST, posting("changed", region="DE-BE", work_mode="onsite")))
        second = accept(client, snapshot(SECOND, posting("changed", region="DE-BE", work_mode="hybrid")))
        scope = client.get("/posting/card-creation-workspace").json()["workspace_file"]
        headers = {EXPECTED_WORKSPACE: scope}
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute("DROP TABLE market_observation_tracking_review")
        before = database.read_bytes()
        review = client.get(REVIEW, headers=headers).json()["items"]
        assert len(review) == 1 and review[0]["snapshot"] == ref(second)
        assert review[0]["status"] == "pending" and review[0]["revision"] == 0
        request = {"file_sha256": second["file_sha256"], "posting_id": "changed", "status": "later",
                   "expected_revision": 1, "expected_tracking_revision": 1}
        assert client.put(REVIEW, json=request, headers=headers).status_code == 409
        assert database.read_bytes() == before
        if decide_before_import:
            saved = client.put(REVIEW, json={**request, "expected_revision": 0}, headers=headers)
            assert saved.status_code == 200
            review[0] = {**review[0], "status": "later", "revision": 1}
            assert saved.json() == review[0]
        third = accept(client, snapshot(THIRD, posting("changed", region="DE-BE", work_mode="remote")))
        newer, retained = client.get(REVIEW, headers=headers).json()["items"]
        assert newer["snapshot"] == ref(third) and newer["status"] == "pending" and newer["revision"] == 0
        assert retained == review[0]


def test_tracking_review_checks_both_files_and_archive_readback(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    original = tmp_path / "original.sqlite3"
    replacement = tmp_path / "replacement.sqlite3"
    archive = tmp_path / "market.tracer-workspace"
    restored = tmp_path / "restored"
    with TestClient(create_app(database_path=database)) as client:
        start_tracking(client, snapshot(FIRST, posting("changed", region="DE-BE", work_mode="onsite")))
        second = accept(client, snapshot(SECOND, posting("changed", region="DE-BE", work_mode="hybrid")))
        scope = client.get("/posting/card-creation-workspace").json()["workspace_file"]
        headers = {EXPECTED_WORKSPACE: scope}
        request = {"file_sha256": second["file_sha256"], "posting_id": "changed", "status": "later",
                   "expected_revision": 0, "expected_tracking_revision": 1}
        assert client.put(REVIEW, json=request).status_code == 422
        invalid = client.put(REVIEW, json={**request, "status": "private input"}, headers=headers)
        assert (invalid.status_code, invalid.json()) == (422, {"detail": {"code": "market.invalid_tracking_review"}})
        before = database.read_bytes()
        shutil.copyfile(database, replacement)
        database.rename(original)
        replacement.rename(database)
        try:
            with TestClient(create_app(database_path=database)) as reopened:
                for active in (client, reopened):
                    for response in (active.get(REVIEW, headers=headers), active.put(REVIEW, json=request, headers=headers)):
                        assert (response.status_code, response.json()) == (409, {"detail": {"code": "market.tracking_workspace_changed"}})
                        assert response.headers["Cache-Control"] == "no-store"
                        assert WORKSPACE_RECEIPT not in response.headers
            assert database.read_bytes() == original.read_bytes() == before
        finally:
            database.rename(replacement)
            original.rename(database)
        saved = client.put(REVIEW, json=request, headers=headers)
        assert saved.status_code == 200
        assert saved.json()["revision"] == 1 and saved.json()["status"] == "later"
        assert replacement.read_bytes() == before

    export_workspace(database, archive)
    restore_workspace(archive, restored)
    with TestClient(create_app(database_path=restored / "tracer.sqlite3")) as client:
        other_scope = client.get("/posting/card-creation-workspace").json()["workspace_file"]
        assert other_scope != scope and client.get(REVIEW, headers=headers).status_code == 409
        readback = client.get(REVIEW, headers={EXPECTED_WORKSPACE: other_scope})
        assert readback.headers[WORKSPACE_RECEIPT] == other_scope
        tracking = client.get(TRACKING).json()
        assert readback.json() == {"items": [saved.json()], "settings": tracking["settings"], "tracking": tracking}
    with closing(sqlite3.connect(database)) as connection, connection:
        saved_change = connection.execute("SELECT change_json FROM market_observation_tracking_review").fetchone()[0]
    for tamper in (
        {"changed_fields": ["unexpected_field"]},
        {"changed_fields": ["title"]},
        {"prior_observation": saved.json()["snapshot"]},
    ):
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute("UPDATE market_observation_tracking_review SET change_json = ?", (
                json.dumps({**json.loads(saved_change), **tamper}),
            ))
        with pytest.raises(WorkspaceArchiveError, match="Market change reviews"):
            export_workspace(database, tmp_path / "invalid.tracer-workspace")
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute(
            "UPDATE market_observation_tracking_review SET posting_id = 'wrong-key', change_json = ?",
            (saved_change,),
        )
    with pytest.raises(WorkspaceArchiveError, match="Market change reviews"):
        export_workspace(database, tmp_path / "invalid.tracer-workspace")


@pytest.mark.parametrize(
    ("operation", "rejection"),
    [
        ("INSERT ON market_observation_tracking_review", "ABORT, 'Private storage detail'"),
        ("INSERT ON market_observation_tracking_review", "IGNORE"),
        ("UPDATE OF latest_json ON market_observation_tracking", "IGNORE"),
        ("UPDATE ON market_observation_tracked_postings", "IGNORE"),
    ],
)
def test_tracking_review_rolls_back_the_batch_on_storage_failure(tmp_path, operation, rejection):
    database = tmp_path / "tracer.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        start_tracking(client, snapshot(FIRST, posting("changed", region="DE-BE", work_mode="onsite")))
        second = accept(client, snapshot(SECOND, posting("changed", region="DE-BE", work_mode="hybrid")))
        scope = client.get("/posting/card-creation-workspace").json()["workspace_file"]
        headers = {EXPECTED_WORKSPACE: scope}
        review = client.get(REVIEW, headers=headers).json()
        tracking = client.get(TRACKING).json()
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute(f"""
                CREATE TRIGGER reject_tracking_step BEFORE {operation}
                BEGIN SELECT RAISE({rejection}); END
                """)
        before = database.read_bytes()
        rejected = client.put(
            OBSERVATION + "/workspace-import",
            json=snapshot(THIRD, posting("changed", region="DE-BE", work_mode="remote")),
            headers=headers, params={"expected_file_sha256": second["file_sha256"]},
        )
        assert (rejected.status_code, rejected.json()) == (503, {"detail": {"code": "market.storage_unavailable"}})
        assert WORKSPACE_RECEIPT not in rejected.headers
        assert database.read_bytes() == before
        assert client.get(OBSERVATION).json() == second
        assert client.get(TRACKING).json() == tracking
        assert client.get(REVIEW, headers=headers).json() == review


def test_tracking_starts_only_from_explicit_good_current_baseline_and_preserves_legacy(
    tmp_path,
):
    database = tmp_path / "tracer.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        empty = {"settings": None, "latest": None, "comparison": None}
        assert client.get(TRACKING).json() == empty
        assert (configure(client, 0).status_code, client.get(OBSERVATION).json()) == (
            422,
            None,
        )
        first = snapshot(FIRST)
        del first["source"]["posting_id_namespace"]
        legacy = accept(client, first)
        assert "posting_id_namespace" not in legacy["source"]
        assert accept(client, first) == legacy
        ineligible = configure(client, 0, baseline_file_sha256=legacy["file_sha256"])
        assert (ineligible.status_code, ineligible.json()) == (
            409,
            {"detail": {"code": "market.tracking_baseline_ineligible"}},
        )
        partial = accept(client, snapshot(SECOND, complete=False))
        ineligible = configure(client, 0, baseline_file_sha256=partial["file_sha256"])
        assert (ineligible.status_code, ineligible.json()) == (
            409,
            {"detail": {"code": "market.tracking_baseline_ineligible"}},
        )
        wrong = configure(client, 0, baseline_file_sha256=legacy["file_sha256"])
        assert (wrong.status_code, wrong.json()) == (
            409,
            {"detail": {"code": "market.tracking_baseline_conflict"}},
        )
        assert client.get(TRACKING).json() == empty
        with closing(sqlite3.connect(database)) as connection:
            assert (
                connection.execute(
                    "SELECT 1 FROM sqlite_master WHERE name LIKE 'market_observation_track%'",
                ).fetchone()
                is None
            )
        invalid = snapshot(FIRST)
        invalid["source"]["posting_id_namespace"] = "   "
        assert client.put(OBSERVATION, json=invalid).status_code == 422
        assert client.get(OBSERVATION).json() == partial
        accepted, ready = start_tracking(client, snapshot(FIRST))
        assert ready == {
            "settings": {
                "revision": 1,
                "state": "active",
                "conditions": CONDITIONS,
                "source": accepted["source"],
                "cohort": accepted["cohort"],
            },
            "latest": ref(accepted),
            "comparison": None,
        }
        assert configure(client, 1).json() == ready
        assert client.get(OBSERVATION).json() == accepted


def test_tracking_preserves_observation_record_links_in_prior_evidence_and_archive(
    tmp_path,
):
    database = tmp_path / "tracer.sqlite3"
    first_record = "https://example.test/bulletin/records/first"
    second_record = "https://example.test/bulletin/records/second"
    both = {"region": None, "role": None}
    first_batch = snapshot(
        FIRST,
        posting("changed", source_record_url=first_record, workplace=BERLIN),
        posting("record-only", source_record_url=first_record),
        posting("legacy", work_mode="onsite"),
    )
    second_batch = snapshot(
        SECOND,
        posting("changed", source_record_url=second_record, workplace=HAMBURG),
        posting("record-only", source_record_url=second_record),
        posting("legacy", work_mode="hybrid"),
    )
    with TestClient(create_app(database_path=database)) as client:
        first, _ = start_tracking(client, first_batch, conditions=both)
    with TestClient(create_app(database_path=database)) as reopened:
        assert reopened.get(OBSERVATION).json() == first
        second = accept(reopened, second_batch)
        tracking = reopened.get(TRACKING).json()
        assert change_ids(tracking) == ["changed", "legacy"]
        changed, legacy = tracking["comparison"]["changes"]
        assert changed["changed_fields"] == ["workplaces"]
        assert changed["job"]["source_url"] == "https://example.test/jobs/changed"
        assert changed["job"]["source_record_url"] == second_record
        assert changed["previous_evidence"]["workplaces"] == {
            "value": [BERLIN],
            "source_url": "https://example.test/jobs/changed",
            "source_record_url": first_record,
            "observation": ref(first),
        }
        assert legacy["previous_evidence"]["work_mode"] == {
            "value": "onsite",
            "source_url": "https://example.test/jobs/legacy",
            "observation": ref(first),
        }
    archive = tmp_path / "market.tracer-workspace"
    restored = tmp_path / "restored"
    export_workspace(database, archive)
    restore_workspace(archive, restored)
    with TestClient(create_app(database_path=restored / "tracer.sqlite3")) as reopened:
        assert reopened.get(OBSERVATION).json() == second
        assert reopened.get(TRACKING).json() == tracking


def test_cumulative_snapshots_classify_only_verified_source_changes_after_restart(
    tmp_path,
):
    database = tmp_path / "tracer.sqlite3"
    all_conditions = {"region": None, "role": None}
    first_jobs = [
        posting("changed", published_on="2024-01-22", region="DE-BE"),
        posting("reposted", published_on="2024-01-20"),
        posting("publication-corrected", published_on="2024-01-17"),
        posting("gap", published_on="2024-01-24"),
        posting(
            "linked", card_key="12fb8fd7-7de6-436a-ac61-489c899031e3", workplace=BERLIN
        ),
        posting("reordered", workplaces=[BERLIN, HAMBURG]),
        posting("move", workplace=BERLIN),
        posting("once-unknown"),
        posting("coverage", industry="Research"),
    ]
    second_jobs = [
        posting("changed", published_on="2024-01-22", region="DE-HH"),
        posting("reposted", published_on="2024-02-02"),
        posting("publication-corrected", published_on="2024-01-22"),
        posting("new", published_on="2024-02-05"),
        posting(
            "linked",
            card_key="f2bb2f5a-75b1-4490-8a37-a44ec3442a08",
            workplaces=[BERLIN],
        ),
        posting("reordered", workplaces=[HAMBURG, BERLIN]),
        posting("move", workplaces=[HAMBURG]),
        posting("once-unknown", published_on="2024-02-08"),
        posting("coverage"),
        posting("undated"),
        posting("unchanged-past", published_on="2024-01-12"),
        posting("after-observation", published_on="2024-02-13"),
    ]
    with TestClient(create_app(database_path=database)) as client:
        first, _ = start_tracking(
            client, snapshot(FIRST, *first_jobs), conditions=all_conditions
        )
        second_payload = snapshot(SECOND, *second_jobs)
        second = accept(client, second_payload)
        assert accept(client, second_payload) == second
        stored = client.get(TRACKING).json()
        comparison = stored["comparison"]
        assert (comparison["previous"], comparison["current"], stored["latest"]) == (
            ref(first),
            ref(second),
            ref(second),
        )
        changes = {
            change["job"]["source_posting_id"]: change
            for change in comparison["changes"]
        }
        assert {
            identity: (change["kind"], change["changed_fields"])
            for identity, change in changes.items()
        } == {
            "changed": ("changed", ["region"]),
            "reposted": ("reposted", ["published_on"]),
            "publication-corrected": ("changed", ["published_on"]),
            "new": ("new", []),
            "move": ("changed", ["workplaces"]),
        }
        assert changes["new"]["prior_observation"] is None
        assert changes["new"]["previous_published_on"] is None
        assert "previous_evidence" not in changes["new"]
        assert changes["reposted"]["prior_observation"] == ref(first)
        assert changes["reposted"]["previous_published_on"] == "2024-01-20"
        assert changes["reposted"]["job"]["published_on"] == "2024-02-02"
        assert stored["settings"]["conditions"] == all_conditions
    with TestClient(create_app(database_path=database)) as reopened:
        assert reopened.get(TRACKING).json() == stored
        third = accept(
            reopened, snapshot(THIRD, posting("gap", published_on="2024-02-15"))
        )
        next_result = reopened.get(TRACKING).json()
        next_comparison = next_result["comparison"]
        assert next_comparison["previous"] == ref(second)
        assert next_comparison["current"] == next_result["latest"] == ref(third)
        (returned,) = next_comparison["changes"]
        assert returned["job"]["source_posting_id"] == "gap"
        assert returned["kind"] == "reposted"
        assert returned["prior_observation"] == ref(first)
        assert returned["previous_published_on"] == "2024-01-24"


def test_unknown_observations_keep_last_sourced_fact_per_field_after_restart(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    old_date = "2024-01-22"
    new_date = "2024-02-15"
    first_jobs = (
        posting("stable", employer="Werk A", published_on=old_date),
        posting("same", employer="Werk A", published_on=old_date),
        posting("first-known"),
        posting("gap", published_on=old_date),
        posting("still-unknown", published_on=old_date),
        posting("workplace", workplace=BERLIN),
        posting("date-correction", published_on=old_date),
    )
    with TestClient(create_app(database_path=database)) as client:
        first, _ = start_tracking(
            client,
            snapshot(FIRST, *first_jobs),
            conditions={"region": None, "role": None},
        )
    with TestClient(create_app(database_path=database)) as client:
        middle_jobs = (
            posting("stable", industry="Forschung"),
            posting("same"),
            posting("first-known"),
            posting("still-unknown"),
            posting("workplace"),
            posting("date-correction"),
        )
        payload = json.dumps(snapshot(SECOND, *middle_jobs)).encode()
        result = client.put(
            OBSERVATION, content=payload, headers={"Content-Type": "application/json"}
        )
        assert result.status_code == 200, result.text
        middle = result.json()
        assert middle["file_sha256"] == sha256(payload).hexdigest()
        assert client.get(OBSERVATION).json() == middle
        assert middle["jobs"][0]["employer"] is None
        assert middle["jobs"][0]["published_on"] is None
        assert middle["jobs"][0]["period"] == "unknown"
        assert client.get(TRACKING).json()["comparison"]["changes"] == []

    with closing(sqlite3.connect(database)) as connection:
        (stored_raw,) = connection.execute(
            "SELECT payload_json FROM market_observation"
        ).fetchone()
        assert json.loads(stored_raw) == middle
        (stored,) = connection.execute(
            "SELECT evidence_json FROM market_observation_tracked_postings "
            "WHERE source_posting_id = 'stable'"
        ).fetchone()
        persisted = json.loads(stored)
        assert persisted["job"]["employer"] is None
        assert persisted["job"]["published_on"] is None
        assert persisted["snapshot"] == ref(middle)
        expected_prior = {
            field: {
                "value": value,
                "source_url": first_jobs[0]["source_url"],
                "observation": ref(first),
            }
            for field, value in (("employer", "Werk A"), ("published_on", old_date))
        }
        assert persisted["earlier_evidence"] == expected_prior

    with TestClient(create_app(database_path=database)) as reopened:
        assert reopened.get(OBSERVATION).json() == middle
        latest = accept(
            reopened,
            snapshot(
                THIRD,
                posting(
                    "stable",
                    employer="Werk B",
                    industry="Software",
                    published_on=new_date,
                ),
                posting("same", employer="Werk A", published_on=old_date),
                posting("first-known", employer="Werk C", published_on=new_date),
                posting("gap", published_on=new_date),
                posting("still-unknown", title="Neuer Titel"),
                posting("workplace", workplaces=[HAMBURG]),
                posting("date-correction", published_on="2024-02-04"),
            ),
        )
        tracked = reopened.get(TRACKING).json()
        comparison = tracked["comparison"]
        assert (comparison["previous"], comparison["current"], tracked["latest"]) == (
            ref(middle),
            ref(latest),
            ref(latest),
        )
        assert len({batch["file_sha256"] for batch in (first, middle, latest)}) == 3
        changes = {
            change["job"]["source_posting_id"]: change
            for change in comparison["changes"]
        }
        assert {key: change["kind"] for key, change in changes.items()} == {
            "stable": "reposted",
            "gap": "reposted",
            "still-unknown": "changed",
            "workplace": "changed",
            "date-correction": "changed",
        }
        assert changes["stable"] == {
            "kind": "reposted",
            "job": latest["jobs"][0],
            "changed_fields": ["employer", "industry", "published_on"],
            "prior_observation": ref(first),
            "previous_published_on": old_date,
            "previous_evidence": {
                **expected_prior,
                "industry": {
                    "value": "Forschung",
                    "source_url": middle_jobs[0]["source_url"],
                    "observation": ref(middle),
                },
            },
        }
        assert changes["gap"]["prior_observation"] == ref(first)
        assert changes["still-unknown"]["job"]["published_on"] is None
        assert changes["still-unknown"]["previous_published_on"] is None
        assert set(changes["still-unknown"]["previous_evidence"]) == {"title"}
        assert changes["workplace"]["previous_evidence"]["workplaces"] == {
            "value": [BERLIN],
            "source_url": first_jobs[5]["source_url"],
            "observation": ref(first),
        }
        for change in changes.values():
            assert set(change["previous_evidence"]) == set(change["changed_fields"])
            assert all(
                fact["observation"]["observed_on"] < latest["observed_on"]
                for fact in change["previous_evidence"].values()
            )
    with TestClient(create_app(database_path=database)) as reopened:
        assert reopened.get(TRACKING).json() == tracked
        assert reopened.get(OBSERVATION).json() == latest


def test_tracking_records_an_employer_address_change_after_an_unknown_batch(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    stable = posting("stable", region="DE-BE", work_mode="hybrid")
    unrecorded = posting("unrecorded", region="DE-BE", work_mode="hybrid")
    first_record = "https://example.test/bulletin/first/stable"
    prior_address = "Musterstraße 12, 10997 Berlin"
    current_address = "Musterweg 58, 10117 Berlin"
    first_job = {
        **stable,
        "posted_workplace_address": prior_address,
        "source_record_url": first_record,
    }

    with TestClient(create_app(database_path=database)) as client:
        first, _ = start_tracking(client, snapshot(FIRST, first_job, unrecorded))
        middle = accept(client, snapshot(SECOND, stable, unrecorded))
        assert all("posted_workplace_address" not in job for job in middle["jobs"])
        assert client.get(TRACKING).json()["comparison"]["changes"] == []

    latest_job = {
        **stable,
        "posted_workplace_address": current_address,
        "source_record_url": "https://example.test/bulletin/latest/stable",
    }
    with TestClient(create_app(database_path=database)) as reopened:
        latest = accept(reopened, snapshot(THIRD, latest_job, unrecorded))
        result = reopened.get(TRACKING)
        assert result.status_code == 200, result.text
        comparison = result.json()["comparison"]
        assert comparison["previous"] == ref(middle)
        assert comparison["current"] == ref(latest)
        assert comparison["changes"] == [
            {
                "kind": "changed",
                "job": latest["jobs"][0],
                "changed_fields": ["posted_workplace_address"],
                "prior_observation": ref(first),
                "previous_published_on": None,
                "previous_evidence": {
                    "posted_workplace_address": {
                        "value": prior_address,
                        "source_url": stable["source_url"],
                        "source_record_url": first_record,
                        "observation": ref(first),
                    },
                },
            },
        ]
        assert latest["jobs"][0]["posted_workplace_address"] == current_address
        assert "posted_workplace_address" not in latest["jobs"][1]
        assert latest["jobs"][0]["workplace"] is None
        assert "workplaces" not in latest["jobs"][0]


def test_old_market_evidence_json_remains_readable_and_failed_update_rolls_back(
    tmp_path,
):
    database = tmp_path / "tracer.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        start_tracking(
            client,
            snapshot(
                FIRST, posting("stable", employer="Werk A", published_on="2024-01-22")
            ),
            conditions={"region": None, "role": None},
        )
        second = accept(
            client,
            snapshot(
                SECOND, posting("stable", employer="Werk B", published_on="2024-01-22")
            ),
        )
        historical = client.get(TRACKING).json()

    historical["comparison"]["changes"][0].pop("previous_evidence", None)
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute(
            "UPDATE market_observation_tracking SET comparison_json = ?",
            (json.dumps(historical["comparison"]),),
        )
        (evidence_json,) = connection.execute(
            "SELECT evidence_json FROM market_observation_tracked_postings"
        ).fetchone()
        assert set(json.loads(evidence_json)) == {"job", "snapshot"}
        connection.execute("""
            CREATE TRIGGER reject_evidence_write
            BEFORE UPDATE ON market_observation_tracked_postings
            BEGIN SELECT RAISE(ABORT, 'synthetic evidence storage failure'); END
        """)

    with TestClient(create_app(database_path=database)) as client:
        assert client.get(TRACKING).json() == historical
        next_batch = snapshot(THIRD, posting("stable"))
        rejected = client.put(OBSERVATION, json=next_batch)
        assert (rejected.status_code, rejected.json()) == (
            503,
            {"detail": {"code": "market.storage_unavailable"}},
        )
        assert client.get(OBSERVATION).json() == second
        assert client.get(TRACKING).json() == historical
        with closing(sqlite3.connect(database)) as connection, connection:
            assert connection.execute(
                "SELECT evidence_json FROM market_observation_tracked_postings"
            ).fetchone() == (evidence_json,)
            connection.execute("DROP TRIGGER reject_evidence_write")
        latest = accept(client, next_batch)
        assert client.get(TRACKING).json()["comparison"]["changes"] == []
        assert latest["jobs"][0]["employer"] is None

    with closing(sqlite3.connect(database)) as connection:
        (stored,) = connection.execute(
            "SELECT evidence_json FROM market_observation_tracked_postings"
        ).fetchone()
        assert json.loads(stored)["earlier_evidence"]["employer"] == {
            "value": "Werk B",
            "source_url": "https://example.test/jobs/stable",
            "observation": ref(second),
        }


def test_saved_region_and_role_filter_the_visible_comparison_without_losing_evidence(
    tmp_path,
):
    database = tmp_path / "tracer.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        first, _ = start_tracking(client, snapshot(FIRST))
        second = accept(
            client,
            snapshot(
                SECOND,
                posting("hamburg-student", region="DE-HH", published_on="2024-02-05"),
                posting(
                    "berlin-intern",
                    region="DE-BE",
                    role="Praktikum",
                    published_on="2024-02-06",
                ),
            ),
        )
        hidden = client.get(TRACKING).json()
        assert hidden["settings"]["conditions"] == CONDITIONS
        assert hidden["comparison"] == {
            "previous": ref(first),
            "current": ref(second),
            "changes": [],
        }
        hamburg = configure(
            client, 1, conditions={"region": "DE-HH", "role": "Werkstudent"}
        )
        assert hamburg.status_code == 200, hamburg.text
        assert change_ids(hamburg.json()) == ["hamburg-student"]
        assert hamburg.json()["comparison"]["current"] == ref(second)
        berlin = configure(
            client, 2, conditions={"region": "DE-BE", "role": "Praktikum"}
        )
        assert berlin.status_code == 200, berlin.text
        assert change_ids(berlin.json()) == ["berlin-intern"]
        assert berlin.json()["comparison"]["previous"] == ref(first)

    with TestClient(create_app(database_path=database)) as reopened:
        assert reopened.get(TRACKING).json() == berlin.json()
        assert reopened.get(OBSERVATION).json() == second


def test_tracking_region_matches_browsable_sites_fallback_and_remote_rules(tmp_path):
    with TestClient(create_app(database_path=tmp_path / "tracer.sqlite3")) as client:
        start_tracking(client, snapshot(FIRST))
        no_site_region = {
            key: value for key, value in BERLIN.items() if key != "region"
        }
        published = "2024-02-06"
        accept(
            client,
            snapshot(
                SECOND,
                posting(
                    "dual",
                    region="DE-HE",
                    workplaces=[BERLIN, HAMBURG],
                    published_on=published,
                ),
                posting(
                    "fallback",
                    region="DE-HE",
                    workplace=no_site_region,
                    published_on=published,
                ),
                posting("unmapped", region="DE-HE", published_on=published),
                posting(
                    "known-and-unknown",
                    workplaces=[HAMBURG, no_site_region],
                    published_on=published,
                ),
                posting(
                    "remote-known",
                    work_mode="remote",
                    region="DE-HH",
                    workplace=BERLIN,
                    published_on=published,
                ),
                posting(
                    "remote-unknown",
                    work_mode="remote",
                    workplace=BERLIN,
                    published_on=published,
                ),
            ),
        )
        assert change_ids(client.get(TRACKING).json()) == ["dual"]
        for revision, region, expected in (
            (1, "DE-HH", ["dual", "known-and-unknown", "remote-known"]),
            (2, "DE-HE", ["fallback", "unmapped"]),
            (3, "unknown", ["known-and-unknown", "remote-unknown"]),
            (
                4,
                None,
                [
                    "dual",
                    "fallback",
                    "unmapped",
                    "known-and-unknown",
                    "remote-known",
                    "remote-unknown",
                ],
            ),
        ):
            updated = configure(
                client, revision, conditions={"region": region, "role": "Werkstudent"}
            )
            assert updated.status_code == 200, updated.text
            assert change_ids(updated.json()) == expected


def test_tracking_uses_latest_tracked_source_terms_when_browsing_another_origin(
    tmp_path,
):
    with TestClient(create_app(database_path=tmp_path / "tracer.sqlite3")) as client:
        first, started = start_tracking(client, snapshot(FIRST))
        second_payload = snapshot(SECOND)
        second_payload["source"].update(
            {
                "name": "Updated Bulletin",
                "reuse_basis": "licensed",
                "license_url": "https://example.test/terms-updated",
                "attribution": "Updated Binder",
            }
        )
        second = accept(client, second_payload)
        another_payload = snapshot(THIRD)
        another_payload["source"].update(
            {"name": "Unrelated Bulletin", "url": "https://example.test/unrelated"}
        )
        another = accept(client, another_payload)
        assert client.get(OBSERVATION).json() == another
        expected = {
            "settings": {**started["settings"], "source": second["source"]},
            "latest": ref(second),
            "comparison": {
                "previous": ref(first),
                "current": ref(second),
                "changes": [],
            },
        }
        assert client.get(TRACKING).json() == expected
        unchanged = configure(client, 1)
        assert (unchanged.status_code, unchanged.json()) == (200, expected)


@pytest.mark.parametrize(
    "ineligible",
    [
        "origin",
        "namespace",
        "legacy",
        "cohort",
        "method",
        "incomplete",
        "duration",
        "earlier-coverage",
        "same-day",
        "older",
    ],
)
def test_valid_unmatched_batch_browses_without_changing_tracking(tmp_path, ineligible):
    with TestClient(create_app(database_path=tmp_path / "tracer.sqlite3")) as client:
        _, ready = start_tracking(client, snapshot(FIRST))
        batch = snapshot(SECOND, posting("late", published_on="2024-02-05"))
        if ineligible == "origin":
            batch["source"]["url"] = "https://example.test/other-bulletin"
        elif ineligible == "namespace":
            batch["source"]["posting_id_namespace"] = "other-feed"
        elif ineligible == "legacy":
            del batch["source"]["posting_id_namespace"]
        elif ineligible == "cohort":
            batch["cohort"]["label"] = "German doctoral jobs"
        elif ineligible == "method":
            batch["cohort"]["method_version"] = "2"
        elif ineligible == "incomplete":
            batch["current"]["complete"] = False
        elif ineligible == "duration":
            batch = snapshot(SECOND, days=7)
        elif ineligible == "earlier-coverage":
            batch = snapshot(FIRST - timedelta(days=14))
            batch["observed_on"] = SECOND.isoformat()
        elif ineligible == "same-day":
            batch = snapshot(FIRST, posting("different"))
        elif ineligible == "older":
            batch = snapshot(FIRST - timedelta(days=1))
        accepted = accept(client, batch)
        assert client.get(OBSERVATION).json() == accepted
        assert client.get(TRACKING).json() == ready


def test_pause_resume_and_failed_import_preserve_both_data_sets_and_settings(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        first, _ = start_tracking(client, snapshot(FIRST))
        paused = configure(client, 1, state="paused").json()
        assert paused["settings"]["revision"] == 2
        second = accept(
            client, snapshot(SECOND, posting("during-pause", published_on="2024-02-03"))
        )
        assert client.get(TRACKING).json() == paused
        invalid = snapshot(THIRD, posting("duplicate"), posting("duplicate"))
        assert client.put(OBSERVATION, json=invalid).status_code == 422
        assert client.get(OBSERVATION).json() == second
        assert client.get(TRACKING).json() == paused
        stale = configure(client, 1)
        assert (stale.status_code, stale.json()) == (
            409,
            {"detail": {"code": "market.tracking_revision_conflict"}},
        )

    with TestClient(create_app(database_path=database)) as reopened:
        assert reopened.get(TRACKING).json() == paused
        resume = configure(reopened, 2).json()
        assert resume["settings"]["revision"] == 3
        assert resume["settings"]["conditions"] == CONDITIONS
        assert resume["latest"] == ref(first)
        third_payload = snapshot(
            THIRD, posting("subsequent", region="DE-BE", published_on="2024-02-16")
        )
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute("""
                CREATE TRIGGER reject_tracking_write BEFORE UPDATE ON market_observation_tracking
                BEGIN SELECT RAISE(ABORT, 'test rollback'); END
            """)
        failed = reopened.put(OBSERVATION, json=third_payload)
        assert (failed.status_code, failed.json()) == (
            503,
            {"detail": {"code": "market.storage_unavailable"}},
        )
        assert reopened.get(OBSERVATION).json() == second
        assert reopened.get(TRACKING).json() == resume
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute("DROP TRIGGER reject_tracking_write")
        third = accept(reopened, third_payload)
        final = reopened.get(TRACKING).json()
        assert final["latest"] == ref(third)
        assert final["comparison"]["previous"] == ref(first)
        assert [
            item["job"]["source_posting_id"] for item in final["comparison"]["changes"]
        ] == ["subsequent"]


def test_concurrent_batches_cannot_rewind_tracking_tip(tmp_path):
    with TestClient(create_app(database_path=tmp_path / "tracer.sqlite3")) as client:
        start_tracking(client, snapshot(FIRST))
        with ThreadPoolExecutor(max_workers=2) as executor:
            earlier, later = executor.map(
                lambda batch: accept(client, batch),
                (
                    snapshot(SECOND, posting("earlier")),
                    snapshot(THIRD, posting("later")),
                ),
            )
        result = client.get(TRACKING).json()
        assert result["latest"] == result["comparison"]["current"] == ref(later)
        assert result["comparison"]["previous"]["observed_on"] in (
            FIRST.isoformat(),
            earlier["observed_on"],
        )


def test_scoped_tracking_guards_reads_and_writes_across_workspace_replacement(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    original = tmp_path / "original.sqlite3"
    replacement = tmp_path / "replacement.sqlite3"
    empty = {"settings": None, "latest": None, "comparison": None}
    update = {"expected_revision": 1, "state": "paused", "conditions": CONDITIONS}
    with TestClient(create_app(database_path=database)) as client:
        proof = client.get("/posting/card-creation-workspace").json()["workspace_file"]
        headers = {EXPECTED_WORKSPACE: proof}
        scoped_empty = client.get(TRACKING, headers=headers)
        assert (scoped_empty.status_code, scoped_empty.json()) == (200, empty)
        assert scoped_empty.headers[WORKSPACE_RECEIPT] == proof
        assert scoped_empty.headers["Cache-Control"] == "no-store"

        without_proof = client.put(WORKSPACE_SAVE, json=update)
        malformed_read = client.get(TRACKING, headers={EXPECTED_WORKSPACE: "bad"})
        assert [response.status_code for response in (without_proof, malformed_read)] == [422, 422]

        first = accept(client, snapshot(FIRST, posting("original")))
        baseline = {
            **update,
            "expected_revision": 0,
            "state": "active",
            "baseline_file_sha256": first["file_sha256"],
        }
        wrong_baseline = client.put(
            WORKSPACE_SAVE,
            json={**baseline, "baseline_file_sha256": "0" * 64},
            headers=headers,
        )
        assert (wrong_baseline.status_code, wrong_baseline.json()) == (
            409, {"detail": {"code": "market.tracking_baseline_conflict"}},
        )
        started = client.put(WORKSPACE_SAVE, json=baseline, headers=headers)
        assert (started.status_code, started.headers[WORKSPACE_RECEIPT]) == (200, proof)
        assert started.headers["Cache-Control"] == "no-store"
        assert started.json()["settings"]["revision"] == 1
        assert started.json()["latest"] == ref(first)
        shutil.copyfile(database, replacement)
        with TestClient(create_app(database_path=replacement)) as other:
            latest = accept(other, snapshot(SECOND, posting("other-workspace")))
            saved = other.get(TRACKING).json()
            assert saved["settings"]["revision"] == 1
            assert saved["latest"] == ref(latest)

        original_before = database.read_bytes()
        replacement_before = replacement.read_bytes()
        database.rename(original)
        replacement.rename(database)
        try:
            with TestClient(create_app(database_path=database)) as reopened:
                for current in (client, reopened):
                    legacy = current.get(TRACKING)
                    assert legacy.status_code == 200 and legacy.json() == saved
                    blocked_read = current.get(TRACKING, headers=headers)
                    blocked_write = current.put(WORKSPACE_SAVE, json=update, headers=headers)
                    legacy_write = current.put(TRACKING, content=b"not-json", headers=headers)
                    for denied in (blocked_read, blocked_write, legacy_write):
                        assert (denied.status_code, denied.json()) == (
                            409, {"detail": {"code": "market.tracking_workspace_changed"}},
                        )
                        assert denied.headers["Cache-Control"] == "no-store"
                        assert WORKSPACE_RECEIPT not in denied.headers
                    assert original.read_bytes() == original_before
                    assert database.read_bytes() == replacement_before
        finally:
            database.rename(replacement)
            original.rename(database)

        receipt = client.put(WORKSPACE_SAVE, json=update, headers=headers)
        assert (receipt.status_code, receipt.headers[WORKSPACE_RECEIPT]) == (200, proof)
        assert receipt.headers["Cache-Control"] == "no-store"
        assert receipt.json()["settings"]["state"] == "paused"
        assert receipt.json()["settings"]["revision"] == 2
        assert receipt.json()["latest"] == ref(first)
        old_update = client.put(WORKSPACE_SAVE, json=update, headers=headers)
        assert (old_update.status_code, old_update.json()) == (
            409, {"detail": {"code": "market.tracking_revision_conflict"}},
        )
        with TestClient(create_app(database_path=database)) as reopened:
            latest_receipt = reopened.get(TRACKING, headers=headers)
            assert (latest_receipt.status_code, latest_receipt.headers[WORKSPACE_RECEIPT]) == (200, proof)
            assert latest_receipt.json() == receipt.json()
            before_repeating = database.read_bytes()
            no_op = reopened.put(WORKSPACE_SAVE, json={**update, "expected_revision": 2}, headers=headers)
            assert no_op.status_code == 200 and no_op.json() == receipt.json()
            assert database.read_bytes() == before_repeating
        assert replacement.read_bytes() == replacement_before


def test_scoped_tracking_rejects_a_receipt_when_sqlite_ignores_the_change(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        _, started = start_tracking(client, snapshot(FIRST))
        proof = client.get("/posting/card-creation-workspace").json()["workspace_file"]
        headers = {EXPECTED_WORKSPACE: proof}
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute("""
                CREATE TRIGGER ignore_tracking_write BEFORE UPDATE ON market_observation_tracking
                BEGIN SELECT RAISE(IGNORE); END
            """)
        before = database.read_bytes()
        paused = client.put(
            WORKSPACE_SAVE,
            headers=headers,
            json={"expected_revision": 1, "state": "paused", "conditions": CONDITIONS},
        )
        assert (paused.status_code, paused.json()) == (
            503, {"detail": {"code": "market.storage_unavailable"}},
        )
        assert paused.headers["Cache-Control"] == "no-store"
        assert WORKSPACE_RECEIPT not in paused.headers
        scoped = client.get(TRACKING, headers=headers)
        assert (scoped.status_code, scoped.json()) == (200, started)
        assert database.read_bytes() == before
