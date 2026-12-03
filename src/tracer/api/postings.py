import sqlite3
from pathlib import Path
from typing import Annotated, Callable, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Header, HTTPException, Response, status
from openai import OpenAI
from pydantic import ValidationError

from tracer.errors.settings_errors import PostingParserConfigurationError, UserSettingsWorkspaceChanged
from tracer.market.card_confirmation import (
    MarketObservedPostingAlreadyLinked,
    MarketObservedPostingMismatch,
    MarketObservedPostingStale,
)
from tracer.postings import (
    PostingCard,
    PostingImportRequest,
    PostingImportSource,
    PostingParseResult,
)
from tracer.postings.models.posting_card import InvalidPostingCardContent
from tracer.postings.models.posting_source_check import PostingSourceCheck
from tracer.postings.models.posting_watchlist import WatchedPostingCard
from tracer.postings.parsers.openai_posting_parser import (
    OpenAIPostingParser,
)
from tracer.postings.services.create_posting_card import (
    CreatePostingCardService,
)
from tracer.postings.services.posting_source_checks import (
    PostingSourceCheckService,
    SourceCheckConflict,
    SourceCheckUnavailable,
)
from tracer.postings.services.resolve_posting_parser import ResolvePostingParserService
from tracer.postings.services.update_posting_card import (
    PostingCardRevisionConflict,
    UpdatePostingCardService,
)
from tracer.postings.stores.posting_card_store import (
    PostingCardCreationConflict,
    PostingCardCreationGone,
    PostingCardDeleteRevisionConflict,
    PostingCardImportNotFound,
    PostingCardStore,
    PostingCardUpdateWriteFailed,
)
from tracer.postings.stores.posting_import_request_store import (
    PostingImportRequestStore,
)
from tracer.postings.stores.posting_watchlist_store import PostingWatchlistStore
from tracer.postings.stores.workspace_transaction import posting_transaction
from tracer.settings.api_key_store import ApiKeyStore
from tracer.settings.settings_store import SettingsStore
from tracer.settings.workspace_file import ProfileWorkspaceFile

from .models.posting_models import (
    CreatePostingCardRequest,
    PostingCardCreationWorkspace,
    PostingCardSourceReceipt,
    RecordPostingSourceCheckRequest,
    UpdatePostingCardRequest,
    VerifyPostingCardCreationRequest,
)


CARD_CREATION_ID_HEADER = "Tracer-Card-Creation-Id"
CARD_CREATION_KEY_HEADER = "Tracer-Card-Creation-Key"
CARD_CREATION_WORKSPACE_HEADER = "Tracer-Card-Creation-Workspace"
CARD_CREATION_WORKSPACE_FILE_HEADER = "Tracer-Card-Creation-Workspace-File"
CARD_CREATION_INVALID_DETAIL = "posting.card_content_invalid"
CARD_CREATION_WORKSPACE_CHANGED = "posting.card_creation_workspace_changed"
CARD_EDIT_WORKSPACE_FILE_HEADER = "Tracer-Card-Edit-Workspace-File"
EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER = "Tracer-Expected-Card-Edit-Workspace-File"
CONFIRM_CARD_EDIT_WORKSPACE_HEADER = "Tracer-Confirm-Card-Edit-Workspace"
EXPECTED_CARD_REVISION_HEADER = "Tracer-Expected-Card-Revision"
CARD_EDIT_WORKSPACE_CHANGED = "posting.card_edit_workspace_changed"
CARD_EDIT_WORKSPACE_FILE_PATTERN = r"^[a-f0-9]{64}$"
ExpectedCardEditWorkspaceFile = Annotated[str | None, Header(
    alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER,
    pattern=CARD_EDIT_WORKSPACE_FILE_PATTERN,
)]
RequiredCardEditWorkspaceFile = Annotated[str, Header(
    alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER,
    pattern=CARD_EDIT_WORKSPACE_FILE_PATTERN,
)]
CardActivityKind = Literal["card_saved", "card_updated"]


def card_edit_workspace_changed() -> HTTPException:
    return HTTPException(
        status.HTTP_409_CONFLICT,
        detail=CARD_EDIT_WORKSPACE_CHANGED,
        headers={"Cache-Control": "no-store"},
    )


def create_postings_router(
    *,
    database_path: Path,
    workspace_id: str,
    posting_parser: OpenAIPostingParser | None = None,
    api_key_store: ApiKeyStore | None = None,
    activity_hook: Callable[[CardActivityKind, PostingCard], None] | None = None,
    scoped_activity_hook: Callable[
        [CardActivityKind, PostingCard, ProfileWorkspaceFile], None
    ]
    | None = None,
    record_card_update: Callable[[sqlite3.Connection, PostingCard], None] | None = None,
) -> APIRouter:
    """Create the routes for posting imports and cards.

    Args:
        database_path: The SQLite database file to use.
        workspace_id: The identifier for the active app instance.
        posting_parser: An optional parser supplied by tests or the caller.
        api_key_store: Optional shared, lazily initialized credential storage.
        activity_hook: Optional best-effort recorder, called after committed Card writes.
        scoped_activity_hook: Recorder that uses the Card workspace for its transaction.
        record_card_update: Recorder called inside the transaction for a changed Card.

    Returns:
        The configured postings router.
    """
    settings_store = SettingsStore(database_path, scope_profile_file=True)
    workspace_file = settings_store.profile_file
    assert workspace_file is not None
    posting_import_request_store = PostingImportRequestStore(
        database_path, workspace_file=workspace_file
    )
    posting_card_store = PostingCardStore(
        database_path, workspace_file=workspace_file, record_update=record_card_update
    )
    create_posting_card_service = CreatePostingCardService(posting_card_store)
    update_posting_card_service = UpdatePostingCardService(posting_card_store)
    source_checks = PostingSourceCheckService(database_path)
    watchlist = PostingWatchlistStore(database_path)
    router = APIRouter(prefix="/posting", tags=["postings"])
    resolve_posting_parser_service = ResolvePostingParserService(
        settings_store,
        api_key_store if api_key_store is not None else ApiKeyStore(),
        # Keep client creation lazy and use the same constructor boundary as the
        # existing runtime, including callers that replace it with a fake SDK.
        client_factory=lambda **kwargs: OpenAI(**kwargs),
    )

    def record_activity(kind: CardActivityKind, card: PostingCard) -> None:
        try:
            if scoped_activity_hook is not None:
                scoped_activity_hook(kind, card, workspace_file)
            elif activity_hook is not None:
                activity_hook(kind, card)
        except (sqlite3.Error, UserSettingsWorkspaceChanged):
            # The Card is already committed. Activity stays best-effort.
            pass

    def get_posting_import(import_key: UUID) -> PostingImportRequest:
        request = posting_import_request_store.get(import_key)
        if request is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Posting import not found",
            )

        return request

    def card_edit_headers() -> dict[str, str]:
        return {"Cache-Control": "no-store", CARD_EDIT_WORKSPACE_FILE_HEADER: workspace_file.scope}

    def source_workspace(expected: str | None) -> ProfileWorkspaceFile | None:
        if expected is None:
            return None
        if expected != workspace_file.scope:
            raise card_edit_workspace_changed()
        return workspace_file

    def get_posting_card(
        card_key: UUID, *, headers: dict[str, str] | None = None
    ) -> PostingCard:
        try:
            card = posting_card_store.get_by_card_key(card_key)
        except UserSettingsWorkspaceChanged:
            raise card_edit_workspace_changed() from None
        except (sqlite3.Error, ValidationError):
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="posting.card_storage_unavailable",
                headers={"Cache-Control": "no-store"},
            ) from None
        if card is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Posting card not found",
                headers=headers,
            )
        return card

    @router.get("/card-creation-workspace")
    def read_card_creation_workspace(
        response: Response,
    ) -> PostingCardCreationWorkspace:
        headers = {"Cache-Control": "no-store"}
        try:
            with posting_transaction(database_path, workspace_file):
                identity = PostingCardCreationWorkspace(
                    workspace_id=UUID(workspace_id), workspace_file=workspace_file.scope
                )
        except UserSettingsWorkspaceChanged:
            raise HTTPException(
                409, detail=CARD_CREATION_WORKSPACE_CHANGED, headers=headers
            ) from None
        except sqlite3.Error:
            raise HTTPException(
                503, detail="posting.card_storage_unavailable", headers=headers
            ) from None
        response.headers.update(headers)
        return identity

    @router.post(
        "/import",
        status_code=status.HTTP_201_CREATED,
    )
    def create_posting_import(
        source: PostingImportSource,
        response: Response,
    ) -> PostingImportRequest:
        request = PostingImportRequest(
            import_key=uuid4(),
            source=source,
        )
        try:
            posting_import_request_store.add(request)
        except UserSettingsWorkspaceChanged:
            raise HTTPException(409, detail=CARD_CREATION_WORKSPACE_CHANGED) from None
        response.headers[CARD_CREATION_WORKSPACE_HEADER] = workspace_id
        response.headers[CARD_CREATION_WORKSPACE_FILE_HEADER] = workspace_file.scope

        return request

    @router.post("/import/workspace-submit", status_code=status.HTTP_201_CREATED)
    def create_posting_import_in_workspace(
        source: PostingImportSource, response: Response,
        expected_workspace_file: RequiredCardEditWorkspaceFile,
    ) -> PostingImportRequest:
        source_workspace(expected_workspace_file)
        response.headers["Cache-Control"] = "no-store"
        return create_posting_import(source, response)

    @router.get("/import")
    def read_posting_imports() -> tuple[PostingImportRequest, ...]:
        return posting_import_request_store.get_all()

    @router.get("/import/{import_key}")
    def read_posting_import(
        import_key: UUID,
    ) -> PostingImportRequest:
        return get_posting_import(import_key)

    @router.delete(
        "/import/{import_key}",
        status_code=status.HTTP_204_NO_CONTENT,
    )
    def delete_posting_import(import_key: UUID) -> None:
        if not posting_import_request_store.delete(import_key):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Posting import not found",
            )

    @router.post("/import/{import_key}/parse-results")
    def create_posting_parse_result(
        import_key: UUID,
    ) -> PostingParseResult:
        request = get_posting_import(import_key)

        try:
            # Explicit parser injection remains authoritative and does not read
            # settings or credentials, even if the saved configuration is invalid.
            if posting_parser is not None:
                parsed = posting_parser.parse(request)
            else:
                with resolve_posting_parser_service.resolve() as parser:
                    parsed = parser.parse(request)
        except PostingParserConfigurationError as error:
            posting_import_request_store.mark_parse_result(request, failed=True)
            raise HTTPException(
                status_code=503,
                detail={
                    "code": error.code,
                    "message": "Posting parsing settings or credentials are unavailable. Review Settings and try again.",
                    "context": {},
                },
            ) from None
        except Exception:
            posting_import_request_store.mark_parse_result(request, failed=True)
            # SDK errors can contain API keys, private posting text or response
            # bodies. Return a fixed message without logging or serializing them.
            raise HTTPException(
                status_code=502,
                detail={
                    "code": "posting.parse_failed",
                    "message": "Could not parse the posting. Check your parsing configuration and try again.",
                    "context": {},
                },
            ) from None

        posting_import_request_store.mark_parse_result(request, failed=not parsed.postings)
        return parsed

    @router.post(
        "/card",
        status_code=status.HTTP_201_CREATED,
        responses={
            status.HTTP_200_OK: {"model": PostingCard},
            status.HTTP_409_CONFLICT: {
                "description": "The workspace changed or the confirmation conflicts with saved data."
            },
            status.HTTP_410_GONE: {
                "description": "The card for this creation ID was deleted."
            },
        },
    )
    def create_posting_card(
        request: CreatePostingCardRequest,
        response: Response,
    ) -> PostingCard:
        receipt_headers = {}
        if request.creation_id is not None:
            receipt_headers[CARD_CREATION_ID_HEADER] = str(request.creation_id)
        expected_file = request.expected_workspace_file
        expected_id = request.expected_workspace_id
        matches_workspace = (
            expected_file == workspace_file.scope
            if expected_file is not None
            else expected_id is None or str(expected_id) == workspace_id
        )
        if not matches_workspace:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                detail=CARD_CREATION_WORKSPACE_CHANGED,
                headers=receipt_headers,
            )
        if request.creation_id is None and request.observed_posting is None:
            get_posting_import(request.import_key)

        try:
            card, created = create_posting_card_service.confirm(
                import_key=request.import_key,
                posting=request.posting,
                posting_alias=request.posting_alias,
                user_notes=request.user_notes,
                tags=request.tags,
                creation_id=request.creation_id,
                observed_posting=request.observed_posting,
            )
        except InvalidPostingCardContent as error:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=CARD_CREATION_INVALID_DETAIL if receipt_headers else str(error),
                headers=receipt_headers,
            ) from None
        except UserSettingsWorkspaceChanged:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                detail=CARD_CREATION_WORKSPACE_CHANGED,
                headers=receipt_headers,
            ) from None
        except PostingCardImportNotFound:
            raise HTTPException(
                status.HTTP_404_NOT_FOUND,
                detail="Posting import not found",
                headers=receipt_headers,
            ) from None
        except PostingCardCreationConflict:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                detail="posting.card_creation_conflict",
                headers=receipt_headers,
            ) from None
        except PostingCardCreationGone:
            raise HTTPException(
                status.HTTP_410_GONE,
                detail="posting.card_creation_gone",
                headers=receipt_headers,
            ) from None
        except MarketObservedPostingStale:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                detail="market.observed_posting_stale",
                headers=receipt_headers,
            ) from None
        except MarketObservedPostingAlreadyLinked:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                detail="market.observed_posting_already_linked",
                headers=receipt_headers,
            ) from None
        except MarketObservedPostingMismatch:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="market.observed_posting_mismatch",
                headers=receipt_headers,
            ) from None
        except sqlite3.Error:
            if request.observed_posting is None:
                raise
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="market.storage_unavailable",
                headers=receipt_headers,
            ) from None
        if request.creation_id is not None:
            response.headers.update(receipt_headers)
            response.headers[CARD_CREATION_KEY_HEADER] = str(card.card_key)
        response.headers[CARD_EDIT_WORKSPACE_FILE_HEADER] = workspace_file.scope
        if created:
            record_activity("card_saved", card)
        else:
            response.status_code = status.HTTP_200_OK
        return card

    @router.post("/card/creation-receipt")
    def read_card_creation_receipt(
        request: VerifyPostingCardCreationRequest,
        response: Response,
    ) -> PostingCard:
        headers = {
            "Cache-Control": "no-store",
            CARD_CREATION_ID_HEADER: str(request.creation_id),
        }
        if request.expected_workspace_file != workspace_file.scope:
            raise HTTPException(
                409, detail=CARD_CREATION_WORKSPACE_CHANGED, headers=headers
            )
        try:
            card = create_posting_card_service.verify_receipt(
                import_key=request.import_key,
                posting=request.posting,
                posting_alias=request.posting_alias,
                user_notes=request.user_notes,
                tags=request.tags,
                creation_id=request.creation_id,
                observed_posting=request.observed_posting,
            )
        except UserSettingsWorkspaceChanged:
            raise HTTPException(
                409, detail=CARD_CREATION_WORKSPACE_CHANGED, headers=headers
            ) from None
        except PostingCardCreationConflict:
            raise HTTPException(
                409, detail="posting.card_creation_conflict", headers=headers
            ) from None
        except PostingCardCreationGone:
            raise HTTPException(
                410, detail="posting.card_creation_gone", headers=headers
            ) from None
        except InvalidPostingCardContent:
            raise HTTPException(
                422, detail=CARD_CREATION_INVALID_DETAIL, headers=headers
            ) from None
        except (sqlite3.Error, ValidationError):
            raise HTTPException(
                503, detail="posting.card_storage_unavailable", headers=headers
            ) from None
        if card is None:
            raise HTTPException(
                404, detail="posting.card_creation_receipt_not_found", headers=headers
            )
        response.headers.update(headers)
        response.headers[CARD_CREATION_KEY_HEADER] = str(card.card_key)
        response.headers[CARD_EDIT_WORKSPACE_FILE_HEADER] = workspace_file.scope
        return card

    @router.get("/card/{card_key}")
    def read_posting_card(
        card_key: UUID,
        response: Response,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> PostingCard:
        if expected_workspace_file is not None and expected_workspace_file != workspace_file.scope:
            raise card_edit_workspace_changed()
        headers = card_edit_headers()
        card = get_posting_card(card_key, headers=headers)
        response.headers.update(headers)
        return card

    @router.get("/card/{card_key}/source-receipt", response_model_exclude_unset=True)
    def read_posting_card_source_receipt(
        card_key: UUID,
        response: Response,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> PostingCardSourceReceipt | None:
        workspace = source_workspace(expected_workspace_file)
        try:
            with posting_transaction(database_path, workspace_file) as connection:
                import_key = PostingCardStore.read_import_key(connection, card_key)
                receipt = (
                    PostingImportRequestStore.read(connection, import_key)
                    if import_key is not None else None
                )
        except UserSettingsWorkspaceChanged:
            raise card_edit_workspace_changed() from None
        except (sqlite3.Error, ValidationError):
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="posting.card_storage_unavailable",
                headers={"Cache-Control": "no-store"},
            ) from None
        headers = card_edit_headers() if workspace is not None else {}
        if import_key is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Posting card not found", headers=headers)
        response.headers.update(headers)
        if receipt is None:
            return None

        source = PostingCardSourceReceipt(
            kind=receipt.source.kind,
            submitted_at=receipt.submitted_at,
            source_url=receipt.source_url,
        )
        if workspace is not None:
            source.card_key = card_key
            source.import_key = receipt.import_key
        return source

    @router.get("/card/{card_key}/source-checks")
    def read_posting_source_checks(
        card_key: UUID,
        response: Response,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> tuple[PostingSourceCheck, ...]:
        workspace = source_workspace(expected_workspace_file)
        try:
            checks = source_checks.list_for_card(card_key, workspace_file=workspace)
        except UserSettingsWorkspaceChanged:
            raise card_edit_workspace_changed() from None
        headers = card_edit_headers() if workspace is not None else {}
        if checks is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Posting card not found", headers=headers)
        response.headers.update(headers)
        return checks

    def save_source_check(
        card_key: UUID, request: RecordPostingSourceCheckRequest, response: Response,
        workspace: ProfileWorkspaceFile | None,
    ) -> PostingSourceCheck:
        headers = card_edit_headers() if workspace is not None else {}
        try:
            saved = source_checks.record(card_key, request.check_id, request.result, workspace_file=workspace)
        except UserSettingsWorkspaceChanged:
            raise card_edit_workspace_changed() from None
        except SourceCheckConflict:
            raise HTTPException(status.HTTP_409_CONFLICT, detail="posting.source_check_conflict", headers=headers) from None
        except SourceCheckUnavailable:
            raise HTTPException(status.HTTP_409_CONFLICT, detail="posting.source_check_unavailable", headers=headers) from None
        except (sqlite3.Error, ValidationError):
            if workspace is None:
                raise
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="posting.card_storage_unavailable",
                headers={"Cache-Control": "no-store"},
            ) from None
        if saved is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Posting card not found", headers=headers)

        check, created = saved
        if not created:
            response.status_code = status.HTTP_200_OK
        response.headers.update(headers)
        return check

    @router.post(
        "/card/{card_key}/source-checks",
        status_code=status.HTTP_201_CREATED,
        responses={status.HTTP_200_OK: {"model": PostingSourceCheck}},
    )
    def record_posting_source_check(
        card_key: UUID, request: RecordPostingSourceCheckRequest, response: Response,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> PostingSourceCheck:
        if expected_workspace_file is not None:
            raise card_edit_workspace_changed()
        return save_source_check(card_key, request, response, None)

    @router.post(
        "/card/{card_key}/source-checks/workspace-record",
        status_code=status.HTTP_201_CREATED,
        responses={status.HTTP_200_OK: {"model": PostingSourceCheck}},
    )
    def record_posting_source_check_in_workspace(
        card_key: UUID, request: RecordPostingSourceCheckRequest, response: Response,
        expected_workspace_file: RequiredCardEditWorkspaceFile,
    ) -> PostingSourceCheck:
        return save_source_check(card_key, request, response, source_workspace(expected_workspace_file))

    @router.get("/card/{card_key}/original")
    def read_original_posting_card(
        card_key: UUID,
        response: Response,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> PostingCard:
        if expected_workspace_file is not None and expected_workspace_file != workspace_file.scope:
            raise card_edit_workspace_changed()
        headers = card_edit_headers() if expected_workspace_file is not None else {}
        try:
            card = posting_card_store.get_original_by_card_key(
                card_key, workspace_file=workspace_file if expected_workspace_file is not None else None,
            )
        except UserSettingsWorkspaceChanged:
            raise card_edit_workspace_changed() from None
        except (sqlite3.Error, ValidationError):
            if expected_workspace_file is None:
                raise
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="posting.card_storage_unavailable",
                headers={"Cache-Control": "no-store"},
            ) from None
        if card is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Posting card not found",
                headers=headers,
            )

        response.headers.update(headers)
        return card

    @router.get("/card")
    def read_posting_cards(
        response: Response,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
        confirm_workspace: Annotated[bool, Header(alias=CONFIRM_CARD_EDIT_WORKSPACE_HEADER)] = False,
    ) -> tuple[PostingCard, ...]:
        if expected_workspace_file is None and not confirm_workspace:
            return posting_card_store.get_all()
        if expected_workspace_file is not None and expected_workspace_file != workspace_file.scope:
            raise card_edit_workspace_changed()
        try:
            cards = posting_card_store.get_all(workspace_file=workspace_file)
        except UserSettingsWorkspaceChanged:
            raise card_edit_workspace_changed() from None
        except (sqlite3.Error, ValidationError):
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="posting.card_storage_unavailable",
                headers={"Cache-Control": "no-store"},
            ) from None
        response.headers.update(card_edit_headers())
        return cards

    @router.get("/watchlist")
    def read_posting_watchlist() -> tuple[WatchedPostingCard, ...]:
        return watchlist.list_watched()

    @router.put("/watchlist/{card_key}")
    def watch_posting_card(card_key: UUID) -> WatchedPostingCard:
        watched = watchlist.watch(card_key)
        if watched is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Posting card not found")
        return watched

    @router.delete("/watchlist/{card_key}", status_code=status.HTTP_204_NO_CONTENT)
    def unwatch_posting_card(
        card_key: UUID, expected_watch_id: UUID | None = None
    ) -> None:
        if not watchlist.unwatch(card_key, expected_watch_id):
            raise HTTPException(
                status.HTTP_412_PRECONDITION_FAILED,
                detail="Watch membership has changed",
            )

    def save_posting_card(
        card_key: UUID,
        request: UpdatePostingCardRequest,
        response: Response,
        *,
        scoped: bool = False,
    ) -> PostingCard:
        headers = card_edit_headers()
        try:
            result = update_posting_card_service.update_user_content(
                card_key=card_key,
                request=request,
            )
        except UserSettingsWorkspaceChanged:
            raise card_edit_workspace_changed() from None
        except PostingCardRevisionConflict as error:
            raise HTTPException(status.HTTP_409_CONFLICT, detail=str(error), headers=headers) from None
        except InvalidPostingCardContent as error:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(error), headers=headers) from None
        except (sqlite3.Error, ValidationError, PostingCardUpdateWriteFailed) as error:
            if not scoped and not isinstance(error, PostingCardUpdateWriteFailed):
                raise
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="posting.card_storage_unavailable",
                headers={"Cache-Control": "no-store"},
            ) from None
        if result is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Posting card not found",
                headers=headers,
            )

        card, changed = result
        if changed and record_card_update is None:
            record_activity("card_updated", card)
        response.headers.update(headers)
        return card

    @router.patch("/card/{card_key}")
    def update_posting_card(
        card_key: UUID,
        request: UpdatePostingCardRequest,
        response: Response,
        expected_workspace_file: Annotated[str | None, Header(
            alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER,
        )] = None,
    ) -> PostingCard:
        if expected_workspace_file is not None:
            raise card_edit_workspace_changed()
        return save_posting_card(card_key, request, response)

    @router.patch("/card/{card_key}/workspace-edit")
    def update_posting_card_in_workspace(
        card_key: UUID,
        request: UpdatePostingCardRequest,
        response: Response,
        expected_workspace_file: Annotated[str, Header(
            alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER,
            pattern=CARD_EDIT_WORKSPACE_FILE_PATTERN,
        )],
    ) -> PostingCard:
        if expected_workspace_file != workspace_file.scope:
            raise card_edit_workspace_changed()
        return save_posting_card(card_key, request, response, scoped=True)

    @router.delete(
        "/card/{card_key}",
        status_code=status.HTTP_204_NO_CONTENT,
    )
    def delete_posting_card(
        card_key: UUID,
        expected_workspace_file: Annotated[str | None, Header(
            alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER,
        )] = None,
        expected_revision: Annotated[str | None, Header(alias=EXPECTED_CARD_REVISION_HEADER)] = None,
    ) -> None:
        if expected_workspace_file is not None or expected_revision is not None:
            raise card_edit_workspace_changed()
        if not posting_card_store.delete(card_key):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Posting card not found",
            )

    @router.delete("/card/{card_key}/workspace-delete", status_code=status.HTTP_204_NO_CONTENT)
    def delete_posting_card_in_workspace(
        card_key: UUID,
        response: Response,
        expected_workspace_file: Annotated[str, Header(
            alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER,
            pattern=CARD_EDIT_WORKSPACE_FILE_PATTERN,
        )],
        expected_revision: Annotated[int, Header(alias=EXPECTED_CARD_REVISION_HEADER, ge=0)],
    ) -> None:
        if expected_workspace_file != workspace_file.scope:
            raise card_edit_workspace_changed()
        headers = card_edit_headers()
        try:
            deleted = posting_card_store.delete_in_workspace(
                card_key, expected_revision=expected_revision, workspace_file=workspace_file,
            )
        except UserSettingsWorkspaceChanged:
            raise card_edit_workspace_changed() from None
        except PostingCardDeleteRevisionConflict:
            raise HTTPException(
                status.HTTP_409_CONFLICT, detail="posting.card_revision_conflict", headers=headers,
            ) from None
        except (sqlite3.Error, ValidationError):
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="posting.card_storage_unavailable",
                headers={"Cache-Control": "no-store"},
            ) from None
        if not deleted:
            raise HTTPException(
                status.HTTP_404_NOT_FOUND, detail="Posting card not found", headers=headers,
            )
        response.headers.update(headers)

    return router
