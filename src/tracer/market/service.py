from datetime import UTC, date, datetime
from hashlib import sha256
from sqlite3 import Connection, DataError
from uuid import UUID

from tracer.settings.workspace_file import ProfileWorkspaceFile

from .card_draft import create_market_card_draft
from .handling import record_handled_review
from .models import (
    ImportedMarketObservation,
    ImportedMarketObservationJob,
    MarketCardDraft,
    MarketCardHistory,
    MarketCardHistoryEvidence,
    MarketObservation,
    MarketObservedPostingReference,
    MarketSnapshotRef,
    MarketTracking,
    MarketTrackingReview,
    MarketTrackingReviewItem,
    MarketTrackingSettings,
    ObservationPeriod,
    SaveMarketTracking,
    SaveMarketTrackingReview,
)
from .relink import (
    accepted_observation,
    decode_relink_evidence,
    original_observation_job,
    verify_original_card_receipt,
)
from .store import MarketObservationStore, StoredMarketTracking
from .tracking import (
    compare_snapshots,
    comparison_in_scope,
    follows_tracked_snapshot,
    matches_tracking_conditions,
    observed_postings,
    retain_tracked_postings,
    supports_tracking,
)


class FutureMarketObservation(ValueError):
    """A supplied observation date is later than the server date."""


class MarketObservationChanged(ValueError):
    """The active observation changed before a guarded import."""


class MarketCardDraftStale(ValueError):
    """The requested observation is no longer current."""


class MarketCardDraftPostingMissing(LookupError):
    """The current observation does not contain the requested posting."""


class MarketTrackingError(ValueError):
    pass


def find_observed_posting(
    observation: ImportedMarketObservation | None, file_sha256: str, posting_id: str
) -> tuple[ImportedMarketObservation, ImportedMarketObservationJob]:
    if observation is None or observation.file_sha256 != file_sha256:
        raise MarketCardDraftStale
    for job in observation.jobs:
        if job.source_posting_id == posting_id:
            return observation, job
    raise MarketCardDraftPostingMissing


class MarketObservationService:
    def __init__(self, store: MarketObservationStore):
        self._store = store

    def read(self, *, workspace_file: ProfileWorkspaceFile | None = None) -> ImportedMarketObservation | None:
        with self._store.transaction(workspace_file=workspace_file) as connection:
            observation = self._store.get(connection)
            if observation is None:
                return None
            return self._with_card_links(connection, self._refresh_periods(observation))

    def read_card_draft(
        self, file_sha256: str, posting_id: str, *, workspace_file: ProfileWorkspaceFile | None = None,
    ) -> MarketCardDraft:
        if workspace_file is None:
            snapshot = self._store.read_current()
        else:
            with self._store.transaction(workspace_file=workspace_file) as connection:
                snapshot = self._store.get(connection)
        observation, job = find_observed_posting(snapshot, file_sha256, posting_id)
        return create_market_card_draft(
            job, observation.source.url, observation.file_sha256
        )

    def read_card_origin(
        self, card_key: UUID, *, workspace_file: ProfileWorkspaceFile | None = None,
    ) -> MarketObservedPostingReference | None:
        with self._store.transaction(workspace_file=workspace_file) as connection:
            observation = self._store.get(connection)
            if observation is None:
                return None
            verified_links = self._store.linked_cards(connection, observation.file_sha256)
            posting_ids = [
                job.source_posting_id for job in observation.jobs
                if verified_links.get(job.source_posting_id) == card_key
            ]
            if len(posting_ids) != 1:
                return None
            return MarketObservedPostingReference(
                file_sha256=observation.file_sha256, posting_id=posting_ids[0],
            )

    def read_card_history(
        self, card_key: UUID, *, workspace_file: ProfileWorkspaceFile | None = None,
    ) -> MarketCardHistory | None:
        with self._store.transaction(workspace_file=workspace_file) as connection:
            origin = self._store.original_card_link(connection, card_key)
            if origin is None:
                return None
            reference, card = verify_original_card_receipt(origin)
            if origin.payload_json is None and origin.raw_json is not None:
                raise DataError("Stored original Market evidence is incomplete")
            if origin.payload_json is None:
                snapshot = self._store.get(connection, file_sha256=reference.file_sha256)
            else:
                try:
                    snapshot = decode_relink_evidence(
                        reference.file_sha256, origin.payload_json, origin.raw_json,
                    )
                except (TypeError, ValueError):
                    raise DataError("Stored original Market evidence is inconsistent") from None

            evidence = None
            if snapshot is not None:
                job = original_observation_job(snapshot, reference.posting_id, card, reference.file_sha256)
                if job is None:
                    raise DataError("Stored original Market evidence does not match the Card")
                evidence = MarketCardHistoryEvidence(
                    observed_on=snapshot.observed_on,
                    published_on=job.published_on,
                    source_name=snapshot.source.name,
                    source_url=snapshot.source.url,
                    source_record_url=job.source_record_url,
                    posting_url=job.source_url,
                )
            return MarketCardHistory(
                file_sha256=reference.file_sha256, posting_id=reference.posting_id,
                card_key=card_key, evidence=evidence,
            )

    def import_json(
        self, payload: bytes, *, workspace_file: ProfileWorkspaceFile | None = None,
        expected_file_sha256: str | None = None,
    ) -> ImportedMarketObservation:
        source = MarketObservation.model_validate_json(payload)
        imported_at = datetime.now(UTC)
        if source.observed_on > imported_at.date():
            raise FutureMarketObservation

        previous = source.previous
        current = source.current
        comparable = (
            previous.complete
            and current.complete
            and previous.end_before == current.start_on
            and previous.end_before - previous.start_on
            == current.end_before - current.start_on
            and current.end_before <= source.observed_on
        )
        jobs = tuple(
            ImportedMarketObservationJob(
                **job.model_dump(), period=self._period_for(job.published_on, source)
            )
            for job in source.jobs
        )
        observation = ImportedMarketObservation(
            **source.model_dump(exclude={"jobs"}),
            jobs=jobs,
            file_sha256=sha256(payload).hexdigest(),
            imported_at=imported_at,
            comparable=comparable,
        )
        with self._store.transaction(write=True, workspace_file=workspace_file) as connection:
            previous_snapshot = self._store.get(connection)
            if workspace_file is not None:
                active_file_sha256 = previous_snapshot.file_sha256 if previous_snapshot is not None else None
                if active_file_sha256 != expected_file_sha256:
                    if previous_snapshot is not None and previous_snapshot.file_sha256 == observation.file_sha256:
                        return self._with_card_links(connection, self._refresh_periods(previous_snapshot))
                    raise MarketObservationChanged
            if (
                previous_snapshot is not None
                and previous_snapshot.file_sha256 != observation.file_sha256
                and self._store.has_direct_links(connection, previous_snapshot.file_sha256)
            ):
                self._store.save_relink_evidence(
                    connection, previous_snapshot.file_sha256,
                    accepted_observation(previous_snapshot).model_dump_json(), None,
                )
            accepted = self._refresh_periods(
                self._store.replace(connection, observation)
            )
            if workspace_file is not None and accepted.file_sha256 != observation.file_sha256:
                raise DataError("Market observation was not replaced")
            self._store.save_relink_evidence(
                connection, accepted.file_sha256, source.model_dump_json(), payload,
            )
            self._store.prune_relink_evidence(connection, accepted.file_sha256)
            tracked = self._store.get_tracking(connection)
            if (
                tracked is not None
                and tracked.settings.state == "active"
                and follows_tracked_snapshot(tracked.latest, accepted)
            ):
                jobs = observed_postings(accepted)
                known = self._store.get_tracked_postings(
                    connection,
                    tuple(job.source_posting_id for job in jobs),
                )
                comparison = compare_snapshots(tracked.latest, accepted, jobs, known)
                self._store.remember_tracking_review(connection, tracked.comparison)
                self._store.remember_tracking_review(connection, comparison)
                self._store.advance_tracking(connection, accepted, comparison)
                self._store.record_tracked_postings(
                    connection, retain_tracked_postings(jobs, comparison.current, known)
                )
            return self._with_card_links(connection, accepted)

    def read_tracking(self, *, workspace_file: ProfileWorkspaceFile | None = None) -> MarketTracking:
        with self._store.transaction(workspace_file=workspace_file) as connection:
            return self._tracking_view(self._store.get_tracking(connection))

    def read_tracking_review(self, *, workspace_file: ProfileWorkspaceFile) -> MarketTrackingReview:
        with self._store.transaction(workspace_file=workspace_file) as connection:
            tracked = self._store.get_tracking(connection)
            tracking = self._tracking_view(tracked)
            settings = tracking.settings
            if tracked is None or settings is None:
                return MarketTrackingReview(items=(), settings=None, tracking=tracking)
            return MarketTrackingReview(
                settings=settings,
                tracking=tracking,
                items=tuple(
                    item for item in self._store.read_tracking_review(connection, tracked.comparison)
                    if matches_tracking_conditions(item.change.job, settings.conditions)
                ),
            )

    def save_tracking_review(
        self, request: SaveMarketTrackingReview, *, workspace_file: ProfileWorkspaceFile,
    ) -> MarketTrackingReviewItem:
        with self._store.transaction(write=True, workspace_file=workspace_file) as connection:
            tracked = self._store.get_tracking(connection)
            if tracked is None or tracked.settings.revision != request.expected_tracking_revision:
                raise MarketTrackingError("market.tracking_review_settings_conflict")
            if (
                request.expected_latest_file_sha256 is not None
                and request.expected_latest_file_sha256 != tracked.latest.file_sha256
            ):
                raise MarketTrackingError("market.tracking_review_batch_conflict")
            key = (request.file_sha256, request.posting_id)
            stored = self._store.read_tracking_review_item(connection, *key)
            item = stored or self._store.read_tracking_review_item(connection, *key, tracked.comparison)
            if item is None or not matches_tracking_conditions(item.change.job, tracked.settings.conditions):
                raise MarketTrackingError("market.tracking_review_item_missing")
            if item.revision != request.expected_revision:
                raise MarketTrackingError("market.tracking_review_revision_conflict")
            if item.status == request.status:
                return item
            if stored is None:
                self._store.remember_tracking_review(connection, tracked.comparison)
            updated = item.model_copy(update={"status": request.status, "revision": item.revision + 1})
            self._store.set_tracking_review_status(connection, updated)
            saved = self._store.read_tracking_review_item(connection, *key)
            if saved != updated:
                raise DataError("Market tracking review was not saved")
            if saved.status == "handled":
                record_handled_review(connection, saved)
            return saved

    def save_tracking(
        self, request: SaveMarketTracking, *, workspace_file: ProfileWorkspaceFile | None = None,
    ) -> MarketTracking:
        with self._store.transaction(write=True, workspace_file=workspace_file) as connection:
            return self.save_tracking_in_transaction(
                connection, request, verify_write=workspace_file is not None,
            )

    def save_tracking_in_transaction(
        self, connection: Connection, request: SaveMarketTracking, *, verify_write: bool = True,
    ) -> MarketTracking:
        tracked = self._store.get_tracking(connection)
        revision = tracked.settings.revision if tracked is not None else 0
        if request.expected_revision != revision:
            raise MarketTrackingError("market.tracking_revision_conflict")
        if tracked is None:
            if request.baseline_file_sha256 is None:
                raise MarketTrackingError("market.invalid_tracking")
            baseline = self._store.get(connection)
            if (
                baseline is None
                or baseline.file_sha256 != request.baseline_file_sha256
            ):
                raise MarketTrackingError("market.tracking_baseline_conflict")
            baseline = self._refresh_periods(baseline)
            if not supports_tracking(baseline):
                raise MarketTrackingError("market.tracking_baseline_ineligible")
            settings = MarketTrackingSettings(
                revision=1,
                conditions=request.conditions,
                state=request.state,
                source=baseline.source,
                cohort=baseline.cohort,
            )
            tracked = StoredMarketTracking(settings, baseline, None)
            self._store.start_tracking(connection, tracked)
            self._store.record_tracked_postings(
                connection,
                retain_tracked_postings(
                    observed_postings(baseline),
                    MarketSnapshotRef.from_observation(baseline),
                    {},
                ),
            )
        else:
            if request.baseline_file_sha256 is not None:
                raise MarketTrackingError("market.invalid_tracking")
            if (
                request.state != tracked.settings.state
                or request.conditions != tracked.settings.conditions
            ):
                settings = tracked.settings.model_copy(
                    update={
                        "revision": revision + 1,
                        "state": request.state,
                        "conditions": request.conditions,
                    }
                )
                self._store.set_tracking_settings(connection, settings)
                tracked = StoredMarketTracking(
                    settings, tracked.latest, tracked.comparison
                )
        if (
            verify_write
            and tracked.settings.revision != revision
            and self._store.get_tracking(connection) != tracked
        ):
            raise DataError("Market tracking settings were not saved")
        return self._tracking_view(tracked)

    def _with_card_links(
        self, connection: Connection, observation: ImportedMarketObservation
    ) -> ImportedMarketObservation:
        linked = self._store.linked_cards(connection, observation.file_sha256)
        if not linked:
            return observation
        jobs = tuple(
            job.model_copy(update={"card_key": linked[job.source_posting_id]})
            if job.source_posting_id in linked
            else job
            for job in observation.jobs
        )
        return observation.model_copy(update={"jobs": jobs})

    @staticmethod
    def _tracking_view(tracked: StoredMarketTracking | None) -> MarketTracking:
        if tracked is None:
            return MarketTracking()
        settings = tracked.settings.model_copy(update={"source": tracked.latest.source})
        return MarketTracking(
            settings=settings,
            latest=MarketSnapshotRef.from_observation(tracked.latest),
            comparison=comparison_in_scope(tracked.comparison, settings.conditions),
        )

    @classmethod
    def _refresh_periods(
        cls, observation: ImportedMarketObservation
    ) -> ImportedMarketObservation:
        # A stored receipt can predate the current classification rule.
        jobs = []
        for job in observation.jobs:
            period = cls._period_for(job.published_on, observation)
            if period != job.period:
                job = job.model_copy(update={"period": period})
            jobs.append(job)
        return observation.model_copy(update={"jobs": tuple(jobs)})

    @staticmethod
    def _period_for(
        published_on: date | None, source: MarketObservation
    ) -> ObservationPeriod:
        if published_on is None:
            return "unknown"
        if published_on > source.observed_on:
            return "after_observation"
        if source.previous.start_on <= published_on < source.previous.end_before:
            return "previous"
        if source.current.start_on <= published_on < source.current.end_before:
            return "current"
        return "outside"
