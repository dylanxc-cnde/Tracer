from datetime import date

from pydantic import AnyHttpUrl

from tracer.postings.models.posting_details import (
    ApplicationInstructions,
    CompanyInfo,
    Compensation,
    FactOrigin,
    ParsedValue,
    PostingClassification,
    PostingDetails,
    PostingIdentity,
    PostingRequirements,
    PostingSource,
    RoleDescription,
    WorkConditions,
    WorkMode,
)
from tracer.postings.models.posting_parse import (
    ParsedPosting,
    PostingParseResult,
    PostingParseStatus,
)

from .models import MarketCardDraft, MarketObservationJob


def create_market_card_draft(
    job: MarketObservationJob, provider_url: AnyHttpUrl, file_sha256: str
) -> MarketCardDraft:
    """Project only the recorded job facts into a review candidate."""
    empty_source = PostingSource(excerpts=(), source_urls=())
    observed_source = PostingSource(
        excerpts=(),
        source_urls=tuple(
            dict.fromkeys((job.source_record_url or provider_url, job.source_url))
        ),
    )
    origin = FactOrigin.SOURCE
    work_modes = (
        ParsedValue[tuple[WorkMode, ...]](
            value=(WorkMode(job.work_mode),), origin=origin
        )
        if job.work_mode is not None
        else None
    )
    primary_address = (
        ParsedValue[str](value=job.posted_workplace_address, origin=origin)
        if job.posted_workplace_address is not None
        else None
    )
    work_source = empty_source
    if work_modes is not None:
        work_source = observed_source
    elif primary_address is not None:
        work_source = PostingSource(excerpts=(), source_urls=(job.source_url,))
    details = PostingDetails(
        identity=PostingIdentity(
            source=observed_source,
            company_name=(
                ParsedValue[str](value=job.employer, origin=origin)
                if job.employer is not None
                else None
            ),
            position_title=ParsedValue[str](value=job.title, origin=origin),
            canonical_posting_url=ParsedValue[AnyHttpUrl](
                value=job.source_url, origin=origin
            ),
            published_on=(
                ParsedValue[date](value=job.published_on, origin=origin)
                if job.published_on is not None
                else None
            ),
            department_name=None,
            external_job_id=None,
            source_platform=None,
            posting_language=None,
        ),
        company=CompanyInfo(
            source=empty_source,
            industry_tags=(),
            employee_range=None,
            company_summary=None,
        ),
        classification=PostingClassification(
            source=empty_source,
            role_families=None,
            workload_type=None,
            contract_type=None,
            seniority=None,
            internship_requirement=None,
            eligibility=None,
        ),
        work_conditions=WorkConditions(
            source=work_source,
            primary_address=primary_address,
            address_candidates=(),
            work_modes=work_modes,
            weekly_hours=None,
            schedule=None,
            travel_requirement=None,
            start_on=None,
            duration=None,
        ),
        role_content=RoleDescription(
            source=empty_source, role_summary=None, responsibilities=(), domains=()
        ),
        requirements=PostingRequirements(source=empty_source, groups=()),
        compensation=Compensation(
            source=empty_source, entries=(), benefits=(), vacation_days=None
        ),
        application_instructions=ApplicationInstructions(
            source=empty_source,
            channels=None,
            application_url=None,
            required_email_subject=None,
            required_documents=(),
            special_instructions=(),
            application_deadline=None,
        ),
        contact=None,
    )
    return MarketCardDraft(
        file_sha256=file_sha256,
        posting_id=job.source_posting_id,
        source_url=job.source_url,
        draft=PostingParseResult(
            status=PostingParseStatus.COMPLETE,
            postings=(ParsedPosting(details=details, parse_ambiguities=()),),
            refinement_reason=None,
            refinement_suggestions=(),
        ),
    )
