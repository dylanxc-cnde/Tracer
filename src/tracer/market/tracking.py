from datetime import date
from typing import get_args

from .models import (
    ImportedMarketObservation,
    ImportedMarketObservationJob,
    MarketFieldEvidence,
    MarketObservationChange,
    MarketObservationComparison,
    MarketObservationJob,
    MarketSnapshotRef,
    MarketSourceField,
    MarketSourceValue,
    MarketTrackedPosting,
    MarketTrackingConditions,
    MarketWorkplace,
)


_SOURCE_FIELDS = get_args(MarketSourceField)


def supports_tracking(observation: ImportedMarketObservation) -> bool:
    return (
        observation.comparable and observation.source.posting_id_namespace is not None
    )


def follows_tracked_snapshot(
    previous: ImportedMarketObservation,
    current: ImportedMarketObservation,
) -> bool:
    return (
        supports_tracking(current)
        and current.observed_on > previous.observed_on
        and current.source.url == previous.source.url
        and current.source.posting_id_namespace == previous.source.posting_id_namespace
        and current.cohort == previous.cohort
        and current.current.end_before >= previous.current.end_before
        and current.current.end_before - current.current.start_on
        == previous.current.end_before - previous.current.start_on
    )


def observed_postings(
    observation: ImportedMarketObservation,
) -> tuple[ImportedMarketObservationJob, ...]:
    return tuple(
        job
        for job in observation.jobs
        if job.published_on is None or job.published_on <= observation.observed_on
    )


def _workplaces(job: MarketObservationJob) -> tuple[MarketWorkplace, ...]:
    return job.workplaces or ((job.workplace,) if job.workplace else ())


def _matches_tracking_conditions(
    job: MarketObservationJob,
    conditions: MarketTrackingConditions,
) -> bool:
    if conditions.role is not None and conditions.role != job.role:
        return False
    if conditions.region is None:
        return True
    region = job.region or "unknown"
    places = _workplaces(job)
    if not places or job.work_mode == "remote":
        return region == conditions.region
    return any((place.region or region) == conditions.region for place in places)


def comparison_in_scope(
    comparison: MarketObservationComparison | None,
    conditions: MarketTrackingConditions,
) -> MarketObservationComparison | None:
    if comparison is None:
        return None
    changes = tuple(
        change
        for change in comparison.changes
        if _matches_tracking_conditions(change.job, conditions)
    )
    return comparison.model_copy(update={"changes": changes})


def _source_values(
    job: MarketObservationJob,
) -> dict[MarketSourceField, MarketSourceValue]:
    values = {}
    for field in _SOURCE_FIELDS:
        if field == "workplaces":
            if places := _workplaces(job):
                values[field] = places
        elif (value := getattr(job, field)) is not None:
            values[field] = str(value)
    return values


def _prior_evidence(
    known: MarketTrackedPosting,
    field: MarketSourceField,
    latest_value: MarketSourceValue | None,
) -> MarketFieldEvidence | None:
    if latest_value is None:
        return known.earlier_evidence.get(field)
    return MarketFieldEvidence(
        value=latest_value,
        source_url=known.job.source_url,
        source_record_url=known.job.source_record_url,
        observation=known.snapshot,
    )


def retain_tracked_postings(
    jobs: tuple[ImportedMarketObservationJob, ...],
    snapshot: MarketSnapshotRef,
    known_postings: dict[str, MarketTrackedPosting],
) -> tuple[MarketTrackedPosting, ...]:
    postings = []
    for job in jobs:
        earlier = {}
        if known := known_postings.get(job.source_posting_id):
            seen = _source_values(job)
            previously_seen = _source_values(known.job)
            for field in _SOURCE_FIELDS:
                if field not in seen and (
                    prior := _prior_evidence(known, field, previously_seen.get(field))
                ):
                    earlier[field] = prior
        postings.append(
            MarketTrackedPosting(
                job=MarketObservationJob(
                    **job.model_dump(exclude={"card_key", "period"})
                ),
                snapshot=snapshot,
                earlier_evidence=earlier,
            )
        )
    return tuple(postings)


def _changed_evidence(
    job: MarketObservationJob,
    known: MarketTrackedPosting,
    previously_seen: dict[MarketSourceField, MarketSourceValue],
) -> dict[MarketSourceField, MarketFieldEvidence]:
    changed = {}
    for field, value in _source_values(job).items():
        latest_value = previously_seen.get(field)
        if value == latest_value:
            continue
        prior = _prior_evidence(known, field, latest_value)
        if prior is None:
            continue
        if isinstance(prior.value, tuple) and isinstance(value, tuple):
            if set(prior.value) != set(value):
                changed[field] = prior
        elif prior.value != value:
            changed[field] = prior
    return changed


def compare_snapshots(
    previous: ImportedMarketObservation,
    current: ImportedMarketObservation,
    jobs: tuple[ImportedMarketObservationJob, ...],
    known_postings: dict[str, MarketTrackedPosting],
) -> MarketObservationComparison:
    changes = []
    for job in jobs:
        known = known_postings.get(job.source_posting_id)
        newly_published = (
            job.published_on is not None
            and job.published_on > previous.observed_on
            and job.period in ("previous", "current")
        )
        if known is None:
            if newly_published:
                changes.append(
                    MarketObservationChange(
                        kind="new",
                        job=job,
                        changed_fields=(),
                        prior_observation=None,
                        previous_published_on=None,
                    )
                )
            continue
        previously_seen = _source_values(known.job)
        changed = _changed_evidence(job, known, previously_seen)
        if changed:
            publication = changed.get("published_on")
            prior_observation = (
                publication.observation
                if publication is not None
                else max(
                    (fact.observation for fact in changed.values()),
                    key=lambda observation: observation.observed_on,
                )
            )
            prior_publication = publication or _prior_evidence(
                known, "published_on", previously_seen.get("published_on")
            )
            previous_published_on = (
                date.fromisoformat(prior_publication.value)
                if prior_publication is not None
                and prior_publication.observation == prior_observation
                and isinstance(prior_publication.value, str)
                else None
            )
            changes.append(
                MarketObservationChange(
                    kind="reposted"
                    if newly_published and publication is not None
                    else "changed",
                    job=job,
                    changed_fields=tuple(changed),
                    prior_observation=prior_observation,
                    previous_published_on=previous_published_on,
                    previous_evidence=changed,
                )
            )
    return MarketObservationComparison(
        previous=MarketSnapshotRef.from_observation(previous),
        current=MarketSnapshotRef.from_observation(current),
        changes=tuple(changes),
    )
