from datetime import date
from typing import Annotated, Literal, get_args
from uuid import UUID

import regex
from pydantic import (
    AfterValidator,
    AnyHttpUrl,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    TypeAdapter,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pydantic_core import PydanticCustomError

from tracer.postings.models.posting_parse import PostingParseResult


def _without_url_credentials(url: AnyHttpUrl) -> AnyHttpUrl:
    if url.username is not None or url.password is not None:
        raise PydanticCustomError(
            "market.url_credentials", "Use a URL without credentials"
        )
    return url


WebUrl = Annotated[AnyHttpUrl, AfterValidator(_without_url_credentials)]
Text = Annotated[str, Field(min_length=1)]
_ADDRESS_CONTROL = regex.compile(r"[\p{Cc}\p{Zl}\p{Zp}]")
_VISIBLE_ADDRESS_TEXT = regex.compile(
    r"[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\u2800]"
)
GermanRegion = Literal[
    "DE-BB",
    "DE-BE",
    "DE-BW",
    "DE-BY",
    "DE-HB",
    "DE-HE",
    "DE-HH",
    "DE-MV",
    "DE-NI",
    "DE-NW",
    "DE-RP",
    "DE-SH",
    "DE-SL",
    "DE-SN",
    "DE-ST",
    "DE-TH",
]
WorkMode = Literal["onsite", "hybrid", "remote", "field_based", "other"]
ObservationPeriod = Literal[
    "previous", "current", "outside", "after_observation", "unknown"
]


class _MarketModel(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        frozen=True,
        strict=True,
        str_strip_whitespace=True,
        allow_inf_nan=False,
        hide_input_in_errors=True,
    )


class MarketObservationSource(_MarketModel):
    name: Text
    url: WebUrl
    reuse_basis: Literal["licensed", "user-provided"]
    license_url: WebUrl | None = None
    attribution: Text | None = None
    posting_id_namespace: str | None = Field(
        default=None,
        min_length=1,
        max_length=120,
        exclude_if=lambda value: value is None,
    )

    @model_validator(mode="after")
    def require_license_evidence(self) -> "MarketObservationSource":
        if self.reuse_basis == "licensed":
            if self.license_url is None:
                raise PydanticCustomError(
                    "market.license_url_required", "Provide the redistribution terms"
                )
            if self.attribution is None:
                raise PydanticCustomError(
                    "market.attribution_required", "Provide the required attribution"
                )
        return self


class MarketObservationCohort(_MarketModel):
    label: Text
    method_version: Text
    country_code: Literal["DE"]


class MarketObservationWindow(_MarketModel):
    start_on: date
    end_before: date
    complete: bool

    @field_validator("end_before")
    @classmethod
    def end_follows_start(cls, value: date, info: ValidationInfo) -> date:
        start_on = info.data.get("start_on")
        if start_on is not None and value <= start_on:
            raise PydanticCustomError(
                "market.period_end", "Exclusive period end must follow its start"
            )
        return value


class MarketWorkplace(_MarketModel):
    latitude: Annotated[float, Field(ge=-90, le=90)]
    longitude: Annotated[float, Field(ge=-180, le=180)]
    label: Text
    precision: Literal["worksite", "city", "region"]
    source_url: WebUrl
    region: GermanRegion | None = Field(
        default=None, exclude_if=lambda value: value is None
    )


class MarketObservationJob(_MarketModel):
    source_posting_id: Text
    title: Text
    employer: Text | None = None
    role: Text
    industry: Text | None = None
    source_url: WebUrl
    source_record_url: WebUrl | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    published_on: date | None = None
    region: GermanRegion | None = None
    work_mode: WorkMode | None = (
        None
    )
    posted_workplace_address: Annotated[Text, Field(max_length=320)] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    workplace: MarketWorkplace | None = None
    workplaces: tuple[MarketWorkplace, ...] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    card_key: UUID | None = None

    @field_validator("posted_workplace_address", mode="before")
    @classmethod
    def validate_posted_address(cls, value: object, info: ValidationInfo) -> object:
        if not isinstance(value, str):
            return value
        if info.data.get("work_mode") == "remote":
            raise PydanticCustomError(
                "market.remote_posted_workplace_address",
                "A remote posting cannot have a posted workplace address",
            )
        # Check controls before automatic trimming can remove them.
        if _ADDRESS_CONTROL.search(value) or not _VISIBLE_ADDRESS_TEXT.search(value):
            raise PydanticCustomError(
                "market.posted_workplace_address_invalid",
                "Provide one visible line for the posted workplace address",
            )
        return value

    @field_validator("workplaces")
    @classmethod
    def unambiguous_workplaces(
        cls, value: tuple[MarketWorkplace, ...] | None, info: ValidationInfo
    ) -> tuple[MarketWorkplace, ...] | None:
        if value is None:
            return None
        if not value:
            raise PydanticCustomError(
                "market.workplaces_empty", "Provide at least one workplace"
            )
        if info.data.get("workplace") is not None:
            raise PydanticCustomError(
                "market.workplace_shapes_conflict", "Use workplace or workplaces"
            )
        seen: set[MarketWorkplace] = set()
        for index, workplace in enumerate(value):
            if workplace in seen:
                raise PydanticCustomError(
                    "market.duplicate_workplace",
                    "Workplace evidence is repeated for this posting",
                    {"index": index},
                )
            seen.add(workplace)
        return value


class MarketObservation(_MarketModel):
    schema_version: Annotated[int, Field(ge=1, le=1)]
    observed_on: date
    source: MarketObservationSource
    cohort: MarketObservationCohort
    previous: MarketObservationWindow
    current: MarketObservationWindow
    jobs: tuple[MarketObservationJob, ...]

    @field_validator("current")
    @classmethod
    def previous_precedes_current(
        cls, value: MarketObservationWindow, info: ValidationInfo
    ) -> MarketObservationWindow:
        previous = info.data.get("previous")
        if previous is not None and previous.end_before > value.start_on:
            raise PydanticCustomError(
                "market.period_overlap",
                "The current period must follow the previous period",
            )
        return value

    @field_validator("jobs")
    @classmethod
    def unique_posting_ids(
        cls, jobs: tuple[MarketObservationJob, ...]
    ) -> tuple[MarketObservationJob, ...]:
        seen = set()
        for index, job in enumerate(jobs):
            if job.source_posting_id in seen:
                raise PydanticCustomError(
                    "market.duplicate_posting_id",
                    "Source posting ID is repeated",
                    {"index": index},
                )
            seen.add(job.source_posting_id)
        return jobs


class ImportedMarketObservationJob(MarketObservationJob):
    period: ObservationPeriod


class ImportedMarketObservation(MarketObservation):
    jobs: tuple[ImportedMarketObservationJob, ...]
    file_sha256: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
    imported_at: AwareDatetime
    comparable: bool


TrackingState = Literal["active", "paused"]
SnapshotDigest = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class MarketObservedPostingReference(_MarketModel):
    model_config = ConfigDict(str_strip_whitespace=False)

    file_sha256: SnapshotDigest
    posting_id: Annotated[Text, Field(max_length=1024 * 1024)]


class MarketCardDraft(_MarketModel):
    file_sha256: SnapshotDigest
    posting_id: Text
    source_url: WebUrl
    draft: PostingParseResult


class MarketRelinkCandidate(MarketObservedPostingReference):
    original_file_sha256: SnapshotDigest
    card_key: UUID
    observed_on: date
    original_observed_on: date
    card_title: Text
    equivalence: Literal["formatting_only", "same_accepted_facts"]


class MarketCardHistoryEvidence(_MarketModel):
    observed_on: date
    published_on: date | None
    source_name: Text
    source_url: WebUrl
    source_record_url: WebUrl | None
    posting_url: WebUrl


class MarketCardHistory(MarketObservedPostingReference):
    card_key: UUID
    evidence: MarketCardHistoryEvidence | None


class MarketTrackingConditions(_MarketModel):
    region: GermanRegion | Literal["unknown"] | None
    role: Annotated[str, Field(min_length=1, max_length=200)] | None


class SaveMarketTracking(_MarketModel):
    expected_revision: Annotated[int, Field(ge=0)]
    state: TrackingState
    conditions: MarketTrackingConditions
    baseline_file_sha256: SnapshotDigest | None = None


class MarketTrackingSettings(_MarketModel):
    revision: Annotated[int, Field(ge=1)]
    state: TrackingState
    conditions: MarketTrackingConditions
    source: MarketObservationSource
    cohort: MarketObservationCohort


class MarketSnapshotRef(_MarketModel):
    file_sha256: SnapshotDigest
    observed_on: date
    imported_at: AwareDatetime

    @classmethod
    def from_observation(
        cls, observation: ImportedMarketObservation
    ) -> "MarketSnapshotRef":
        return cls(
            file_sha256=observation.file_sha256,
            observed_on=observation.observed_on,
            imported_at=observation.imported_at,
        )


MarketSourceField = Literal[
    "title",
    "employer",
    "role",
    "industry",
    "source_url",
    "published_on",
    "region",
    "work_mode",
    "posted_workplace_address",
    "workplaces",
]
MarketSourceValue = Text | Annotated[tuple[MarketWorkplace, ...], Field(min_length=1)]
_EVIDENCE_URL = TypeAdapter(WebUrl)


class MarketFieldEvidence(_MarketModel):
    value: MarketSourceValue
    source_url: WebUrl
    source_record_url: WebUrl | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    observation: MarketSnapshotRef


def _valid_field_evidence(
    evidence: dict[MarketSourceField, MarketFieldEvidence],
) -> dict[MarketSourceField, MarketFieldEvidence]:
    for field, fact in evidence.items():
        if (field == "workplaces") != isinstance(fact.value, tuple):
            raise ValueError("Market evidence value does not match its field")
        if field == "published_on" and isinstance(fact.value, str):
            if date.fromisoformat(fact.value).isoformat() != fact.value:
                raise ValueError("Market publication evidence requires an ISO date")
        if field == "region" and fact.value not in get_args(GermanRegion):
            raise ValueError("Market region evidence is invalid")
        if field == "work_mode" and fact.value not in get_args(WorkMode):
            raise ValueError("Market work mode evidence is invalid")
        if field == "source_url":
            _EVIDENCE_URL.validate_python(fact.value)
    return evidence


MarketEvidenceByField = Annotated[
    dict[MarketSourceField, MarketFieldEvidence], AfterValidator(_valid_field_evidence)
]


class MarketObservationChange(_MarketModel):
    kind: Literal["new", "changed", "reposted"]
    job: ImportedMarketObservationJob
    changed_fields: tuple[MarketSourceField, ...]
    prior_observation: MarketSnapshotRef | None
    previous_published_on: date | None
    previous_evidence: MarketEvidenceByField = Field(
        default_factory=dict, exclude_if=lambda value: not value
    )

    @model_validator(mode="after")
    def validate_change(self) -> "MarketObservationChange":
        fields = set(self.changed_fields)
        if len(fields) != len(self.changed_fields) or not fields.issuperset(self.previous_evidence):
            raise ValueError("Market evidence does not match the changed fields")
        if self.kind == "new":
            if fields or self.prior_observation is not None or self.previous_published_on is not None or self.job.published_on is None:
                raise ValueError("New Market jobs require a publication date and no prior observation")
        elif not fields or self.prior_observation is None:
            raise ValueError("Market changes require changed fields and a prior observation")
        elif self.kind == "reposted" and (
            "published_on" not in fields or self.previous_published_on is None or self.job.published_on is None
        ):
            raise ValueError("Reposted Market jobs require both publication dates")
        return self


class MarketObservationComparison(_MarketModel):
    previous: MarketSnapshotRef
    current: MarketSnapshotRef
    changes: tuple[MarketObservationChange, ...]


TrackingReviewStatus = Literal["pending", "handled", "later"]


class MarketTrackingReviewItem(_MarketModel):
    snapshot: MarketSnapshotRef
    change: MarketObservationChange
    status: TrackingReviewStatus = "pending"
    revision: Annotated[int, Field(ge=0)] = 0

    @model_validator(mode="after")
    def validate_observation_order(self) -> "MarketTrackingReviewItem":
        observed = self.snapshot.observed_on
        published = self.change.job.published_on
        prior = self.change.prior_observation
        if (published is not None and published > observed) or (
            prior is not None and prior.observed_on >= observed
        ) or any(fact.observation.observed_on >= observed for fact in self.change.previous_evidence.values()):
            raise ValueError("Market review evidence is out of observation order")
        return self


class SaveMarketTrackingReview(_MarketModel):
    file_sha256: SnapshotDigest
    posting_id: Text
    status: TrackingReviewStatus
    expected_revision: Annotated[int, Field(ge=0)]
    expected_tracking_revision: Annotated[int, Field(ge=1)]
    expected_latest_file_sha256: SnapshotDigest | None = None


class MarketTracking(_MarketModel):
    settings: MarketTrackingSettings | None = None
    latest: MarketSnapshotRef | None = None
    comparison: MarketObservationComparison | None = None


class MarketTrackingReview(_MarketModel):
    items: tuple[MarketTrackingReviewItem, ...]
    settings: MarketTrackingSettings | None
    tracking: MarketTracking


class MarketTrackedPosting(_MarketModel):
    job: MarketObservationJob
    snapshot: MarketSnapshotRef
    earlier_evidence: MarketEvidenceByField = Field(
        default_factory=dict, exclude_if=lambda value: not value
    )
