from .models import (
    ImportedMarketObservation,
    ImportedMarketObservationJob,
    MarketObservationChange,
    MarketObservationComparison,
    MarketObservationJob,
    MarketSnapshotRef,
    MarketTrackedPosting,
)


_SOURCE_FIELDS = (
    "title",
    "employer",
    "role",
    "industry",
    "source_url",
    "published_on",
    "region",
    "work_mode",
)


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


def _changed_fields(
    previous: MarketObservationJob, current: MarketObservationJob
) -> tuple[str, ...]:
    changed = []
    for field in _SOURCE_FIELDS:
        old, new = getattr(previous, field), getattr(current, field)
        if old is not None and new is not None and old != new:
            changed.append(field)
    old_places = previous.workplaces or (
        (previous.workplace,) if previous.workplace else ()
    )
    new_places = current.workplaces or (
        (current.workplace,) if current.workplace else ()
    )
    if old_places and new_places and set(old_places) != set(new_places):
        changed.append("workplaces")
    return tuple(changed)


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
        changed = _changed_fields(known.job, job)
        if changed:
            changes.append(
                MarketObservationChange(
                    kind="reposted"
                    if newly_published and "published_on" in changed
                    else "changed",
                    job=job,
                    changed_fields=changed,
                    prior_observation=known.snapshot,
                    previous_published_on=known.job.published_on,
                )
            )
    return MarketObservationComparison(
        previous=MarketSnapshotRef.from_observation(previous),
        current=MarketSnapshotRef.from_observation(current),
        changes=tuple(changes),
    )
