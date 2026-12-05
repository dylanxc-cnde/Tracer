from datetime import date, datetime, timezone
from typing import Annotated, Literal, Self
from uuid import UUID

import regex
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    TypeAdapter,
    ValidationError,
    field_validator,
    model_validator,
)


ApplicationStatus = Literal["applied", "interviewing", "offer", "rejected", "withdrawn"]
EventKind = Literal["interview", "deadline", "other"]
ActivityKind = Literal[
    "card_saved", "card_updated", "task_completed", "application_recorded",
    "application_status_changed", "event_recorded", "event_adjusted",
]

# Match the frontend's visiblePostingText rule without changing saved text.
_VISIBLE_HOME_TEXT = TypeAdapter(
    Annotated[str, StringConstraints(pattern=r"[^\s\p{Default_Ignorable_Code_Point}]")]
)


def visible_home_text(value: str | None) -> str | None:
    if value is None:
        return None
    try:
        return _VISIBLE_HOME_TEXT.validate_python(value)
    except ValidationError:
        return None


class HomeModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, str_strip_whitespace=True)

    @field_validator("*", mode="after")
    @classmethod
    def utc_times(cls, value):
        if isinstance(value, datetime):
            if value.tzinfo is None or value.utcoffset() is None:
                raise ValueError("A timezone is required")
            return value.astimezone(timezone.utc)
        return value


class CreateTaskRequest(HomeModel):
    task_id: UUID
    title: str = Field(strict=True, min_length=1, max_length=200)
    due_on: date | None = None


class Task(CreateTaskRequest):
    created_at: datetime
    completed_at: datetime | None = None


class CreateEventRequest(HomeModel):
    event_id: UUID
    kind: EventKind
    title: str = Field(strict=True, min_length=1, max_length=200)
    starts_at: datetime
    ends_at: datetime | None = None
    card_key: UUID | None = None
    cancelled: bool = Field(default=False, strict=True)
    # Preserve the serialized request used to replay unlinked events.
    application_id: UUID | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def valid_event(self) -> Self:
        if self.ends_at is not None and self.ends_at < self.starts_at:
            raise ValueError("End must not precede start")
        if self.application_id is not None and (self.kind != "interview" or self.card_key is None):
            raise ValueError("A linked interview requires a saved Card")
        return self


class ScheduleEvent(CreateEventRequest):
    created_at: datetime
    revision: int = Field(default=0, strict=True, ge=0)


class EventCreationReceipt(HomeModel):
    creation: CreateEventRequest
    event: ScheduleEvent


InterviewNoteText = Annotated[
    str, StringConstraints(strict=True, max_length=8000, strip_whitespace=False)
]


class SaveInterviewNoteRequest(HomeModel):
    text: InterviewNoteText
    expected_revision: int = Field(strict=True, ge=0)

    @field_validator("text")
    @classmethod
    def normalize_blank(cls, value: str) -> str:
        return value if value.strip() else ""


class SaveInterviewPreparationRequest(SaveInterviewNoteRequest):
    pass


class InterviewNote(HomeModel):
    text: InterviewNoteText
    revision: int = Field(strict=True, ge=1)


class InterviewApplicationLink(HomeModel):
    application_id: UUID
    applied_on: date
    has_saved_reflection: bool
    has_saved_preparation: Literal[True] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )


class ApplicationInterviewPreparation(InterviewNote):
    application_id: UUID
    event_id: UUID


class ApplicationInterviewReflection(InterviewNote):
    application_id: UUID
    event_id: UUID


class InterviewPreparation(InterviewNote):
    pass


class ApplicationInterview(HomeModel):
    event: ScheduleEvent
    creation: CreateEventRequest
    preparation: InterviewPreparation | None
    reflection: InterviewNote | None = Field(
        default=None, exclude_if=lambda value: value is None
    )


class ApplicationInterviews(HomeModel):
    application_id: UUID
    interviews: list[ApplicationInterview]


class AdjustEventRequest(HomeModel):
    kind: EventKind | None = None
    title: str | None = Field(default=None, strict=True, min_length=1, max_length=200)
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    card_key: UUID | None = None
    cancelled: bool | None = Field(default=None, strict=True)
    expected_revision: int | None = Field(default=None, strict=True, ge=0)
    adjustment_id: UUID | None = None

    @model_validator(mode="after")
    def required_values(self) -> Self:
        for name in ("kind", "title", "starts_at", "cancelled"):
            if name in self.model_fields_set and getattr(self, name) is None:
                raise ValueError("Required fields cannot be cleared")
        if self.adjustment_id is not None and self.expected_revision is None:
            raise ValueError("An adjustment ID requires an expected revision")
        return self


class WorkspaceAdjustEventRequest(AdjustEventRequest):
    expected_revision: int = Field(strict=True, ge=0)
    adjustment_id: UUID


class ApplicationAssessmentReference(HomeModel):
    match_id: UUID
    revision: int = Field(strict=True, ge=1)


class ApplicationCreation(HomeModel):
    application_id: UUID
    card_key: UUID
    applied_on: date
    status: ApplicationStatus = "applied"
    # Omit absent versions to preserve legacy creation receipts on replay.
    cv_version: str | None = Field(
        default=None,
        strict=True,
        max_length=200,
        exclude_if=lambda value: value is None,
    )
    cover_letter_version: str | None = Field(
        default=None,
        strict=True,
        max_length=200,
        exclude_if=lambda value: value is None,
    )
    assessment: ApplicationAssessmentReference | None = Field(
        default=None, exclude_if=lambda value: value is None
    )

    @field_validator("cv_version", "cover_letter_version")
    @classmethod
    def omit_invisible_document_version(cls, value: str | None) -> str | None:
        return visible_home_text(value)


ApplicationMaterialText = Annotated[
    str, StringConstraints(strict=True, max_length=20000, strip_whitespace=False)
]
_VISIBLE_APPLICATION_MATERIAL_TEXT = regex.compile(
    r"[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\u2800]"
)


def has_visible_application_material_text(value: str) -> bool:
    return _VISIBLE_APPLICATION_MATERIAL_TEXT.search(value) is not None


class CreateApplicationRequest(ApplicationCreation):
    cv_text: ApplicationMaterialText | None = None
    cover_letter_text: ApplicationMaterialText | None = None

    @field_validator("cv_text", "cover_letter_text", mode="before")
    @classmethod
    def normalize_material_line_endings(cls, value: object) -> object:
        if isinstance(value, str):
            return value.replace("\r\n", "\n").replace("\r", "\n")
        return value

    @field_validator("cv_text", "cover_letter_text")
    @classmethod
    def omit_blank_material(cls, value: str | None) -> str | None:
        return value if value is not None and value.strip() else None

    @model_validator(mode="after")
    def require_material_versions(self) -> Self:
        if (
            (self.cv_text is not None and self.cv_version is None)
            or (self.cover_letter_text is not None and self.cover_letter_version is None)
        ):
            raise ValueError("Each application material requires its corresponding version")
        return self


class ApplicationRecord(ApplicationCreation):
    created_at: datetime
    updated_at: datetime
    has_cv_text: Literal[True] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    has_cover_letter_text: Literal[True] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )


class ApplicationMaterials(HomeModel):
    application_id: UUID
    cv_version: str | None
    cover_letter_version: str | None
    cv_text: ApplicationMaterialText | None
    cover_letter_text: ApplicationMaterialText | None


class ChangeApplicationRequest(HomeModel):
    status: ApplicationStatus


class WorkspaceApplicationStatusRequest(ChangeApplicationRequest):
    change_id: UUID
    expected_updated_at: datetime

    @field_validator("expected_updated_at", mode="before")
    @classmethod
    def parse_expected_time(cls, value: object) -> datetime:
        parsed = datetime.fromisoformat(value) if isinstance(value, str) else value
        if not isinstance(parsed, datetime) or parsed.utcoffset() is None:
            raise ValueError("Use a timestamp with an explicit timezone")
        try:
            return parsed.astimezone(timezone.utc)
        except OverflowError:
            raise ValueError("Timestamp is outside the supported range") from None


class ApplicationStatusChangeReceipt(HomeModel):
    change_id: UUID
    application_id: UUID
    card_key: UUID
    status: ApplicationStatus
    occurred_at: datetime


class ApplicationEvent(HomeModel):
    event_id: UUID
    application_id: UUID
    status: ApplicationStatus
    occurred_at: datetime


class ActivityEvent(HomeModel):
    event_id: UUID
    kind: ActivityKind
    occurred_at: datetime
    subject_key: str
    card_key: UUID | None = None
