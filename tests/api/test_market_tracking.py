import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from tracer.api.app import create_app


OBSERVATION = "/market/observation"
TRACKING = f"{OBSERVATION}/tracking"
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
