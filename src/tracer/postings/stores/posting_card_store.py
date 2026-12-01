import sqlite3
from collections.abc import Callable
from contextlib import closing
from pathlib import Path
from uuid import UUID

from tracer.market.models import MarketObservedPostingReference
from tracer.market.store import MarketObservationStore
from tracer.settings.workspace_file import ProfileWorkspaceFile

from ..models.posting_card import PostingCard
from ..models.posting_import import PostingImportRequest
from .posting_import_request_store import PostingImportRequestStore
from .workspace_transaction import posting_transaction


_CREATE_POSTING_CARD_TABLE = """
    CREATE TABLE IF NOT EXISTS posting_cards (
        card_key       TEXT PRIMARY KEY,
        import_key     TEXT NOT NULL,
        schema_version INTEGER NOT NULL,
        created_at     TEXT NOT NULL,
        company_name   TEXT,
        position_title TEXT,
        original_payload_json TEXT NOT NULL,
        payload_json   TEXT NOT NULL
    )
"""

_CREATE_POSTING_CARD_IMPORT_KEY_INDEX = """
    CREATE INDEX IF NOT EXISTS idx_posting_cards_import_key
    ON posting_cards(import_key)
"""

_CREATE_CARD_CREATION_RECEIPTS = """
    CREATE TABLE IF NOT EXISTS posting_card_creation_receipts (
        creation_id TEXT PRIMARY KEY NOT NULL,
        request_hash TEXT NOT NULL,
        card_key TEXT NOT NULL UNIQUE
    )
"""

_SELECT_CARD_CREATION_RECEIPT = """
    SELECT receipt.request_hash, card.payload_json
    FROM posting_card_creation_receipts AS receipt
    LEFT JOIN posting_cards AS card ON card.card_key = receipt.card_key
    WHERE receipt.creation_id = ?
"""

_INSERT_POSTING_CARD = """
    INSERT INTO posting_cards(
        card_key,
        import_key,
        schema_version,
        created_at,
        company_name,
        position_title,
        original_payload_json,
        payload_json
    )
    VALUES(?, ?, ?, ?, ?, ?, ?, ?)
"""

_SELECT_POSTING_CARD_BY_CARD_KEY = """
    SELECT payload_json
    FROM posting_cards
    WHERE card_key = ?
"""

_SELECT_ORIGINAL_POSTING_CARD_BY_CARD_KEY = """
    SELECT original_payload_json
    FROM posting_cards
    WHERE card_key = ?
"""

_SELECT_CARD_VERSIONS = """
    SELECT payload_json, original_payload_json
    FROM posting_cards
    WHERE card_key = ?
"""

_SELECT_POSTING_CARDS_BY_IMPORT_KEY = """
    SELECT payload_json
    FROM posting_cards
    WHERE import_key = ?
    ORDER BY created_at, card_key
"""

_CHECK_POSTING_CARD_EXISTS = """
    SELECT 1
    FROM posting_cards
    WHERE card_key = ?
    LIMIT 1
"""

_SELECT_ALL_POSTING_CARDS = """
    SELECT payload_json
    FROM posting_cards
    ORDER BY created_at DESC, card_key
"""

_DELETE_POSTING_CARD_BY_CARD_KEY = """
    DELETE FROM posting_cards
    WHERE card_key = ?
"""

_UPDATE_POSTING_CARD_BY_CARD_KEY = """
    UPDATE posting_cards
    SET
        import_key = ?,
        schema_version = ?,
        created_at = ?,
        company_name = ?,
        position_title = ?,
        payload_json = ?
    WHERE card_key = ?
"""


class PostingCardCreationConflict(ValueError):
    """The saved creation ID belongs to a different confirmation."""


class PostingCardCreationGone(ValueError):
    """The card that consumed this creation ID has been deleted."""


class PostingCardImportNotFound(ValueError):
    """The import required for a new card no longer exists."""


class PostingCardUpdateWriteFailed(RuntimeError):
    """The Card or its Activity could not be written."""


class PostingCardDeleteRevisionConflict(ValueError):
    """The Card changed after the user chose to delete it."""


class PostingCardStore:
    """SQLite store for confirmed posting cards.

    Args:
        database_path: The SQLite database file to use.
    """

    def __init__(
        self,
        database_path: Path,
        *,
        workspace_file: ProfileWorkspaceFile | None = None,
        record_update: Callable[[sqlite3.Connection, PostingCard], None] | None = None,
    ):
        self._database_path = database_path
        self._workspace_file = workspace_file
        self._record_update = record_update
        self._create_table()

    def _create_table(self) -> None:
        """Create the posting card table and indexes if needed."""
        connection = sqlite3.connect(self._database_path)

        try:
            connection.execute(_CREATE_POSTING_CARD_TABLE)
            connection.execute(_CREATE_POSTING_CARD_IMPORT_KEY_INDEX)
            connection.commit()
        finally:
            connection.close()

    def add(self, card: PostingCard) -> None:
        """Store the initial and current versions of one confirmed card.

        Args:
            card: The posting card to store.
        """
        with posting_transaction(
            self._database_path, self._workspace_file, write=True
        ) as connection:
            self._insert(connection, card)

    def add_with_receipt(
        self,
        card: PostingCard,
        creation_id: UUID,
        request_hash: str,
        validate: Callable[
            [sqlite3.Connection, PostingCard, PostingImportRequest | None], None
        ],
        observed_posting: MarketObservedPostingReference | None = None,
    ) -> tuple[PostingCard, bool]:
        """Store one confirmation or replay its current card."""
        with posting_transaction(
            self._database_path,
            self._workspace_file,
            write=True,
            foreign_keys=observed_posting is not None,
        ) as connection:
            connection.execute(_CREATE_CARD_CREATION_RECEIPTS)
            saved = self._read_creation(connection, creation_id, request_hash)
            if saved is not None:
                return saved, False

            imported = PostingImportRequestStore.read(connection, card.import_key)
            if imported is None and observed_posting is None:
                raise PostingCardImportNotFound()
            validate(connection, card, imported)
            self._insert(connection, card)
            if observed_posting is not None:
                MarketObservationStore.link_card(
                    connection, observed_posting, card.card_key
                )
            # Retain the receipt when its card is deleted so retries cannot recreate it.
            connection.execute(
                "INSERT INTO posting_card_creation_receipts "
                "(creation_id, request_hash, card_key) VALUES (?, ?, ?)",
                (str(creation_id), request_hash, str(card.card_key)),
            )
            return card, True

    def read_creation(self, creation_id: UUID, request_hash: str) -> PostingCard | None:
        """Verify only an existing confirmation with its exact immutable request hash."""
        with posting_transaction(
            self._database_path, self._workspace_file
        ) as connection:
            exists = connection.execute(
                "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='posting_card_creation_receipts'"
            ).fetchone()
            if exists is None:
                return None
            return self._read_creation(connection, creation_id, request_hash)

    @staticmethod
    def _read_creation(
        connection: sqlite3.Connection,
        creation_id: UUID,
        request_hash: str,
    ) -> PostingCard | None:
        row = connection.execute(
            _SELECT_CARD_CREATION_RECEIPT, (str(creation_id),)
        ).fetchone()
        if row is None:
            return None
        saved_hash, payload_json = row
        if request_hash != saved_hash:
            raise PostingCardCreationConflict()
        if payload_json is None:
            raise PostingCardCreationGone()
        return PostingCard.model_validate_json(payload_json)

    @staticmethod
    def _insert(connection: sqlite3.Connection, card: PostingCard) -> None:
        company_name = card.posting.identity.company_name
        position_title = card.posting.identity.position_title
        payload_json = card.model_dump_json()
        connection.execute(
            _INSERT_POSTING_CARD,
            (
                str(card.card_key),
                str(card.import_key),
                card.schema_version,
                card.created_at.isoformat(),
                company_name.value if company_name is not None else None,
                position_title.value if position_title is not None else None,
                payload_json,
                payload_json,
            ),
        )

    def get_by_card_key(
        self,
        card_key: UUID,
    ) -> PostingCard | None:
        """Get one card by its unique card key.

        Args:
            card_key: The posting card to find.

        Returns:
            The stored card, or None if it does not exist.
        """
        with posting_transaction(self._database_path, self._workspace_file) as connection:
            row = connection.execute(
                _SELECT_POSTING_CARD_BY_CARD_KEY,
                (str(card_key),),
            ).fetchone()
            if row is None:
                return None
            card = PostingCard.model_validate_json(row[0])
            if card.card_key != card_key:
                raise sqlite3.DatabaseError("Card does not match its stored key")
            return card

    def get_original_by_card_key(
        self,
        card_key: UUID,
        *,
        workspace_file: ProfileWorkspaceFile | None = None,
    ) -> PostingCard | None:
        """Get the initial version of a stored card.

        Args:
            card_key: The posting card to find.

        Returns:
            The initial card, or None if it does not exist.
        """
        with posting_transaction(self._database_path, workspace_file) as connection:
            row = connection.execute(
                _SELECT_ORIGINAL_POSTING_CARD_BY_CARD_KEY,
                (str(card_key),),
            ).fetchone()
            if row is None:
                return None
            card = PostingCard.model_validate_json(row[0])
            if workspace_file is not None and card.card_key != card_key:
                raise sqlite3.DatabaseError("Original Card does not match its stored key")
            return card

    def get_by_import_key(
        self,
        import_key: UUID,
    ) -> tuple[PostingCard, ...]:
        """Get all cards created from one import request.

        Args:
            import_key: The source import request to find cards for.

        Returns:
            Stored cards ordered by creation time and card key.
        """
        connection = sqlite3.connect(self._database_path)

        try:
            rows = connection.execute(
                _SELECT_POSTING_CARDS_BY_IMPORT_KEY,
                (str(import_key),),
            ).fetchall()
        finally:
            connection.close()

        return tuple(
            PostingCard.model_validate_json(row[0])
            for row in rows
        )

    def exists(self, card_key: UUID) -> bool:
        """Check whether a posting card is stored.

        Args:
            card_key: The posting card to find.

        Returns:
            True if the card exists, otherwise False.
        """
        connection = sqlite3.connect(self._database_path)

        try:
            return self.exists_on(connection, card_key)
        finally:
            connection.close()

    @staticmethod
    def exists_on(connection: sqlite3.Connection, card_key: UUID) -> bool:
        return connection.execute(
            _CHECK_POSTING_CARD_EXISTS, (str(card_key),)
        ).fetchone() is not None

    def get_all(
        self, *, workspace_file: ProfileWorkspaceFile | None = None,
    ) -> tuple[PostingCard, ...]:
        """Get all stored posting cards.

        Returns:
            Stored cards ordered from newest to oldest.
        """
        with posting_transaction(self._database_path, workspace_file) as connection:
            rows = connection.execute(_SELECT_ALL_POSTING_CARDS).fetchall()
            return tuple(PostingCard.model_validate_json(row[0]) for row in rows)

    def delete(self, card_key: UUID) -> bool:
        """Delete one stored posting card.

        Args:
            card_key: The posting card to delete.

        Returns:
            True if the card was deleted, otherwise False.
        """
        connection = sqlite3.connect(self._database_path)

        try:
            connection.execute("PRAGMA foreign_keys = ON")
            deleted = self._delete_card(connection, card_key)
            connection.commit()
        finally:
            connection.close()

        return deleted

    def delete_in_workspace(
        self,
        card_key: UUID,
        *,
        expected_revision: int,
        workspace_file: ProfileWorkspaceFile,
    ) -> bool:
        with posting_transaction(
            self._database_path, workspace_file, write=True, foreign_keys=True,
        ) as connection:
            row = connection.execute(
                _SELECT_POSTING_CARD_BY_CARD_KEY,
                (str(card_key),),
            ).fetchone()
            if row is None:
                return False
            current = PostingCard.model_validate_json(row[0])
            if current.card_key != card_key:
                raise sqlite3.DatabaseError("Card does not match its stored key")
            if current.revision != expected_revision:
                raise PostingCardDeleteRevisionConflict()
            if not self._delete_card(connection, card_key):
                raise sqlite3.DatabaseError("Could not delete the selected Card")
            return True

    @staticmethod
    def _delete_card(connection: sqlite3.Connection, card_key: UUID) -> bool:
        return connection.execute(
            _DELETE_POSTING_CARD_BY_CARD_KEY, (str(card_key),)
        ).rowcount > 0

    @staticmethod
    def read_import_key(connection: sqlite3.Connection, card_key: UUID) -> UUID | None:
        row = connection.execute(
            "SELECT import_key FROM posting_cards WHERE card_key = ?", (str(card_key),),
        ).fetchone()
        return UUID(row[0]) if row else None

    def update(self, new_card: PostingCard) -> bool:
        """Replace the current card while preserving its initial version.

        Args:
            new_card: The validated posting card to store.

        Returns:
            True if the card was updated, otherwise False.
        """
        with closing(sqlite3.connect(self._database_path)) as connection, connection:
            return self._replace_current(connection, new_card)

    def update_current(
        self,
        card_key: UUID,
        apply: Callable[[PostingCard, PostingCard], PostingCard],
    ) -> tuple[PostingCard, bool] | None:
        """Apply a checked update to one committed Card snapshot."""
        with posting_transaction(
            self._database_path, self._workspace_file, write=True
        ) as connection:
            row = connection.execute(_SELECT_CARD_VERSIONS, (str(card_key),)).fetchone()
            if row is None:
                return None
            current, original = (
                PostingCard.model_validate_json(payload) for payload in row
            )
            if (
                current.card_key != card_key
                or original.card_key != card_key
                or current.import_key != original.import_key
                or current.created_at != original.created_at
            ):
                raise sqlite3.DatabaseError("Card does not match its original snapshot")
            updated = apply(current, original)
            if updated == current:
                return current, False
            updated = updated.model_copy(update={"revision": current.revision + 1})
            try:
                if not self._replace_current(connection, updated):
                    raise PostingCardUpdateWriteFailed()
                if self._record_update is not None:
                    self._record_update(connection, updated)
            except sqlite3.Error as error:
                raise PostingCardUpdateWriteFailed() from error
            return updated, True

    @staticmethod
    def _replace_current(connection: sqlite3.Connection, card: PostingCard) -> bool:
        company_name = card.posting.identity.company_name
        position_title = card.posting.identity.position_title
        return connection.execute(
            _UPDATE_POSTING_CARD_BY_CARD_KEY,
            (
                str(card.import_key),
                card.schema_version,
                card.created_at.isoformat(),
                company_name.value if company_name is not None else None,
                position_title.value if position_title is not None else None,
                card.model_dump_json(),
                str(card.card_key),
            ),
        ).rowcount > 0
