from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tracer.api.app import create_app
from tracer.postings import PostingCard, PostingDetails
from tracer.postings.stores.posting_card_store import PostingCardStore

from tests.api.factories import (
    card_content,
    patch_current_card,
    make_card_update_request,
    make_posting_details,
)


@pytest.mark.parametrize(
    ("new_values", "expected_origins"),
    [
        (
            ["Analyse processes", "Write docs", "Build dashboards"],
            ["source", "user_defined", "user_defined"],
        ),
        (["Automate processes", "Write docs"], ["user_defined", "user_defined"]),
        (["Write docs"], ["user_defined"]),
        ([], []),
        (["Write docs", "Analyse processes"], ["user_defined", "source"]),
        (["Analyse processes", "Analyse processes"], ["source", "source"]),
    ],
)
def test_http_updates_and_restores_responsibilities(
    tmp_path, new_values, expected_origins
):
    database_path = tmp_path / "tracer.db"
    posting_payload = make_posting_details().model_dump(mode="json")
    posting_payload["role_content"] = {
        "source": {
            "excerpts": ["Original role description."],
            "source_urls": ["https://example.com/jobs/analytics"],
        },
        "role_summary": {"value": "Original summary", "origin": "source"},
        "responsibilities": [
            {"value": "Analyse processes", "origin": "source"},
            {"value": "Write docs", "origin": "user_defined"},
        ],
        "domains": [{"value": "Data analytics", "origin": "source"}],
    }
    card = PostingCard(
        import_key=uuid4(),
        posting=PostingDetails.model_validate(posting_payload),
    )
    store = PostingCardStore(database_path)
    store.add(card)
    app = create_app(database_path=database_path)
    update_request = make_card_update_request(
        role_summary="Original summary",
        responsibilities=new_values,
        role_domains=["Data analytics"],
        posting_alias="My analytics role",
        user_notes="Keep my notes.",
        tags=["priority"],
    )

    with TestClient(app) as client:
        response = patch_current_card(
            client,
            f"/posting/card/{card.card_key}",
            json=update_request,
        )
        assert response.status_code == 200
        expected_payload = card.model_dump(mode="json")
        expected_payload["posting"]["role_content"]["responsibilities"] = [
            {"value": value, "origin": origin}
            for value, origin in zip(new_values, expected_origins, strict=True)
        ]
        expected_payload["posting_alias"] = update_request["posting_alias"]
        expected_payload["user_notes"] = update_request["user_notes"]
        expected_payload["tags"] = update_request["tags"]
        assert card_content(response.json()) == card_content(expected_payload)
        assert card_content(client.get(
            f"/posting/card/{card.card_key}"
        ).json()) == card_content(expected_payload)
        assert card_content(client.get("/posting/card").json()) == card_content([expected_payload])

        update_request["responsibilities"] = ["Analyse processes", "Write docs"]
        restored_response = patch_current_card(
            client,
            f"/posting/card/{card.card_key}",
            json=update_request,
        )
        assert restored_response.status_code == 200
        expected_payload["posting"]["role_content"]["responsibilities"] = (
            posting_payload["role_content"]["responsibilities"]
        )
        assert card_content(restored_response.json()) == card_content(expected_payload)
        assert client.get(
            f"/posting/card/{card.card_key}/original"
        ).json() == card.model_dump(mode="json")

    reopened_store = PostingCardStore(database_path)
    assert card_content(reopened_store.get_by_card_key(card.card_key)) == (
        card_content(PostingCard.model_validate(expected_payload))
    )
    assert reopened_store.get_original_by_card_key(card.card_key) == card


def save_seed_responsibilities(client):
    imported = client.post(
        "/posting/import", json={"kind": "text", "text": "Verkehrsforschung (DEMO)"}
    )
    assert imported.status_code == 201, imported.text
    posting = make_posting_details().model_dump(mode="json")
    posting["role_content"]["responsibilities"] = [
        {"value": "  Planung und Analyse  ", "origin": "source"},
        {"value": "  Planung und Analyse  ", "origin": "user_defined"},
        {"value": "Teams unterstützen", "origin": "source"},
    ]
    saved = client.post("/posting/card", json={
        "import_key": imported.json()["import_key"], "posting": posting,
    })
    assert saved.status_code == 201, saved.text
    return saved.json()


def test_legacy_responsibility_edit_preserves_current_occurrences(tmp_path):
    path = tmp_path / "tracer.db"
    with TestClient(create_app(database_path=path)) as client:
        original = save_seed_responsibilities(client)
        endpoint = f"/posting/card/{original['card_key']}"
        first, second, _ = original["posting"]["role_content"]["responsibilities"]
        new_item = "Schienenverkehrsdaten auswerten"
        updated = client.patch(endpoint, json={
            **make_card_update_request(responsibilities=[first["value"], second["value"], new_item]),
            "expected_revision": 0,
        })
        assert updated.status_code == 200, updated.text
        assert updated.json()["posting"]["role_content"]["responsibilities"] == [
            first, second, {"value": new_item, "origin": "user_defined"},
        ]
        assert client.get(f"{endpoint}/original").json() == original


def test_responsibility_indices_keep_duplicate_origins_on_reorder_and_removal(tmp_path):
    database_path = tmp_path / "tracer.db"
    with TestClient(create_app(database_path=database_path)) as client:
        original = save_seed_responsibilities(client)
        endpoint = f"/posting/card/{original['card_key']}"
        first, second, third = original["posting"]["role_content"]["responsibilities"]
        unchanged_strings = [first["value"], second["value"], third["value"]]
        body = {
            **make_card_update_request(responsibilities=unchanged_strings),
            "changed_fields": ["responsibilities"],
            "expected_revision": 0,
        }
        before = database_path.read_bytes()
        replay = client.patch(endpoint, json={**body, "responsibility_indices": [0, 1, 2]})
        assert (replay.status_code, replay.json()) == (200, original)
        assert database_path.read_bytes() == before

        reordered = client.patch(endpoint, json={**body, "responsibility_indices": [1, 0, 2]})
        assert reordered.status_code == 200, reordered.text
        assert reordered.json()["revision"] == 1
        assert reordered.json()["posting"]["role_content"]["responsibilities"] == [second, first, third]

        replaced = client.patch(endpoint, json={
            **make_card_update_request(responsibilities=[second["value"], third["value"]]),
            "changed_fields": ["responsibilities"],
            "responsibility_indices": [0, None],
            "expected_revision": 1,
        })
        assert replaced.status_code == 200, replaced.text
        assert replaced.json()["revision"] == 2
        assert replaced.json()["posting"]["role_content"]["responsibilities"] == [
            second, {**third, "origin": "user_defined"},
        ]
        assert client.get(f"{endpoint}/original").json() == original

    with TestClient(create_app(database_path=database_path)) as reopened:
        assert reopened.get(endpoint).json() == replaced.json()
        assert reopened.get(f"{endpoint}/original").json() == original


def test_responsibility_indices_reject_unverifiable_inputs_without_writes(tmp_path):
    database_path = tmp_path / "tracer.db"
    with TestClient(create_app(database_path=database_path)) as client:
        original = save_seed_responsibilities(client)
        endpoint = f"/posting/card/{original['card_key']}"
        value = original["posting"]["role_content"]["responsibilities"][0]["value"]
        body = {
            **make_card_update_request(responsibilities=[value, value.strip()]),
            "changed_fields": ["responsibilities"],
            "expected_revision": 0,
        }
        before = database_path.read_bytes()
        for indices in ([0], [0, 0], [True, None], [-1, None], [9, None], [0, 1]):
            rejected = client.patch(endpoint, json={**body, "responsibility_indices": indices})
            assert rejected.status_code == 422, rejected.text
        outside_intent = client.patch(endpoint, json={
            **body, "responsibility_indices": [0, None], "changed_fields": ["user_notes"],
        })
        assert outside_intent.status_code == 422, outside_intent.text
        stale = client.patch(endpoint, json={
            **body, "responsibility_indices": [0, 1], "expected_revision": 1,
        })
        assert (stale.status_code, stale.json()) == (409, {"detail": "posting.card_revision_conflict"})
        assert database_path.read_bytes() == before
        assert client.get(endpoint).json() == original
