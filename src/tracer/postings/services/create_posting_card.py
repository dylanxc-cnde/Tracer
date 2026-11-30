import json
from hashlib import sha256
from uuid import UUID

from ..models.posting_card import PostingCard, require_ascending_compensation
from ..models.posting_details import PostingDetails
from ..stores.posting_card_store import PostingCardStore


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
            _validate_new_card(card)
            self._posting_card_store.add(card)
            return card, True

        confirmed = card.model_dump(
            mode="json",
            include={"import_key", "posting", "posting_alias", "user_notes", "tags"},
        )
        canonical = json.dumps(confirmed, ensure_ascii=False, sort_keys=True)
        return self._posting_card_store.add_with_receipt(
            card,
            creation_id,
            sha256(canonical.encode()).hexdigest(),
            _validate_new_card,
        )
