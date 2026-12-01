from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from tracer.api.app import create_app
from tracer.api.models.posting_models import UpdateCompensationEntryRequest
from tracer.postings import PostingCard, PostingDetails
from tracer.postings.stores.posting_card_store import PostingCardStore

from tests.api.factories import (
    card_content,
    patch_current_card,
    make_card_update_request,
    make_posting_details,
)


def legacy_card_content(card):
    content = card_content(card)
    content.pop("compensation_lineage", None)
    return content


def make_compensation_entry(**changes):
    entry = {
        "compensation_type": "base_salary",
        "minimum_amount": 18.5,
        "maximum_amount": 20,
        "currency": "EUR",
        "period": "hour",
        "pay_basis": "gross",
        "applicable_groups": ["Bachelor"],
        "payment_conditions": None,
    }
    entry.update(changes)
    return entry


@pytest.mark.parametrize(
    ("new_entries", "expected_origins", "retained_source"),
    [
        ([make_compensation_entry()], ["source"], True),
        ([make_compensation_entry(minimum_amount=19)], ["user_defined"], False),
        (
            [
                make_compensation_entry(
                    minimum_amount=22, maximum_amount=25, applicable_groups=["Master"]
                ),
                make_compensation_entry(),
            ],
            ["user_defined", "source"],
            True,
        ),
        ([make_compensation_entry(), make_compensation_entry()], ["source", "user_defined"], True),
        (
            [
                make_compensation_entry(compensation_type="bonus", period="one_time"),
                make_compensation_entry(compensation_type="bonus", period="year"),
                make_compensation_entry(compensation_type="allowance", currency="Credits"),
                make_compensation_entry(compensation_type="other", pay_basis="net"),
            ],
            ["user_defined"] * 4,
            False,
        ),
        (
            [make_compensation_entry(
                minimum_amount=None, maximum_amount=None, currency=None,
                period=None, pay_basis="unknown", applicable_groups=["Student"],
                payment_conditions="After probation",
            )],
            ["user_defined"],
            False,
        ),
        ([make_compensation_entry(minimum_amount=0, maximum_amount=0)], ["user_defined"], False),
        ([make_compensation_entry(minimum_amount=None)], ["user_defined"], False),
        ([make_compensation_entry(maximum_amount=None)], ["user_defined"], False),
        ([], [], False),
    ],
)
def test_http_updates_and_restores_compensation_entries(
    tmp_path, new_entries, expected_origins, retained_source
):
    database_path = tmp_path / "tracer.db"
    posting = make_posting_details().model_dump(mode="json")
    original_entries = [
        {**make_compensation_entry(), "origin": "source"},
        {
            **make_compensation_entry(minimum_amount=22, maximum_amount=25, applicable_groups=["Master"]),
            "origin": "user_defined",
        },
    ]
    posting["compensation"] = {
        "source": {
            "excerpts": ["Hourly pay depends on the degree program."],
            "source_urls": ["https://example.com/jobs/pay"],
        },
        "entries": original_entries,
        "benefits": [{"value": "Training budget", "origin": "source"}],
        "vacation_days": {"value": 30, "origin": "source"},
    }
    card = PostingCard(import_key=uuid4(), posting=PostingDetails.model_validate(posting))
    store = PostingCardStore(database_path)
    store.add(card)
    request = make_card_update_request()
    request["compensation_entries"] = new_entries
    request["benefits"] = ["Training budget"]
    request["vacation_days"] = 30

    with TestClient(create_app(database_path=database_path)) as client:
        response = patch_current_card(client, f"/posting/card/{card.card_key}", json=request)
        assert response.status_code == 200
        expected = card.model_dump(mode="json")
        expected["posting"]["compensation"]["entries"] = [
            {**entry, "origin": origin}
            for entry, origin in zip(new_entries, expected_origins, strict=True)
        ]
        saved = response.json()
        assert legacy_card_content(saved) == card_content(expected)
        lineage = saved["compensation_lineage"]
        assert len(lineage) == len(new_entries)
        assert client.get(f"/posting/card/{card.card_key}").json() == saved
        assert store.get_by_card_key(card.card_key) == PostingCard.model_validate(saved)

        request["posting_alias"] = "After editing salary"
        expected["posting_alias"] = request["posting_alias"]
        response = patch_current_card(client, f"/posting/card/{card.card_key}", json=request)
        assert response.status_code == 200
        assert legacy_card_content(response.json()) == card_content(expected)
        assert response.json()["compensation_lineage"] == lineage

        request["compensation_entries"] = [
            entry.model_dump(mode="json", exclude={"origin"})
            for entry in card.posting.compensation.entries
        ]
        response = patch_current_card(client, f"/posting/card/{card.card_key}", json=request)
        # Putting the same values back cannot restore a removed row's origin.
        final_salary = original_entries[0] if retained_source else {**original_entries[0], "origin": "user_defined"}
        expected["posting"]["compensation"]["entries"] = [final_salary, original_entries[1]]
        assert response.status_code == 200
        assert legacy_card_content(response.json()) == card_content(expected)
        assert len(response.json()["compensation_lineage"]) == len(original_entries)
        assert store.get_original_by_card_key(card.card_key) == card
        assert client.get(f"/posting/card/{card.card_key}/original").json() == card.model_dump(mode="json")


@pytest.mark.parametrize(
    "invalid_entries",
    [
        None, "Salary", {}, [None], [{}],
        [make_compensation_entry(minimum_amount=-1)],
        [make_compensation_entry(maximum_amount=-1)],
        [make_compensation_entry(minimum_amount=30, maximum_amount=20)],
        [make_compensation_entry(minimum_amount=True)],
        [make_compensation_entry(maximum_amount="20")],
        [make_compensation_entry(compensation_type="salary")],
        [make_compensation_entry(period="day")],
        [make_compensation_entry(pay_basis="taxed")],
        [make_compensation_entry(currency=42)],
        [make_compensation_entry(applicable_groups="Bachelor")],
        [make_compensation_entry(applicable_groups=[1])],
        [make_compensation_entry(payment_conditions=42)],
        [make_compensation_entry(origin="source")],
        [make_compensation_entry(source={"excerpts": [], "source_urls": []})],
        [make_compensation_entry(id="draft-only-id")],
    ],
)
def test_http_rejects_invalid_compensation_without_changing_storage(tmp_path, invalid_entries):
    database_path = tmp_path / "tracer.db"
    card = PostingCard(import_key=uuid4(), posting=make_posting_details())
    store = PostingCardStore(database_path)
    store.add(card)
    request = make_card_update_request()
    request["compensation_entries"] = invalid_entries
    with TestClient(create_app(database_path=database_path)) as client:
        response = patch_current_card(client, f"/posting/card/{card.card_key}", json=request)
        assert response.status_code == 422
    assert store.get_by_card_key(card.card_key) == card
    assert store.get_original_by_card_key(card.card_key) == card


def test_http_requires_compensation_entries_in_update(tmp_path):
    database_path = tmp_path / "tracer.db"
    card = PostingCard(import_key=uuid4(), posting=make_posting_details())
    store = PostingCardStore(database_path)
    store.add(card)
    request = make_card_update_request()
    del request["compensation_entries"]
    with TestClient(create_app(database_path=database_path)) as client:
        response = patch_current_card(client, f"/posting/card/{card.card_key}", json=request)
        assert response.status_code == 422
        assert any(error["loc"] == ["body", "compensation_entries"] for error in response.json()["detail"])
    assert store.get_by_card_key(card.card_key) == card


def test_bonus_update_keeps_current_compensation_occurrences_and_source(tmp_path):
    database_path = tmp_path / "tracer.db"
    posting = make_posting_details().model_dump(mode="json")
    compensation = posting["compensation"]
    compensation["source"]["excerpts"] = ["18.50 to 20 per hour, plus a bonus."]
    salary = make_compensation_entry(currency="  EUR  ", applicable_groups=[" Ausbildung ", ""])
    bonus = make_compensation_entry(compensation_type="bonus", period="one_time", payment_conditions="")
    compensation["entries"] = [
        {**salary, "origin": "source"}, {**salary, "origin": "user_defined"}, {**bonus, "origin": "source"},
    ]
    card = PostingCard(import_key=uuid4(), posting=PostingDetails.model_validate(posting))
    PostingCardStore(database_path).add(card)
    path = f"/posting/card/{card.card_key}"
    corrected = {**bonus, "maximum_amount": 25}
    update = make_card_update_request(
        expected_revision=0, changed_fields=["compensation_entries"],
        compensation_entries=[salary, salary, corrected],
    )

    with TestClient(create_app(database_path=database_path)) as client:
        response = client.patch(path, json=update)
        assert response.status_code == 200, response.text
        assert response.json()["posting"]["compensation"] == {
            **compensation,
            "entries": [*compensation["entries"][:2], {**corrected, "origin": "user_defined"}],
        }
        assert client.get(path).json() == response.json()
        assert client.get(f"{path}/original").json() == card.model_dump(mode="json")


@pytest.mark.parametrize("edited_index", [0, 1])
def test_edit_equal_compensation_keeps_the_other_row_origin(tmp_path, edited_index):
    database_path = tmp_path / "tracer.db"
    posting = make_posting_details().model_dump(mode="json")
    salary = make_compensation_entry(maximum_amount=20)
    compensation = posting["compensation"]
    compensation["source"]["excerpts"] = ["The payroll entry sets an hourly maximum of 20."]
    compensation["entries"] = [{**salary, "origin": "source"}, {**salary, "origin": "user_defined"}]
    original = PostingCard(import_key=uuid4(), posting=PostingDetails.model_validate(posting))
    PostingCardStore(database_path).add(original)
    path = f"/posting/card/{original.card_key}"
    expected_entries = list(compensation["entries"])
    expected_entries[edited_index] = {**salary, "maximum_amount": 21, "origin": "user_defined"}
    entries = [salary, salary]
    entries[edited_index] = {**salary, "maximum_amount": 21}
    update = make_card_update_request(
        expected_revision=0, changed_fields=["compensation_entries"], compensation_entries=entries,
    )

    with TestClient(create_app(database_path=database_path)) as client:
        response = client.patch(path, json=update)
        assert response.status_code == 200, response.text

    with TestClient(create_app(database_path=database_path)) as reopened:
        readback = reopened.get(path).json()
        assert readback == response.json()
        assert readback["posting"]["compensation"] == {**compensation, "entries": expected_entries}
        assert reopened.get(f"{path}/original").json() == original.model_dump(mode="json")


def seed_equal_compensation_rows(database_path):
    salary = make_compensation_entry(currency="  EUR  ", applicable_groups=[" Ausbildung ", ""])
    posting = make_posting_details().model_dump(mode="json")
    posting["compensation"]["source"]["excerpts"] = ["18.50 to 20 per hour."]
    posting["compensation"]["entries"] = [{**salary, "origin": origin} for origin in ("source", "user_defined")]
    card = PostingCard(import_key=uuid4(), posting=PostingDetails.model_validate(posting))
    PostingCardStore(database_path).add(card)
    return card, salary


@pytest.mark.parametrize(
    ("retained", "origin"), [([1], "user_defined"), ([0], "source"), (None, "source")]
)
def test_compensation_indices_keep_the_exact_equal_survivor(tmp_path, retained, origin):
    database_path = tmp_path / "tracer.db"
    card, salary = seed_equal_compensation_rows(database_path)
    path = f"/posting/card/{card.card_key}"
    update = make_card_update_request(
        expected_revision=0, changed_fields=["compensation_entries"], compensation_entries=[salary],
    )
    if retained is not None:
        update["compensation_indices"] = retained

    with TestClient(create_app(database_path=database_path)) as client:
        response = client.patch(path, json=update)
        assert response.status_code == 200, response.text
        assert response.json()["revision"] == 1

    with TestClient(create_app(database_path=database_path)) as reopened:
        readback = reopened.get(path).json()
        assert readback == response.json()
        original_compensation = card.model_dump(mode="json")["posting"]["compensation"]
        assert readback["posting"]["compensation"] == {
            **original_compensation, "entries": [{**salary, "origin": origin}],
        }
        lineage, = readback["compensation_lineage"]
        if retained is None:
            assert lineage["key"].startswith("added:")
            assert lineage["original"] is None
        else:
            assert lineage == {"key": f"row:{retained[0]}", "original": {**salary, "origin": origin}}
        assert reopened.get(f"{path}/original").json() == card.model_dump(mode="json")


def test_compensation_indices_guard_the_current_revision_and_row_bounds(tmp_path):
    database_path = tmp_path / "tracer.db"
    card, salary = seed_equal_compensation_rows(database_path)
    path = f"/posting/card/{card.card_key}"
    update = make_card_update_request(
        expected_revision=0, changed_fields=["compensation_entries"], compensation_entries=[salary, salary],
    )
    with TestClient(create_app(database_path=database_path)) as client:
        for indices in ([0], [0, 0], [-1, 1], [True, 1], ["0", 1]):
            invalid = client.patch(path, json={**update, "compensation_indices": indices})
            assert invalid.status_code == 422, invalid.text
        out_of_bounds = client.patch(path, json={**update, "compensation_indices": [0, 2]})
        assert (out_of_bounds.status_code, out_of_bounds.json()) == (
            422, {"detail": "posting.compensation_baseline_invalid"},
        )
        no_intent = client.patch(path, json={
            **update, "changed_fields": ["user_notes"], "compensation_indices": [0, 1],
        })
        assert no_intent.status_code == 422, no_intent.text
        missing = client.patch(path, json={**update, "expected_revision": None, "compensation_indices": [0, 1]})
        assert (missing.status_code, missing.json()) == (409, {"detail": "posting.card_revision_required"})
        stale = client.patch(path, json={**update, "expected_revision": 1, "compensation_indices": [0, 1]})
        assert (stale.status_code, stale.json()) == (409, {"detail": "posting.card_revision_conflict"})
        assert client.get(path).json() == card.model_dump(mode="json")

        unchanged = client.patch(path, json={**update, "compensation_indices": [0, 1]})
        assert unchanged.status_code == 200, unchanged.text
        assert unchanged.json() == card.model_dump(mode="json")
        reordered = client.patch(path, json={**update, "compensation_indices": [1, 0]})
        assert reordered.status_code == 200, reordered.text
        assert reordered.json()["revision"] == 1
        assert [entry["origin"] for entry in reordered.json()["posting"]["compensation"]["entries"]] == [
            "user_defined", "source",
        ]
        assert client.get(path).json() == reordered.json()


def test_compensation_indices_distinguish_new_entries_from_restoring_edited_entries(tmp_path):
    database_path = tmp_path / "tracer.db"
    card, salary = seed_equal_compensation_rows(database_path)
    path = f"/posting/card/{card.card_key}"
    edited_salary = {**salary, "maximum_amount": 25}
    update = make_card_update_request(
        expected_revision=0, changed_fields=["compensation_entries"], compensation_entries=[edited_salary, salary, salary],
        compensation_indices=[0, 1, None],
    )
    with TestClient(create_app(database_path=database_path)) as client:
        edited = client.patch(path, json=update)
        assert edited.status_code == 200, edited.text
        assert edited.json()["posting"]["compensation"]["entries"] == [
            {**entry, "origin": "user_defined"} for entry in (edited_salary, salary, salary)
        ]
        restored = client.patch(path, json={
            **update, "expected_revision": 1, "compensation_entries": [salary, salary, salary],
            "compensation_indices": [0, 1, 2],
        })
        assert restored.status_code == 200, restored.text
        assert restored.json()["posting"]["compensation"]["entries"] == [
            {**salary, "origin": origin} for origin in ("source", "user_defined", "user_defined")
        ]
        edited_addition = client.patch(path, json={
            **update, "expected_revision": 2,
            "compensation_entries": [salary, salary, edited_salary],
            "compensation_indices": [0, 1, 2],
        })
        assert edited_addition.status_code == 200, edited_addition.text
        restored_addition = client.patch(path, json={
            **update, "expected_revision": 3,
            "compensation_entries": [salary, salary, salary],
            "compensation_indices": [0, 1, 2],
        })
        assert restored_addition.status_code == 200, restored_addition.text
        assert restored_addition.json()["posting"]["compensation"]["entries"] == [
            {**salary, "origin": origin} for origin in ("source", "user_defined", "user_defined")
        ]
        assert restored_addition.json()["compensation_lineage"] == edited.json()["compensation_lineage"]
        assert restored_addition.json()["compensation_lineage"][2]["original"] is None
        assert client.get(f"{path}/original").json() == card.model_dump(mode="json")


@pytest.mark.parametrize(("edited_index", "new_order"), [(0, [1, 0]), (1, [0, 1])])
def test_restoring_equal_compensation_rows_uses_each_original_occurrence(tmp_path, edited_index, new_order):
    database_path = tmp_path / "tracer.db"
    card, salary = seed_equal_compensation_rows(database_path)
    path = f"/posting/card/{card.card_key}"
    entries = [salary, salary]
    entries[edited_index] = {**salary, "maximum_amount": 22}
    update = make_card_update_request(
        expected_revision=0,
        changed_fields=["compensation_entries"],
        compensation_entries=entries,
        compensation_indices=[0, 1],
    )
    with TestClient(create_app(database_path=database_path)) as client:
        edited = client.patch(path, json=update)
        assert edited.status_code == 200, edited.text
        assert edited.json()["posting"]["compensation"]["entries"][edited_index]["origin"] == "user_defined"

        reordered = client.patch(path, json={
            **update, "expected_revision": 1,
            "compensation_entries": [entries[index] for index in new_order],
            "compensation_indices": new_order,
        })
        assert reordered.status_code == 200, reordered.text
        lineage = reordered.json()["compensation_lineage"]
        assert lineage == [edited.json()["compensation_lineage"][index] for index in new_order]

    with TestClient(create_app(database_path=database_path)) as reopened:
        restored = reopened.patch(path, json={
            **update, "expected_revision": reordered.json()["revision"],
            "compensation_entries": [salary, salary],
            "compensation_indices": [0, 1],
        })
        assert restored.status_code == 200, restored.text
        expected_origins = [card.posting.compensation.entries[index].origin for index in new_order]
        stored_entries = restored.json()["posting"]["compensation"]["entries"]
        assert [entry["origin"] for entry in stored_entries] == expected_origins
        assert restored.json()["compensation_lineage"] == lineage
        assert [row["original"] for row in lineage] == stored_entries
        assert reopened.get(path).json() == restored.json()
        assert reopened.get(f"{path}/original").json() == card.model_dump(mode="json")


@pytest.mark.parametrize("changed_fields", [None, ["user_notes"]])
def test_notes_save_preserves_an_older_inverted_compensation_range(tmp_path, changed_fields):
    database_path = tmp_path / "tracer.db"
    old_entry = make_compensation_entry(minimum_amount=28.5, maximum_amount=20)
    posting = make_posting_details().model_dump(mode="json")
    posting["compensation"]["entries"] = [{"origin": "source", **old_entry}]
    historical = PostingCard(import_key=uuid4(), posting=PostingDetails.model_validate(posting))
    PostingCardStore(database_path).add(historical)
    path = f"/posting/card/{historical.card_key}"
    notes = "Vor dem Gespräch nach der Vergütung fragen (DEMO)"
    body = make_card_update_request(compensation_entries=[old_entry], user_notes=notes)
    if changed_fields is not None:
        body["changed_fields"] = changed_fields

    with TestClient(create_app(database_path=database_path)) as client:
        original = client.get(f"{path}/original").json()
        saved = client.patch(path, json={**body, "expected_revision": 0})
        assert saved.status_code == 200, saved.text
        assert saved.json()["revision"] == 1
        assert saved.json()["user_notes"] == notes
        assert saved.json()["posting"]["compensation"] == posting["compensation"]

        before = database_path.read_bytes()
        invalid = {**body, "changed_fields": ["compensation_entries"], "expected_revision": 1}
        explicit_inversion = client.patch(path, json=invalid)
        assert (explicit_inversion.status_code, explicit_inversion.json()) == (
            422, {"detail": "posting.compensation_range_invalid"},
        )
        invalid_type = client.patch(path, json={
            **body, "expected_revision": 1,
            "compensation_entries": [{**old_entry, "minimum_amount": "28.5"}],
        })
        assert invalid_type.status_code == 422
        stale = client.patch(path, json={**invalid, "expected_revision": 0})
        assert (stale.status_code, stale.json()) == (409, {"detail": "posting.card_revision_conflict"})
        assert database_path.read_bytes() == before

        after = client.patch(path, json={
            **invalid,
            "compensation_entries": [{**old_entry, "maximum_amount": 31}],
        })
        assert after.status_code == 200, after.text
        assert after.json()["revision"] == 2
        assert after.json()["user_notes"] == notes
        assert after.json()["posting"]["compensation"]["entries"] == [
            {**old_entry, "maximum_amount": 31, "origin": "user_defined"}
        ]
        assert client.get(f"{path}/original").json() == original

    with TestClient(create_app(database_path=database_path)) as reopened:
        assert reopened.get(path).json() == after.json()
        assert reopened.get(f"{path}/original").json() == original


def test_create_card_rejects_a_new_inverted_range(tmp_path):
    with TestClient(create_app(database_path=tmp_path / "tracer.db")) as client:
        imported = client.post("/posting/import", json={"kind": "text", "text": "Vergütung (DEMO)"})
        assert imported.status_code == 201, imported.text
        posting = make_posting_details().model_dump(mode="json")
        posting["compensation"]["entries"] = [
            {"origin": "source", **make_compensation_entry(minimum_amount=29, maximum_amount=20)}
        ]
        body = {"import_key": imported.json()["import_key"], "posting": posting}
        rejected = client.post("/posting/card", json=body)
        assert (rejected.status_code, rejected.json()) == (
            422, {"detail": "posting.compensation_range_invalid"},
        )
        assert client.get("/posting/card").json() == []
        posting["compensation"]["entries"][0]["maximum_amount"] = 31
        accepted = client.post("/posting/card", json=body)
        assert accepted.status_code == 201, accepted.text


@pytest.mark.parametrize("amount", [float("nan"), float("inf"), float("-inf")])
@pytest.mark.parametrize("bound", ["minimum_amount", "maximum_amount"])
def test_compensation_update_rejects_non_finite_amounts(bound, amount):
    with pytest.raises(ValidationError):
        UpdateCompensationEntryRequest.model_validate(make_compensation_entry(**{bound: amount}))


def seed_legacy_lineage_card(database_path, entries):
    posting = make_posting_details().model_dump(mode="json")
    posting["compensation"]["entries"] = entries
    card = PostingCard(import_key=uuid4(), posting=PostingDetails.model_validate(posting))
    PostingCardStore(database_path).add(card)
    return card


def test_legacy_compensation_deletion_keeps_the_survivors_original_occurrence(tmp_path):
    database_path = tmp_path / "tracer.db"
    manual = make_compensation_entry(maximum_amount=22)
    source = make_compensation_entry(maximum_amount=20)
    first = {**manual, "origin": "user_defined"}
    original_entry = {**source, "origin": "source"}
    card = seed_legacy_lineage_card(database_path, [first, original_entry])
    path = f"/posting/card/{card.card_key}"
    with TestClient(create_app(database_path=database_path)) as client:
        baseline = client.get(path).json()
        no_op = client.patch(path, json=make_card_update_request(
            expected_revision=0, compensation_entries=[manual, source],
        ))
        assert no_op.status_code == 200, no_op.text
        assert no_op.json() == baseline
        assert "compensation_lineage" not in baseline
        removed = client.patch(path, json=make_card_update_request(
            expected_revision=0, compensation_entries=[source],
        ))
        assert removed.status_code == 200, removed.text
        assert removed.json()["revision"] == 1
        assert removed.json()["posting"]["compensation"]["entries"] == [original_entry]

    with TestClient(create_app(database_path=database_path)) as reopened:
        edited_value = {**source, "maximum_amount": 25}
        response = reopened.patch(path, json=make_card_update_request(
            expected_revision=1, changed_fields=["compensation_entries"],
            compensation_entries=[edited_value], compensation_indices=[0],
        ))
        assert response.status_code == 200, response.text
        edited = response.json()
        assert edited["revision"] == 2
        assert edited["posting"]["compensation"]["entries"] == [{**edited_value, "origin": "user_defined"}]
        assert edited["compensation_lineage"] == [{"key": "row:1", "original": original_entry}]
        assert removed.json()["compensation_lineage"] == edited["compensation_lineage"]
        assert reopened.get(path).json() == edited
        assert reopened.get(f"{path}/original").json() == baseline


def test_legacy_reentry_of_deleted_salary_stays_manual_after_reopen(tmp_path):
    database_path = tmp_path / "tracer.db"
    salary = make_compensation_entry(maximum_amount=20)
    bonus = make_compensation_entry(compensation_type="bonus", maximum_amount=31)
    original = [{**salary, "origin": "source"}, {**bonus, "origin": "source"}]
    card = seed_legacy_lineage_card(database_path, original)
    path = f"/posting/card/{card.card_key}"

    with TestClient(create_app(database_path=database_path)) as first:
        removed = first.patch(path, json=make_card_update_request(
            expected_revision=0, compensation_entries=[bonus],
        ))
        assert removed.status_code == 200, removed.text
        assert removed.json()["compensation_lineage"] == [{"key": "row:1", "original": original[1]}]

    with TestClient(create_app(database_path=database_path)) as reopened:
        restored_values = reopened.patch(path, json=make_card_update_request(
            expected_revision=1, compensation_entries=[salary, bonus],
        ))
        assert restored_values.status_code == 200, restored_values.text
        saved = restored_values.json()
        assert saved["revision"] == 2
        assert saved["posting"]["compensation"]["entries"] == [{**salary, "origin": "user_defined"}, original[1]]
        new_row, kept_row = saved["compensation_lineage"]
        assert new_row["key"].startswith("added:") and new_row["original"] is None
        assert kept_row == {"key": "row:1", "original": original[1]}
        assert reopened.get(path).json() == saved
        assert reopened.get(f"{path}/original").json() == card.model_dump(mode="json")


def test_modern_compensation_restores_source_after_unambiguous_legacy_amount_edit(tmp_path):
    database_path = tmp_path / "tracer.db"
    source = make_compensation_entry(maximum_amount=20)
    original_entry = {**source, "origin": "source"}
    card = seed_legacy_lineage_card(database_path, [original_entry])
    path = f"/posting/card/{card.card_key}"
    with TestClient(create_app(database_path=database_path)) as client:
        amended = {**source, "maximum_amount": 26}
        legacy = client.patch(path, json=make_card_update_request(
            expected_revision=0, compensation_entries=[amended],
        ))
        assert legacy.status_code == 200, legacy.text
        assert legacy.json()["revision"] == 1
        assert legacy.json()["posting"]["compensation"]["entries"] == [{**amended, "origin": "user_defined"}]

    with TestClient(create_app(database_path=database_path)) as reopened:
        result = reopened.patch(path, json=make_card_update_request(
            expected_revision=1, changed_fields=["compensation_entries"],
            compensation_entries=[source], compensation_indices=[0],
        ))
        assert result.status_code == 200, result.text
        restored = result.json()
        assert restored["revision"] == 2
        assert restored["posting"]["compensation"]["entries"] == [original_entry]
        assert restored["compensation_lineage"] == [{"key": "row:0", "original": original_entry}]
        assert legacy.json()["compensation_lineage"] == restored["compensation_lineage"]
        assert reopened.get(path).json() == restored
        assert reopened.get(f"{path}/original").json() == card.model_dump(mode="json")


@pytest.mark.parametrize("replacement", ["multiple_amounts", "changed_terms"])
def test_legacy_compensation_replacements_do_not_borrow_originals(tmp_path, replacement):
    database_path = tmp_path / "tracer.db"
    originals = [make_compensation_entry(maximum_amount=20)]
    if replacement == "multiple_amounts":
        originals.append(make_compensation_entry(maximum_amount=30))
        amended = [{**entry, "maximum_amount": entry["maximum_amount"] + 5} for entry in originals]
    else:
        amended = [{**originals[0], "period": "month"}]
    original_entries = [{**entry, "origin": "source"} for entry in originals]
    card = seed_legacy_lineage_card(database_path, original_entries)
    path = f"/posting/card/{card.card_key}"
    with TestClient(create_app(database_path=database_path)) as client:
        replaced = client.patch(path, json=make_card_update_request(
            expected_revision=0, compensation_entries=amended,
        ))
        assert replaced.status_code == 200, replaced.text
        rows = replaced.json()["compensation_lineage"]
        assert len(rows) == len(amended)
        assert all(row["key"].startswith("added:") and row["original"] is None for row in rows)

        exact_values = client.patch(path, json=make_card_update_request(
            expected_revision=1, changed_fields=["compensation_entries"],
            compensation_entries=originals, compensation_indices=list(range(len(originals))),
        ))
        assert exact_values.status_code == 200, exact_values.text
        assert exact_values.json()["compensation_lineage"] == rows
        assert exact_values.json()["posting"]["compensation"]["entries"] == [
            {**entry, "origin": "user_defined"} for entry in originals
        ]
        assert client.get(f"{path}/original").json() == card.model_dump(mode="json")


def test_legacy_bonus_edit_keeps_both_tracked_equal_salary_rows(tmp_path):
    database_path = tmp_path / "tracer.db"
    salary = make_compensation_entry(maximum_amount=20)
    bonus = make_compensation_entry(compensation_type="bonus", maximum_amount=30)
    original = [
        {**salary, "origin": "source"}, {**salary, "origin": "user_defined"},
        {**bonus, "origin": "source"},
    ]
    card = seed_legacy_lineage_card(database_path, original)
    path = f"/posting/card/{card.card_key}"
    tracked_bonus = {**bonus, "maximum_amount": 31}
    updated_bonus = {**bonus, "maximum_amount": 32}

    with TestClient(create_app(database_path=database_path)) as client:
        tracked = client.patch(path, json=make_card_update_request(
            expected_revision=0, changed_fields=["compensation_entries"],
            compensation_entries=[salary, salary, tracked_bonus], compensation_indices=[0, 1, 2],
        ))
        assert tracked.status_code == 200, tracked.text
        lineage = [{"key": f"row:{index}", "original": entry} for index, entry in enumerate(original)]
        assert tracked.json()["compensation_lineage"] == lineage

        legacy = client.patch(path, json=make_card_update_request(
            expected_revision=1, compensation_entries=[salary, salary, updated_bonus],
        ))
        assert legacy.status_code == 200, legacy.text
        assert legacy.json()["revision"] == 2
        expected_entries = [*original[:2], {**updated_bonus, "origin": "user_defined"}]
        assert legacy.json()["posting"]["compensation"]["entries"] == expected_entries

    with TestClient(create_app(database_path=database_path)) as reopened:
        corrected = {**salary, "maximum_amount": 23}
        edited = reopened.patch(path, json=make_card_update_request(
            expected_revision=2, changed_fields=["compensation_entries"],
            compensation_entries=[corrected, salary, updated_bonus], compensation_indices=[0, 1, 2],
        ))
        assert edited.status_code == 200, edited.text
        assert edited.json()["revision"] == 3
        assert edited.json()["posting"]["compensation"]["entries"] == [
            {**corrected, "origin": "user_defined"}, *expected_entries[1:],
        ]
        restored = reopened.patch(path, json=make_card_update_request(
            expected_revision=3, changed_fields=["compensation_entries"],
            compensation_entries=[salary, salary, updated_bonus], compensation_indices=[0, 1, 2],
        ))
        assert restored.status_code == 200, restored.text
        assert restored.json()["revision"] == 4
        assert restored.json()["posting"]["compensation"]["entries"] == expected_entries
        assert restored.json()["compensation_lineage"] == legacy.json()["compensation_lineage"] == lineage
        assert reopened.get(path).json() == restored.json()
        assert reopened.get(f"{path}/original").json() == card.model_dump(mode="json")


def test_legacy_compensation_moved_duplicates_do_not_borrow_originals(tmp_path):
    database_path = tmp_path / "tracer.db"
    salary = make_compensation_entry(maximum_amount=20)
    bonus = make_compensation_entry(compensation_type="bonus", maximum_amount=31)
    original = [
        {**salary, "origin": "source"}, {**salary, "origin": "user_defined"},
        {**bonus, "origin": "source"},
    ]
    card = seed_legacy_lineage_card(database_path, original)
    path = f"/posting/card/{card.card_key}"
    with TestClient(create_app(database_path=database_path)) as client:
        moved = client.patch(path, json=make_card_update_request(
            expected_revision=0, compensation_entries=[salary, bonus, salary],
        ))
        assert moved.status_code == 200, moved.text
        returned = moved.json()
        assert returned["posting"]["compensation"]["entries"] == [original[0], original[2], original[1]]
        rows = returned["compensation_lineage"]
        assert all(rows[index]["key"].startswith("added:") and rows[index]["original"] is None for index in (0, 2))
        assert rows[1] == {"key": "row:2", "original": original[2]}
        assert client.get(path).json() == returned
        assert client.get(f"{path}/original").json() == card.model_dump(mode="json")
