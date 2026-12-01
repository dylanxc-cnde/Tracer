import sqlite3
from contextlib import closing
from shutil import copyfile
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tests.api.factories import make_posting_details
from tracer.api.app import create_app
from tracer.postings import PostingCard
from tracer.postings.stores.posting_card_store import PostingCardStore
from tracer.settings.workspace_file import ProfileWorkspaceFile


FILE_RECEIPT = "Tracer-Card-Edit-Workspace-File"
EXPECTED_FILE = "Tracer-Expected-Card-Edit-Workspace-File"
EXPECTED_REVISION = "Tracer-Expected-Card-Revision"
CONFIRM_FILE = {"Tracer-Confirm-Card-Edit-Workspace": "true"}
WORKSPACE_CHANGED = {"detail": "posting.card_edit_workspace_changed"}


@pytest.fixture
def saved_card(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    card = PostingCard(
        import_key=uuid4(), posting=make_posting_details(), posting_alias="Original Berlin Card",
    )
    PostingCardStore(database).add(card)
    return database, card, f"/posting/card/{card.card_key}"


def card_alias(database, card_key):
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as connection:
        row = connection.execute(
            "SELECT json_extract(payload_json, '$.posting_alias') FROM posting_cards WHERE card_key=?",
            (str(card_key),),
        ).fetchone()
    return row[0] if row else None


def replace_with_copy(database):
    original = database.with_name("original.sqlite3")
    replacement = database.with_name("replacement.sqlite3")
    copyfile(database, replacement)
    with closing(sqlite3.connect(replacement)) as connection, connection:
        connection.execute("""
            UPDATE posting_cards
            SET payload_json = json_set(payload_json, '$.posting_alias', 'Replacement Dresden Card'),
                original_payload_json = json_set(
                    original_payload_json, '$.posting_alias', 'Replacement Dresden Card'
                )
        """)
    database.replace(original)
    replacement.replace(database)
    return original


def expect_changed(response):
    assert (response.status_code, response.json()) == (409, WORKSPACE_CHANGED)
    assert FILE_RECEIPT not in response.headers
    assert response.headers["Cache-Control"] == "no-store"


def test_legacy_delete_with_a_file_guard_refuses_a_live_swap(saved_card):
    database, card, route = saved_card
    with TestClient(create_app(database_path=database)) as running:
        scope = running.get(route).headers[FILE_RECEIPT]
        original = replace_with_copy(database)
        response = running.delete(route, headers={EXPECTED_FILE: scope})
        observed = (
            response.status_code, card_alias(original, card.card_key),
            card_alias(database, card.card_key),
        )
        assert observed == (409, "Original Berlin Card", "Replacement Dresden Card")
        expect_changed(response)


def test_library_refresh_and_protected_delete_use_the_same_file_and_revision(saved_card):
    database, card, route = saved_card
    delete_route = route + "/workspace-delete"
    with TestClient(create_app(database_path=database)) as first:
        listing = first.get("/posting/card", headers={**CONFIRM_FILE, "Origin": "http://localhost:5173"})
        assert listing.status_code == 200
        assert listing.json()[0]["posting_alias"] == "Original Berlin Card"
        confirmed_file = listing.headers[FILE_RECEIPT]
        assert listing.headers["Cache-Control"] == "no-store"
        assert FILE_RECEIPT in listing.headers["Access-Control-Expose-Headers"]
        assert first.put(f"/posting/watchlist/{card.card_key}").status_code == 200
        headers = {EXPECTED_FILE: confirmed_file, EXPECTED_REVISION: "0"}
        original = replace_with_copy(database)
        parked_copy = database.with_name("parked-copy.sqlite3")
        original_before = original.read_bytes()
        replacement_before = database.read_bytes()

        expect_changed(first.get("/posting/card", headers=CONFIRM_FILE))
        expect_changed(first.get(route + "/original", headers=headers))
        expect_changed(first.delete(delete_route, headers=headers))

        with TestClient(create_app(database_path=database)) as switched:
            new_listing = switched.get("/posting/card", headers=CONFIRM_FILE)
            assert new_listing.json()[0]["posting_alias"] == "Replacement Dresden Card"
            assert new_listing.headers[FILE_RECEIPT] != confirmed_file
            expect_changed(switched.get("/posting/card", headers={**CONFIRM_FILE, **headers}))
            expect_changed(switched.get(route + "/original", headers=headers))
            expect_changed(switched.delete(delete_route, headers=headers))

        assert original.read_bytes() == original_before
        assert database.read_bytes() == replacement_before
        assert card_alias(original, card.card_key) == "Original Berlin Card"
        assert card_alias(database, card.card_key) == "Replacement Dresden Card"

        database.replace(parked_copy)
        original.replace(database)
        current_original = first.get(route + "/original", headers=headers)
        assert current_original.json()["posting_alias"] == "Original Berlin Card"
        assert current_original.headers[FILE_RECEIPT] == confirmed_file
        missing_original = first.get(f"/posting/card/{uuid4()}/original", headers=headers)
        assert missing_original.status_code == 404
        assert missing_original.headers[FILE_RECEIPT] == confirmed_file
        assert first.get("/posting/card").headers.get(FILE_RECEIPT) is None

        for invalid in ({}, {EXPECTED_FILE: confirmed_file}, {**headers, EXPECTED_REVISION: "-1"}):
            rejected = first.delete(delete_route, headers=invalid)
            assert (rejected.status_code, rejected.json()) == (
                422, {"detail": "posting.card_edit_invalid_request"},
            )
            assert FILE_RECEIPT not in rejected.headers
        assert database.read_bytes() == original_before

        changed_revision = first.delete(delete_route, headers={**headers, EXPECTED_REVISION: "12"})
        assert (changed_revision.status_code, changed_revision.json()) == (
            409, {"detail": "posting.card_revision_conflict"},
        )
        assert changed_revision.headers[FILE_RECEIPT] == confirmed_file
        deleted = first.delete(delete_route, headers=headers)
        assert deleted.status_code == 204
        assert deleted.content == b""
        assert deleted.headers[FILE_RECEIPT] == confirmed_file
        assert deleted.headers["Cache-Control"] == "no-store"
        assert first.get("/posting/watchlist").json() == []
        missing = first.delete(delete_route, headers=headers)
        assert missing.status_code == 404
        assert missing.headers[FILE_RECEIPT] == confirmed_file

    assert card_alias(database, card.card_key) is None
    assert card_alias(parked_copy, card.card_key) == "Replacement Dresden Card"
    assert parked_copy.read_bytes() == replacement_before


def test_scoped_delete_rolls_back_if_the_file_changes_during_the_transaction(
    saved_card, monkeypatch,
):
    database, card, route = saved_card
    original = database.with_name("original.sqlite3")
    replacement = database.with_name("replacement.sqlite3")
    connect = ProfileWorkspaceFile.connect

    def move_database():
        database.replace(original)
        replacement.replace(database)
        return 1

    def connected_with_swap(workspace):
        connection = connect(workspace)
        connection.create_function("r052_move_database", 0, move_database)
        return connection

    with TestClient(create_app(database_path=database)) as client:
        listing = client.get("/posting/card", headers=CONFIRM_FILE)
        scope = listing.headers[FILE_RECEIPT]
        watch = f"/posting/watchlist/{card.card_key}"
        assert client.put(watch).status_code == 200
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute("""
                CREATE TRIGGER r052_swap AFTER DELETE ON posting_cards
                BEGIN SELECT r052_move_database(); END
            """)
        copyfile(database, replacement)
        replacement_before = replacement.read_bytes()
        monkeypatch.setattr(ProfileWorkspaceFile, "connect", connected_with_swap)
        response = client.delete(
            route + "/workspace-delete",
            headers={EXPECTED_FILE: scope, EXPECTED_REVISION: "0"},
        )
        expect_changed(response)

    assert original.exists()
    assert database.read_bytes() == replacement_before
    for file in (original, database):
        assert card_alias(file, card.card_key) == "Original Berlin Card"
        with closing(sqlite3.connect(file.as_uri() + "?mode=ro", uri=True)) as connection:
            assert connection.execute(
                "SELECT count(*) FROM posting_watchlist WHERE card_key=?", (str(card.card_key),)
            ).fetchone() == (1,)


def test_freshly_verified_copy_can_delete_its_own_card(saved_card):
    database, card, route = saved_card
    with TestClient(create_app(database_path=database)) as client:
        original_scope = client.get("/posting/card", headers=CONFIRM_FILE).headers[FILE_RECEIPT]
    original = replace_with_copy(database)
    before = original.read_bytes()

    with TestClient(create_app(database_path=database)) as client:
        listing = client.get("/posting/card", headers=CONFIRM_FILE)
        copy_scope = listing.headers[FILE_RECEIPT]
        assert copy_scope != original_scope
        assert listing.json()[0]["posting_alias"] == "Replacement Dresden Card"
        response = client.delete(
            route + "/workspace-delete",
            headers={EXPECTED_FILE: copy_scope, EXPECTED_REVISION: "0"},
        )
        assert response.status_code == 204
        assert response.headers[FILE_RECEIPT] == copy_scope

    assert original.read_bytes() == before
    assert card_alias(original, card.card_key) == "Original Berlin Card"
    assert card_alias(database, card.card_key) is None


def test_scoped_delete_does_not_report_missing_if_the_database_ignored_it(saved_card):
    database, card, route = saved_card
    with TestClient(create_app(database_path=database)) as client:
        scope = client.get("/posting/card", headers=CONFIRM_FILE).headers[FILE_RECEIPT]
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute("""
                CREATE TRIGGER r052_ignore BEFORE DELETE ON posting_cards
                BEGIN SELECT RAISE(IGNORE); END
            """)
        response = client.delete(
            route + "/workspace-delete",
            headers={EXPECTED_FILE: scope, EXPECTED_REVISION: "0"},
        )
        assert (response.status_code, response.json()) == (
            503, {"detail": "posting.card_storage_unavailable"},
        )
        assert FILE_RECEIPT not in response.headers
        assert card_alias(database, card.card_key) == "Original Berlin Card"
