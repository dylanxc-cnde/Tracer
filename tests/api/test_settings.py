import sqlite3
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from tracer.api.app import create_app
from tracer.settings.models import (
    AIProvider,
    AIProviderSettings,
    AISettings,
    AITaskSettings,
    AppSettings,
    UserSettings,
)
from tracer.settings.settings_store import SettingsStore


@pytest.fixture
def saved_settings(tmp_path):
    provider_key = UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
    settings = AppSettings(
        user=UserSettings(display_name="test_first_name test_last_name"),
        ai=AISettings(
            providers=(
                AIProviderSettings(
                    provider_key=provider_key,
                    provider=AIProvider.DEEPSEEK,
                    display_name="test_provider",
                    monthly_budget_usd=12.5,
                ),
            ),
            tasks=(
                AITaskSettings(
                    task="test_search", provider_key=provider_key, model="test_model"
                ),
            ),
        ),
    )
    SettingsStore(tmp_path / "tracer.sqlite3").save(settings)
    return settings


def test_get_settings_returns_defaults_without_saving(tmp_path):
    database_path = tmp_path / "tracer.sqlite3"

    with TestClient(create_app(database_path=database_path)) as client:
        response = client.get("/settings")

    assert response.status_code == 200
    assert response.json() == {
        "user": {"display_name": None},
        "ai": {"providers": [], "tasks": []},
    }
    assert SettingsStore(database_path).get() is None


def test_get_settings_returns_the_complete_saved_snapshot(tmp_path, saved_settings):
    with TestClient(create_app(database_path=tmp_path / "tracer.sqlite3")) as client:
        response = client.get("/settings")

    assert response.status_code == 200
    assert response.json() == saved_settings.model_dump(mode="json")
    assert response.json()["ai"]["providers"][0]["provider_key"] == (
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    )


def test_profile_confirmation_opts_in_to_explicit_unknown_identity(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with TestClient(create_app(database_path=database)) as client:
        query = {"include_identity": "true"}
        complete = {"display_name": None, "surname": None, "avatar_character": None}
        assert client.get("/settings", params=query).json()["user"] == complete
        assert client.get("/settings").json()["user"] == {"display_name": None}
        assert SettingsStore(database).get() is None

        identity = {"surname": "Neumann", "avatar_character": "É"}
        assert client.patch("/settings/user", json={
            **identity, "expected": dict.fromkeys(identity),
        }).status_code == 200
        cleared = client.patch(
            "/settings/user", params=query, json={
                **dict.fromkeys(identity), "expected": identity,
            },
        )
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["user"] == complete
        assert client.get("/settings", params=query).json() == cleared.json()
        assert client.get("/settings").json()["user"] == {"display_name": None}

    with TestClient(create_app(database_path=database)) as reopened:
        assert reopened.get("/settings", params=query).json()["user"] == complete
        assert reopened.get("/settings").json()["user"] == {"display_name": None}
    assert SettingsStore(database).get().user.model_dump() == {"display_name": None}


def test_profile_revision_tracks_the_committed_snapshot_without_changing_the_body(tmp_path, saved_settings):
    database = tmp_path / "tracer.sqlite3"
    origin = {"Origin": "http://127.0.0.1:5173"}
    revision = "x-tracer-profile-revision"
    with (
        TestClient(create_app(database_path=database)) as first,
        TestClient(create_app(database_path=database)) as second,
    ):
        original = first.get("/settings", headers=origin)
        assert original.json() == saved_settings.model_dump(mode="json")
        assert original.headers[revision] == "0"
        assert revision in original.headers["access-control-expose-headers"].lower()
        former = first.patch(
            "/settings/user", params={"include_identity": "true"}, headers=origin,
            json={"surname": "Bauer", "expected": {"surname": None}},
        )
        assert former.status_code == 200
        assert former.headers[revision] == "1"
        assert revision in former.headers["access-control-expose-headers"].lower()
        assert set(former.json()) == {"user", "ai"}
        assert former.json()["user"]["surname"] == "Bauer"
        later = second.patch(
            "/settings/user", json={"surname": "王明", "expected": {"surname": "Bauer"}},
        )
        assert later.status_code == 200
        assert later.headers[revision] == "2"
        no_change = second.patch(
            "/settings/user", json={"surname": "王明", "expected": {"surname": "王明"}},
        )
        assert no_change.headers[revision] == "2"
        stale = first.patch(
            "/settings/user", json={"surname": "Roth", "expected": {"surname": "Bauer"}},
        )
        assert stale.status_code == 409
        assert revision not in stale.headers

    with TestClient(create_app(database_path=database)) as reopened:
        current = reopened.get("/settings")
        assert current.headers[revision] == "2"
        assert current.json() == later.json()
        assert current.json()["user"]["surname"] == "王明"


def test_first_user_update_persists_across_app_instances(tmp_path):
    database_path = tmp_path / "tracer.sqlite3"

    with TestClient(create_app(database_path=database_path)) as client:
        response = client.patch(
            "/settings/user", json={"display_name": "  test_first_name test_last_name  "}
        )

    assert response.status_code == 200
    assert response.json() == {
        "user": {"display_name": "test_first_name test_last_name"},
        "ai": {"providers": [], "tasks": []},
    }
    with TestClient(create_app(database_path=database_path)) as client:
        read_response = client.get("/settings")

    assert read_response.status_code == 200
    assert read_response.json() == response.json()


def test_legacy_profile_editor_cannot_replace_a_newer_display_name(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with (
        TestClient(create_app(database_path=database)) as old,
        TestClient(create_app(database_path=database)) as new,
    ):
        assert old.patch("/settings/user", json={"display_name": "Alt"}).status_code == 200
        old_name = old.get("/settings").json()["user"]["display_name"]
        assert old_name == "Alt"
        latest = new.patch("/settings/user", json={"display_name": "Neu"})
        assert latest.status_code == 200
        rejected = old.patch("/settings/user", json={"display_name": old_name, "surname": "王"})

    with TestClient(create_app(database_path=database)) as reopened:
        assert reopened.get("/settings").json() == latest.json()
        assert rejected.status_code == 409
        assert rejected.json()["detail"]["code"] == "settings.user_baseline_required"


def test_unchanged_profile_fields_are_independent_and_conflicts_keep_values(tmp_path):
    database = tmp_path / "tracer.sqlite3"
    with (
        TestClient(create_app(database_path=database)) as first,
        TestClient(create_app(database_path=database)) as second,
    ):
        assert first.get("/settings").json()["user"] == {"display_name": None}
        assert second.get("/settings").json()["user"] == {"display_name": None}
        name = first.patch(
            "/settings/user", json={"display_name": "Neu", "expected": {"display_name": None}},
        )
        assert name.status_code == 200, name.text
        surname = second.patch(
            "/settings/user", json={"surname": "王", "expected": {"surname": None}},
        )
        assert surname.status_code == 200, surname.text
        assert surname.json()["user"] == {"display_name": "Neu", "surname": "王"}

        request = {
            "display_name": "Dritter Name", "surname": None,
            "expected": {"display_name": None, "surname": "王"},
        }
        stale = second.patch("/settings/user", json=request)
        assert stale.status_code == 409
        assert stale.json()["detail"]["code"] == "settings.user_revision_conflict"
        assert second.get("/settings").json() == surname.json()

    with TestClient(create_app(database_path=database)) as reopened:
        assert reopened.get("/settings").json() == surname.json()
        request["expected"]["display_name"] = "Neu"
        saved = reopened.patch("/settings/user", json=request)
        assert saved.status_code == 200, saved.text
        assert saved.json()["user"] == {"display_name": "Dritter Name"}


def test_optional_user_identity_persists_merges_legacy_updates_and_clears(
    tmp_path, saved_settings
):
    database_path = tmp_path / "tracer.sqlite3"
    identity = {
        "display_name": "明",
        "surname": "欧阳",
        "avatar_character": "e\u0301",
    }
    with TestClient(create_app(database_path=database_path)) as client:
        assert client.get("/settings").json()["user"] == {
            "display_name": "test_first_name test_last_name"
        }
        saved = client.patch(
            "/settings/user",
            json={
                **{field: f"  {value} " for field, value in identity.items()},
                "expected": {
                    "display_name": "test_first_name test_last_name",
                    "surname": None,
                    "avatar_character": None,
                },
            },
        )
        assert saved.status_code == 200
        assert saved.json() == {
            "user": identity,
            "ai": saved_settings.ai.model_dump(mode="json"),
        }

    with TestClient(create_app(database_path=database_path)) as client:
        assert client.get("/settings").json() == saved.json()
        old_update = client.patch("/settings/user", json={"display_name": "小明"})
        assert old_update.status_code == 200
        assert old_update.json()["user"] == {**identity, "display_name": "小明"}
        set_surname = client.patch("/settings/user", json={"surname": "  王  "})
        assert set_surname.status_code == 200
        assert set_surname.json()["user"] == {
            **identity,
            "display_name": "小明",
            "surname": "王",
        }
        clear_surname = client.patch("/settings/user", json={"surname": None})
        assert clear_surname.status_code == 200
        assert clear_surname.json()["user"] == {
            "display_name": "小明",
            "avatar_character": "e\u0301",
        }
        clear_avatar = client.patch(
            "/settings/user",
            json={"avatar_character": " \u200b\ufe0f "},
        )
        assert clear_avatar.status_code == 200
        assert clear_avatar.json()["user"] == {"display_name": "小明"}
        assert client.get("/settings").json() == clear_avatar.json()
    assert SettingsStore(database_path).get().ai == saved_settings.ai


@pytest.mark.parametrize("avatar", ["王", "e\u0301", "👩\u200d🎓", "🇩🇪"])
def test_user_update_accepts_a_single_visible_unicode_grapheme(tmp_path, avatar):
    with TestClient(create_app(database_path=tmp_path / "tracer.sqlite3")) as client:
        response = client.patch(
            "/settings/user", json={"avatar_character": avatar}
        )

    assert response.status_code == 200
    assert response.json()["user"] == {"display_name": None, "avatar_character": avatar}


@pytest.mark.parametrize(
    ("display_name", "expected"),
    [("test_updated_name", "test_updated_name"), (None, None), (" \t ", None)],
)
def test_user_update_preserves_ai_configuration(tmp_path, saved_settings, display_name, expected):
    database_path = tmp_path / "tracer.sqlite3"

    with TestClient(create_app(database_path=database_path)) as client:
        response = client.patch("/settings/user", json={"display_name": display_name})

    assert response.status_code == 200
    assert response.json()["user"] == {"display_name": expected}
    assert response.json()["ai"] == saved_settings.ai.model_dump(mode="json")
    assert SettingsStore(database_path).get() == AppSettings.model_validate(response.json())


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"display_name": 123},
        {"display_name": True},
        {"display_name": []},
        {"display_name": None, "ai": {"providers": [], "tasks": []}},
        {"display_name": None, "api_key": "test_api_key"},
        {"user": {"display_name": "test_updated_name"}},
        {"display_name": None, "surname": 42},
        {"display_name": None, "surname": "名" * 101},
        {"display_name": None, "avatar_character": True},
        {"display_name": None, "avatar_character": "王李"},
        {"display_name": None, "avatar_character": "e" + "\u0301" * 32},
        {"expected": {"display_name": "Alt"}},
        {"display_name": "Neu", "expected": None},
        {"display_name": "Neu", "expected": {}},
        {"display_name": "Neu", "expected": {"surname": None}},
        {"display_name": "Neu", "expected": {"display_name": None, "surname": None}},
        {"display_name": "Neu", "expected": {"display_name": 42}},
    ],
)
def test_user_update_rejects_invalid_requests_without_writing(tmp_path, saved_settings, payload):
    database_path = tmp_path / "tracer.sqlite3"

    with TestClient(create_app(database_path=database_path)) as client:
        response = client.patch("/settings/user", json=payload)

    assert response.status_code == 422
    assert SettingsStore(database_path).get() == saved_settings


def test_settings_requests_do_not_construct_an_ai_client(tmp_path, monkeypatch):
    def fail_ai_client(*args, **kwargs):
        pytest.fail("Settings routes must not construct an AI client")

    monkeypatch.setattr("tracer.api.postings.OpenAI", fail_ai_client)

    with TestClient(create_app(database_path=tmp_path / "tracer.sqlite3")) as client:
        assert client.get("/settings").status_code == 200
        assert client.patch("/settings/user", json={"display_name": None}).status_code == 200


@pytest.mark.parametrize("method", ["GET", "PATCH"])
def test_corrupt_saved_settings_return_server_error_without_overwriting(tmp_path, method):
    database_path = tmp_path / "tracer.sqlite3"
    app = create_app(database_path=database_path)
    connection = sqlite3.connect(database_path)
    try:
        connection.execute(
            "INSERT INTO app_settings(settings_key, payload_json) VALUES('app', ?)",
            ("test_invalid_json",),
        )
        connection.commit()

        with TestClient(app, raise_server_exceptions=False) as client:
            if method == "GET":
                response = client.get("/settings")
            else:
                response = client.patch("/settings/user", json={"display_name": "test_updated_name"})

        assert response.status_code == 500
        assert response.text == "Internal Server Error"
        assert connection.execute("SELECT payload_json FROM app_settings").fetchone() == (
            "test_invalid_json",
        )
    finally:
        connection.close()


def test_failed_save_returns_server_error_and_preserves_settings(tmp_path, saved_settings, monkeypatch):
    database_path = tmp_path / "tracer.sqlite3"

    def fail_save(self, connection, settings):
        raise sqlite3.OperationalError("test_write_failure")

    monkeypatch.setattr(SettingsStore, "_write", fail_save)

    with TestClient(create_app(database_path=database_path), raise_server_exceptions=False) as client:
        response = client.patch("/settings/user", json={"display_name": "test_updated_name"})
        read_response = client.get("/settings")

    assert response.status_code == 500
    assert response.text == "Internal Server Error"
    assert read_response.status_code == 200
    assert read_response.json() == saved_settings.model_dump(mode="json")
