from datetime import UTC, date, datetime
from hashlib import sha256

from .models import (
    ImportedMarketObservation,
    ImportedMarketObservationJob,
    MarketObservation,
    ObservationPeriod,
)
from .store import MarketObservationStore


class FutureMarketObservation(ValueError):
    """A supplied observation date is later than the server date."""


class MarketObservationService:
    def __init__(self, store: MarketObservationStore):
        self._store = store

    def read(self) -> ImportedMarketObservation | None:
        observation = self._store.get()
        return self._refresh_periods(observation) if observation is not None else None

    def import_json(self, payload: bytes) -> ImportedMarketObservation:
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
        return self._refresh_periods(self._store.replace(observation))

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
