from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    AnyHttpUrl,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    ValidationInfo,
    field_validator,
)

from tracer.market.models import MarketObservedPostingReference
from tracer.postings import PostingDetails
from tracer.postings.models.posting_details import (
    ApplicationChannel,
    CompensationPeriod,
    CompensationType,
    ContractType,
    InternshipRequirement,
    PayBasis,
    RequirementImportance,
    RequirementItem,
    RequirementItemRule,
    RoleFamily,
    Seniority,
    WorkMode,
    WorkloadType,
)
from tracer.postings.models.posting_source_check import PostingSourceCheckResult


WorkspaceFileScope = Annotated[str, Field(strict=True, pattern=r"^[0-9a-f]{64}$")]


class CreatePostingCardRequest(BaseModel):
    """User-confirmed data used to create one posting card."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    import_key: UUID
    posting: PostingDetails
    posting_alias: str | None = None
    user_notes: str | None = None
    tags: tuple[str, ...] = ()
    creation_id: UUID | None = None
    expected_workspace_id: UUID | None = None
    expected_workspace_file: WorkspaceFileScope | None = None
    observed_posting: MarketObservedPostingReference | None = Field(
        default=None, exclude_if=lambda value: value is None
    )


class VerifyPostingCardCreationRequest(CreatePostingCardRequest):
    creation_id: UUID
    expected_workspace_file: WorkspaceFileScope


class PostingCardCreationWorkspace(BaseModel):
    workspace_id: UUID
    workspace_file: WorkspaceFileScope


class PostingCardSourceReceipt(BaseModel):
    """Source information from the import associated with a saved Card."""

    kind: Literal["url", "text"]
    submitted_at: AwareDatetime
    source_url: AnyHttpUrl | None
    card_key: UUID | None = None
    import_key: UUID | None = None


class RecordPostingSourceCheckRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    check_id: UUID
    result: PostingSourceCheckResult


class UpdateRequirementGroupRequest(BaseModel):
    """One requirement box, without draft IDs, origin or source metadata."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    importance: RequirementImportance
    item_rule: RequirementItemRule
    items: tuple[RequirementItem, ...]


class UpdateCompensationEntryRequest(BaseModel):
    """Editable values for one compensation entry, without source metadata."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    compensation_type: CompensationType
    minimum_amount: float | None = Field(
        ..., ge=0, strict=True, allow_inf_nan=False
    )
    maximum_amount: float | None = Field(
        ..., ge=0, strict=True, allow_inf_nan=False
    )
    currency: str | None
    period: CompensationPeriod | None
    pay_basis: PayBasis
    applicable_groups: tuple[str, ...]
    payment_conditions: str | None

class UpdatePostingCardRequest(BaseModel):
    """Editable posting card content submitted in one update."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    expected_revision: int | None = Field(default=None, ge=0, strict=True)
    changed_fields: frozenset[str] | None = None
    canonical_posting_url: AnyHttpUrl | None
    source_platform: str | None
    published_on: date | None
    posting_language: str | None
    role_summary: str | None
    responsibilities: tuple[str, ...]
    responsibility_indices: tuple[Annotated[int, Field(ge=0, strict=True)] | None, ...] | None = None
    role_domains: tuple[str, ...]
    requirement_groups: tuple[UpdateRequirementGroupRequest, ...]
    position_title: str | None
    company_name: str | None
    department_name: str | None
    external_job_id: str | None
    workload_type: WorkloadType | None
    role_families: tuple[RoleFamily, ...]
    contract_type: ContractType | None
    seniority: Seniority | None
    work_modes: tuple[WorkMode, ...]
    primary_address: str | None
    address_candidates: tuple[str, ...]
    internship_requirement: InternshipRequirement | None
    eligibility: str | None
    weekly_hours_minimum: float | None = Field(
        ..., ge=0, strict=True, allow_inf_nan=False
    )
    weekly_hours_maximum: float | None = Field(
        ..., ge=0, strict=True, allow_inf_nan=False
    )
    schedule: str | None
    travel_requirement: str | None
    start_on: date | None
    duration: str | None
    compensation_entries: tuple[UpdateCompensationEntryRequest, ...]
    compensation_indices: tuple[Annotated[int, Field(ge=0, strict=True)] | None, ...] | None = Field(
        default=None, description="One current revision row index or null for each submitted compensation entry."
    )
    benefits: tuple[str, ...]
    vacation_days: int | None = Field(..., ge=0, strict=True)
    application_channels: tuple[ApplicationChannel, ...]
    application_url: AnyHttpUrl | None
    application_deadline: date | None
    required_email_subject: str | None
    required_documents: tuple[str, ...]
    special_instructions: tuple[str, ...]
    contact_name: str | None
    contact_role: str | None
    contact_email: str | None
    contact_phone: str | None
    company_summary: str | None
    industry_tags: tuple[str, ...]
    employee_range: str | None
    posting_alias: str | None
    user_notes: str | None
    tags: tuple[str, ...]

    @field_validator("changed_fields")
    @classmethod
    def validate_changed_fields(
        cls, fields: frozenset[str] | None
    ) -> frozenset[str] | None:
        if fields is None:
            return None
        editable_fields = cls.model_fields.keys() - {
            "changed_fields", "expected_revision", "responsibility_indices", "compensation_indices",
        }
        if fields - editable_fields:
            raise ValueError("changed_fields must name editable Card fields")
        if ("weekly_hours_minimum" in fields) != ("weekly_hours_maximum" in fields):
            raise ValueError("Include both weekly hours bounds when editing the range")
        return fields

    def changes(self, field: str) -> bool:
        return self.changed_fields is None or field in self.changed_fields

    @field_validator("responsibility_indices")
    @classmethod
    def validate_responsibility_indices(
        cls, indices: tuple[int | None, ...] | None, info: ValidationInfo,
    ) -> tuple[int | None, ...] | None:
        if indices is None:
            return None
        values = info.data.get("responsibilities")
        fields = info.data.get("changed_fields")
        if values is not None and len(indices) != len(values):
            raise ValueError("Supply one index or null for each responsibility")
        if fields is not None and "responsibilities" not in fields:
            raise ValueError("Indices require responsibility edit intent")
        retained = [index for index in indices if index is not None]
        if len(retained) != len(set(retained)):
            raise ValueError("Each retained responsibility index may be used once")
        return indices

    @field_validator("compensation_indices")
    @classmethod
    def validate_compensation_indices(
        cls, indices: tuple[int | None, ...] | None, info: ValidationInfo,
    ) -> tuple[int | None, ...] | None:
        if indices is None:
            return None
        entries = info.data.get("compensation_entries")
        fields = info.data.get("changed_fields")
        if entries is not None and len(indices) != len(entries):
            raise ValueError("Supply one index or null for each compensation entry")
        if fields is not None and "compensation_entries" not in fields:
            raise ValueError("Indices require compensation edit intent")
        retained = [index for index in indices if index is not None]
        if len(retained) != len(set(retained)):
            raise ValueError("Each retained compensation index may be used once")
        return indices

    @field_validator("requirement_groups")
    @classmethod
    def remove_empty_requirement_groups(
        cls, groups: tuple[UpdateRequirementGroupRequest, ...]
    ) -> tuple[UpdateRequirementGroupRequest, ...]:
        """Empty editor boxes are temporary; example-only groups are not empty."""
        return tuple(group for group in groups if group.items)

    @field_validator("application_channels")
    @classmethod
    def validate_application_channels(
        cls, channels: tuple[ApplicationChannel, ...]
    ) -> tuple[ApplicationChannel, ...]:
        """Each application channel can be selected at most once."""
        if len(set(channels)) != len(channels):
            raise ValueError("Application channels must be unique")
        return channels

    @field_validator("role_families", "work_modes")
    @classmethod
    def validate_job_detail_selections(
        cls, values: tuple[RoleFamily, ...] | tuple[WorkMode, ...]
    ) -> tuple[RoleFamily, ...] | tuple[WorkMode, ...]:
        """Each job type or work mode can be selected at most once."""
        if len(set(values)) != len(values):
            raise ValueError("Job detail selections must be unique")
        return values
