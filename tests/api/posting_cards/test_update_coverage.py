from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tests.api.factories import make_card_update_request, make_posting_details
from tracer.api.app import create_app
from tracer.postings import PostingCard, PostingDetails
from tracer.postings.stores.posting_card_store import PostingCardStore


@pytest.fixture
def sourced_card(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    posting = make_posting_details().model_dump(mode="json")
    posting["identity"]["position_title"] = {
        "value": "  Standortleitung  ",
        "origin": "source",
    }
    posting["role_content"]["responsibilities"] = [
        {"value": "  Bericht schreiben  ", "origin": "source"},
        {"value": "Schicht wechseln", "origin": "user_defined"},
    ]
    posting["contact"] = {
        "source": {
            "excerpts": ["Kontakt aus der Anzeige."],
            "source_urls": ["https://example.test/stellen/leitung"],
        },
        "name": "  Bärbel  ",
        "role": "Personal",
        "email": "team@example.test",
        "phone": "+49 012 3456",
        "origin": "source",
    }
    card = PostingCard(
        import_key=uuid4(), posting=PostingDetails.model_validate(posting)
    )
    PostingCardStore(database).add(card)
    return database, f"/posting/card/{card.card_key}", card.model_dump(mode="json")


def _activity_count(client):
    response = client.get(
        "/home/activity",
        params={"from": "2000-01-01T00:00:00Z", "to": "2100-01-01T00:00:00Z"},
    )
    assert response.status_code == 200, response.text
    return sum(event["kind"] == "card_updated" for event in response.json()["events"])


def test_note_mask_preserves_sourced_values_and_rejects_stale_revision(sourced_card):
    database, route, original = sourced_card
    projection = make_card_update_request(
        {"name": "Bärbel", "email": "team@example.test"},
        position_title="Standortleitung",
        responsibilities=["Bericht schreiben", "Schicht wechseln"],
        user_notes="Nach Fristen fragen.",
        changed_fields=["user_notes"],
        expected_revision=0,
    )
    with TestClient(create_app(database_path=database)) as client:
        assert client.get(route).json() == original
        saved = client.patch(route, json=projection)
        assert saved.status_code == 200, saved.text
        expected = {**original, "user_notes": projection["user_notes"], "revision": 1}
        assert saved.json() == expected

        # Selected or unselected changes cannot bypass the revision check.
        rejected = client.patch(
            route, json={**projection, "user_notes": "Alter Entwurf"}
        )
        assert (rejected.status_code, rejected.json()) == (
            409,
            {"detail": "posting.card_revision_conflict"},
        )
        missing = client.patch(route, json={**projection, "expected_revision": None})
        assert (missing.status_code, missing.json()) == (
            409,
            {"detail": "posting.card_revision_required"},
        )
        assert _activity_count(client) == 1

    with TestClient(create_app(database_path=database)) as reopened:
        assert reopened.get(route).json() == expected
        assert reopened.get(f"{route}/original").json() == original


def test_contact_mask_keeps_other_exact_values_and_restores_source(sourced_card):
    database, route, original = sourced_card
    original_contact = original["posting"]["contact"]
    projection = make_card_update_request(
        {"name": "Bärbel", "role": None, "email": "other@example.test"},
        changed_fields=["contact_email"],
        expected_revision=0,
    )
    with TestClient(create_app(database_path=database)) as client:
        saved = client.patch(route, json=projection)
        assert saved.status_code == 200, saved.text
        saved_posting = saved.json()["posting"]
        assert saved_posting == {
            **original["posting"],
            "contact": {
                **original_contact,
                "email": "other@example.test",
                "origin": "user_defined",
            },
        }

        restored = client.patch(
            route,
            json={
                **projection,
                "contact_email": original_contact["email"],
                "expected_revision": 1,
            },
        )
        assert restored.status_code == 200, restored.text
        assert restored.json() == {**original, "revision": 2}
        assert _activity_count(client) == 2


def test_empty_and_unchanged_masks_are_noops_and_invalid_fields_are_rejected(
    sourced_card,
):
    database, route, original = sourced_card
    projection = make_card_update_request(
        user_notes="Different draft",
        weekly_hours_minimum=12,
        weekly_hours_maximum=18,
        expected_revision=0,
    )
    with TestClient(create_app(database_path=database)) as client:
        before = database.read_bytes()
        for fields in (
            ["position_title", "original"],
            ["weekly_hours_minimum"],
            ["weekly_hours_maximum"],
        ):
            invalid = client.patch(route, json={**projection, "changed_fields": fields})
            assert invalid.status_code == 422, invalid.text
        for fields in ([], ["user_notes"]):
            no_change = client.patch(
                route,
                json={
                    **projection,
                    "user_notes": None if fields else projection["user_notes"],
                    "changed_fields": fields,
                },
            )
            assert (no_change.status_code, no_change.json()) == (200, original)
        assert database.read_bytes() == before
        assert _activity_count(client) == 0

        saved = client.patch(
            route,
            json={
                **projection,
                "changed_fields": ["weekly_hours_minimum", "weekly_hours_maximum"],
            },
        )
        assert saved.status_code == 200, saved.text
        assert saved.json()["posting"]["work_conditions"]["weekly_hours"] == {
            "minimum": 12,
            "maximum": 18,
            "origin": "user_defined",
        }
        assert saved.json()["posting"]["identity"] == original["posting"]["identity"]
