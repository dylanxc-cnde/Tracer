from typing import TYPE_CHECKING

from tracer.errors.settings_errors import (
    UserSettingsBaselineRequired,
    UserSettingsRevisionConflict,
)

from ..models import AppSettings, UserSettings
from ..settings_store import SettingsStore

if TYPE_CHECKING:
    from tracer.api.models.settings_models import UpdateUserSettingsRequest


class UpdateUserSettingsService:
    def __init__(self, store: SettingsStore):
        self._settings_store = store

    def update(self, request: "UpdateUserSettingsRequest") -> AppSettings:
        return self.update_with_profile_revision(request)[0]

    def update_with_profile_revision(
        self, request: "UpdateUserSettingsRequest", *, expected_file: str | None = None,
    ) -> tuple[AppSettings, int]:
        fields = request.model_fields_set - {"expected"}
        expected = request.expected
        if expected is None and len(fields) > 1:
            raise UserSettingsBaselineRequired("Reload the profile before saving these fields.")

        def apply(current: UserSettings) -> UserSettings:
            if expected is not None and any(
                getattr(current, field) != getattr(expected, field) for field in fields
            ):
                raise UserSettingsRevisionConflict("Saved profile fields changed. Read them before retrying.")
            changes = {field: getattr(request, field) for field in fields}
            return UserSettings.model_validate({**current.model_dump(), **changes})

        return self._settings_store.update_user(apply, expected_file=expected_file)
