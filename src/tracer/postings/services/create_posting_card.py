import json
from hashlib import sha256
from sqlite3 import Connection
from uuid import UUID

from tracer.market.card_confirmation import (
    MarketObservedPostingMismatch,
    validate_observed_card_confirmation,
)
from tracer.market.models import MarketObservedPostingReference

from ..models.posting_card import PostingCard, require_ascending_compensation
from ..models.posting_details import PostingDetails
from ..models.posting_import import PostingImportRequest
from ..stores.posting_card_store import PostingCardStore


def confirmation_request_hash(
    card: PostingCard, observed_posting: MarketObservedPostingReference | None
) -> str:
    confirmed = card.model_dump(
        mode="json",
        include={"import_key", "posting", "posting_alias", "user_notes", "tags"},
    )
    if observed_posting is not None:
        confirmed["observed_posting"] = observed_posting.model_dump(mode="json")
    canonical = json.dumps(confirmed, ensure_ascii=False, sort_keys=True)
    return sha256(canonical.encode()).hexdigest()


def _validate_new_card(card: PostingCard) -> None:
    require_ascending_compensation(
        (entry.minimum_amount, entry.maximum_amount)
        for entry in card.posting.compensation.entries
    )


class CreatePostingCardService:
    """Create and store user-confirmed posting cards.

    Args:
        store: The posting card store to use.
    """

    def __init__(self, store: PostingCardStore):
        self._posting_card_store = store

    def create(
        self,
        import_key: UUID,
        posting: PostingDetails,
        posting_alias: str | None = None,
        user_notes: str | None = None,
        tags: tuple[str, ...] = (),
    ) -> PostingCard:
        """Create and store one confirmed posting card.

        Args:
            import_key: The import request that produced the posting.
            posting: The posting details confirmed by the user.
            posting_alias: An optional name chosen by the user.
            user_notes: Optional notes written by the user.
            tags: Optional tags chosen by the user.

        Returns:
            The stored posting card.
        """
        card, _ = self.confirm(
            import_key=import_key,
            posting=posting,
            posting_alias=posting_alias,
            user_notes=user_notes,
            tags=tags,
        )
        return card

    def confirm(
        self,
        *,
        import_key: UUID,
        posting: PostingDetails,
        posting_alias: str | None,
        user_notes: str | None,
        tags: tuple[str, ...],
        creation_id: UUID | None = None,
        observed_posting: MarketObservedPostingReference | None = None,
    ) -> tuple[PostingCard, bool]:
        """Save the confirmation and report whether it created a new card."""
        card = PostingCard(
            import_key=import_key,
            posting=posting,
            posting_alias=posting_alias,
            user_notes=user_notes,
            tags=tags,
        )
        if creation_id is None:
            if observed_posting is not None:
                raise MarketObservedPostingMismatch
            _validate_new_card(card)
            self._posting_card_store.add(card)
            return card, True

        def validate(
            connection: Connection,
            candidate: PostingCard,
            imported: PostingImportRequest | None,
        ) -> None:
            if observed_posting is not None:
                validate_observed_card_confirmation(
                    connection, observed_posting, candidate, imported
                )
            else:
                _validate_new_card(candidate)

        return self._posting_card_store.add_with_receipt(
            card,
            creation_id,
            confirmation_request_hash(card, observed_posting),
            validate,
            observed_posting=observed_posting,
        )

    def verify_receipt(
        self,
        *,
        import_key: UUID,
        posting: PostingDetails,
        posting_alias: str | None,
        user_notes: str | None,
        tags: tuple[str, ...],
        creation_id: UUID,
        observed_posting: MarketObservedPostingReference | None,
    ) -> PostingCard | None:
        card = PostingCard(
            import_key=import_key,
            posting=posting,
            posting_alias=posting_alias,
            user_notes=user_notes,
            tags=tags,
        )
        return self._posting_card_store.read_creation(
            creation_id,
            confirmation_request_hash(card, observed_posting),
        )
