import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from threading import Barrier
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tests.api.factories import make_card_update_request, make_posting_details
from tracer.api.app import create_app
from tracer.postings import PostingCard
from tracer.postings.stores.posting_card_store import PostingCardStore
from tracer.workspace_archive import export_workspace, restore_workspace


@pytest.fixture
def saved_card(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    store = PostingCardStore(database)
    card = PostingCard(import_key=uuid4(), posting=make_posting_details())
    store.add(card)
    route = f"/posting/card/{card.card_key}"
    return database, card, route


def card_updates(client):
    response = client.get(
        "/home/activity",
        params={
            "from": "2000-01-01T00:00:00Z",
            "to": "2100-01-01T00:00:00Z",
        },
    )
    assert response.status_code == 200, response.text
    return [
        item for item in response.json()["events"] if item["kind"] == "card_updated"
    ]


def test_stale_notes_snapshot_keeps_later_title_and_email(saved_card):
    database, original, route = saved_card
    corrected_title = "Korrigierte studentische Stelle für Fahrgastdaten"
    email = {"email": "verified@example.test"}
    with (
        TestClient(create_app(database_path=database)) as first,
        TestClient(create_app(database_path=database)) as second,
    ):
        left = first.get(route).json()
        right = second.get(route).json()
        assert left == right == original.model_dump(mode="json")
        assert left["revision"] == 0
        correction = first.patch(
            route,
            json=make_card_update_request(
                email,
                position_title=corrected_title,
                expected_revision=left["revision"],
            ),
        )
        assert correction.status_code == 200, correction.text
        current = correction.json()
        assert current["revision"] == 1

        old_request = make_card_update_request(user_notes="Notiz aus dem zweiten Tab")
        expected_error = (409, {"detail": "posting.card_revision_required"})
        legacy = second.patch(route, json=old_request)
        assert (legacy.status_code, legacy.json()) == expected_error
        stale = second.patch(
            route, json={**old_request, "expected_revision": right["revision"]}
        )
        assert (stale.status_code, stale.json()) == (
            409,
            {"detail": "posting.card_revision_conflict"},
        )
        assert second.get(route).json() == current
        assert len(card_updates(second)) == 1

        rebased = second.patch(
            route,
            json={
                **old_request,
                "position_title": current["posting"]["identity"]["position_title"][
                    "value"
                ],
                "contact_email": current["posting"]["contact"]["email"],
                "expected_revision": current["revision"],
            },
        )
        assert rebased.status_code == 200, rebased.text
        expected = {**current, "user_notes": old_request["user_notes"], "revision": 2}
        assert rebased.json() == expected

    with TestClient(create_app(database_path=database)) as reopened:
        assert reopened.get(route).json() == expected
        assert reopened.get(f"{route}/original").json() == original.model_dump(
            mode="json"
        )
        assert len(card_updates(reopened)) == 2


def test_legacy_storage_still_needs_a_revision_and_noop_does_not_advance(saved_card):
    database, original, route = saved_card
    with closing(sqlite3.connect(database)) as connection, connection:
        connection.execute(
            """
            UPDATE posting_cards
            SET payload_json=json_remove(payload_json, '$.revision'),
                original_payload_json=json_remove(original_payload_json, '$.revision')
            WHERE card_key=?
        """,
            (str(original.card_key),),
        )

    with TestClient(create_app(database_path=database)) as client:
        expected = {**original.model_dump(mode="json"), "revision": 0}
        assert client.get(route).json() == expected
        baseline = make_card_update_request()
        for body in (baseline, {**baseline, "expected_revision": None}):
            rejected = client.patch(route, json=body)
            assert (rejected.status_code, rejected.json()) == (
                409,
                {"detail": "posting.card_revision_required"},
            )
        accepted = client.patch(route, json={**baseline, "expected_revision": 0})
        assert (accepted.status_code, accepted.json()) == (200, expected)
        assert not card_updates(client)
        for invalid in (-1, True, "0", [], {}):
            assert (
                client.patch(
                    route, json={**baseline, "expected_revision": invalid}
                ).status_code
                == 422
            )
        assert (
            client.patch(
                route, json={**baseline, "expected_revision": 0, "revision": 0}
            ).status_code
            == 422
        )

    with closing(sqlite3.connect(database)) as connection:
        assert connection.execute(
            """
            SELECT json_type(payload_json, '$.revision'), json_type(original_payload_json, '$.revision')
            FROM posting_cards WHERE card_key=?
        """,
            (str(original.card_key),),
        ).fetchone() == (None, None)


def test_same_card_revision_accepts_only_one_concurrent_write(saved_card):
    database, original, route = saved_card
    with (
        TestClient(create_app(database_path=database)) as first,
        TestClient(create_app(database_path=database)) as second,
    ):
        baselines = [client.get(route) for client in (first, second)]
        assert all(response.status_code == 200 for response in baselines)
        assert [response.json() for response in baselines] == [
            original.model_dump(mode="json")
        ] * 2
        write_together = Barrier(2)

        def save(client, title, baseline):
            write_together.wait(timeout=5)
            return client.patch(
                route,
                json=make_card_update_request(
                    position_title=title,
                    expected_revision=baseline.json()["revision"],
                ),
            )

        with ThreadPoolExecutor(max_workers=2) as executor:
            left = executor.submit(save, first, "Titel A", baselines[0])
            right = executor.submit(save, second, "Titel B", baselines[1])
            accepted, rejected = sorted(
                (left.result(timeout=10), right.result(timeout=10)),
                key=lambda response: response.status_code,
            )
        assert accepted.status_code == 200, accepted.text
        assert accepted.json()["revision"] == 1
        assert (rejected.status_code, rejected.json()) == (
            409,
            {"detail": "posting.card_revision_conflict"},
        )
        assert first.get(route).json() == accepted.json()
        assert len(card_updates(first)) == 1


def test_archive_restore_preserves_posting_card_revision(saved_card, tmp_path):
    database, original, route = saved_card
    with TestClient(create_app(database_path=database)) as client:
        first = client.patch(
            route,
            json=make_card_update_request(
                position_title="Nach der ersten Sichtung",
                expected_revision=0,
            ),
        )
        assert first.status_code == 200, first.text
        assert first.json()["revision"] == 1
    archive = tmp_path / "saved.tracer-workspace"
    directory = tmp_path / "restored"
    export_workspace(database, archive)
    restore_workspace(archive, directory)

    with TestClient(create_app(database_path=directory / "tracer.sqlite3")) as client:
        assert client.get(route).json() == first.json()
        stale = client.patch(route, json=make_card_update_request(expected_revision=0))
        assert (stale.status_code, stale.json()) == (
            409,
            {"detail": "posting.card_revision_conflict"},
        )
        assert client.get(route).json() == first.json()
        assert client.get(f"{route}/original").json() == original.model_dump(
            mode="json"
        )


def test_inconsistent_original_card_identity_refuses_to_write(saved_card):
    database, original, route = saved_card
    with closing(sqlite3.connect(database)) as connection, connection:
        wrong_source = str(uuid4())
        connection.execute(
            """
            UPDATE posting_cards
            SET original_payload_json=json_set(original_payload_json, '$.import_key', ?)
            WHERE card_key=?
        """,
            (wrong_source, str(original.card_key)),
        )

    with TestClient(
        create_app(database_path=database), raise_server_exceptions=False
    ) as client:
        before = database.read_bytes()
        failed = client.patch(
            route,
            json=make_card_update_request(
                expected_revision=0,
                position_title="Synthetische Korrektur",
            ),
        )
        assert failed.status_code == 500
        assert database.read_bytes() == before
        assert client.get(route).json() == original.model_dump(mode="json")
        assert not card_updates(client)
