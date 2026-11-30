from sqlite3 import Connection

from tracer.postings.models.posting_card import PostingCard
from tracer.postings.models.posting_import import PostingImportRequest, UrlImport
from tracer.postings.stores.posting_card_store import (
    PostingCardImportNotFound,
    PostingCardStore,
)

from .card_draft import create_market_card_draft
from .models import MarketObservedPostingReference
from .service import (
    MarketCardDraftPostingMissing,
    MarketCardDraftStale,
    find_observed_posting,
)
from .store import MarketObservationStore


class MarketObservedPostingStale(ValueError):
    """The selected observation or posting is no longer current."""


class MarketObservedPostingAlreadyLinked(ValueError):
    """This posting already opens a saved Card."""


class MarketObservedPostingMismatch(ValueError):
    """The Card confirmation does not match the observed posting."""


def validate_observed_card_confirmation(
    connection: Connection,
    observation: MarketObservedPostingReference,
    card: PostingCard,
    imported: PostingImportRequest | None,
) -> None:
    try:
        current, job = find_observed_posting(
            MarketObservationStore.get(connection),
            observation.file_sha256,
            observation.posting_id,
        )
    except (MarketCardDraftStale, MarketCardDraftPostingMissing):
        raise MarketObservedPostingStale from None

    linked = MarketObservationStore.linked_cards(connection, current.file_sha256)
    if job.source_posting_id in linked or (
        job.card_key is not None
        and PostingCardStore.exists_on(connection, job.card_key)
    ):
        raise MarketObservedPostingAlreadyLinked

    if imported is None:
        raise PostingCardImportNotFound

    expected = create_market_card_draft(job, current.source.url, current.file_sha256)
    if (
        not isinstance(imported.source, UrlImport)
        or imported.source.url != expected.source_url
        or card.posting != expected.draft.postings[0].details
    ):
        raise MarketObservedPostingMismatch
