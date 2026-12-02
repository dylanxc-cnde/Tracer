import sqlite3
from pathlib import Path
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

from tracer.errors.settings_errors import UserSettingsWorkspaceChanged
from tracer.market.models import (
    ImportedMarketObservation,
    MarketCardDraft,
    MarketCardHistory,
    MarketObservedPostingReference,
    MarketRelinkCandidate,
    MarketTracking,
    MarketTrackingReview,
    MarketTrackingReviewItem,
    SaveMarketTracking,
    SaveMarketTrackingReview,
    SnapshotDigest,
)
from tracer.market.relink import MarketRelinkError, MarketRelinkService
from tracer.market.service import (
    FutureMarketObservation,
    MarketCardDraftPostingMissing,
    MarketCardDraftStale,
    MarketObservationChanged,
    MarketObservationService,
    MarketTrackingError,
)
from tracer.market.store import MarketObservationStore
from tracer.settings.workspace_file import ProfileWorkspaceFile

from .postings import (
    CARD_EDIT_WORKSPACE_FILE_HEADER,
    CARD_EDIT_WORKSPACE_FILE_PATTERN,
    CONFIRM_CARD_EDIT_WORKSPACE_HEADER,
    EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER,
    card_edit_workspace_changed,
)


_MAX_BODY_BYTES = 1024 * 1024
_NO_STORE = {"Cache-Control": "no-store"}
_ExpectedWorkspaceFile = Annotated[str | None, Header(
    alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER, pattern=CARD_EDIT_WORKSPACE_FILE_PATTERN,
)]

_RequiredWorkspaceFile = Annotated[str, Header(
    alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER, pattern=CARD_EDIT_WORKSPACE_FILE_PATTERN,
)]
_ExpectedObservationDigest = Annotated[str, Query(pattern=r"^(?:[0-9a-f]{64}|empty)$")]


class _NoStoreMarketRoute(APIRoute):
    invalid_request_code: str

    def get_route_handler(self):
        handle = super().get_route_handler()

        async def handle_without_cache(request: Request) -> Response:
            try:
                response = await handle(request)
            except RequestValidationError:
                raise HTTPException(
                    422, detail={"code": self.invalid_request_code}, headers=_NO_STORE,
                ) from None
            except HTTPException as error:
                error.headers = {**(error.headers or {}), **_NO_STORE}
                raise
            response.headers.update(_NO_STORE)
            return response

        return handle_without_cache


class _RelinkRoute(_NoStoreMarketRoute):
    invalid_request_code = "market.relink_invalid_request"


class _CardOriginRoute(_NoStoreMarketRoute):
    invalid_request_code = "market.card_origin_invalid_request"


class _ObservationRoute(_NoStoreMarketRoute):
    invalid_request_code = "market.observation_invalid_request"


class _TrackingRoute(_NoStoreMarketRoute):
    invalid_request_code = "market.invalid_tracking"


class _TrackingReviewRoute(_NoStoreMarketRoute):
    invalid_request_code = "market.invalid_tracking_review"


class _CardHistoryRoute(_NoStoreMarketRoute):
    invalid_request_code = "market.card_history_invalid_request"


class MarketCardOrigin(MarketObservedPostingReference):
    card_key: UUID


def _invalid_observation(issues: list[dict]) -> HTTPException:
    return HTTPException(
        status_code=422,
        detail={"code": "market.invalid_observation", "issues": issues},
    )


def _validation_issues(error: ValidationError) -> list[dict]:
    issues = []
    for item in error.errors(include_input=False, include_url=False)[:32]:
        code = item["type"]
        path = list(item["loc"])
        if code == "extra_forbidden":
            path.pop()
        elif code == "market.duplicate_posting_id":
            path.extend((item["ctx"]["index"], "source_posting_id"))
        elif code == "market.duplicate_workplace":
            path.append(item["ctx"]["index"])
        elif code == "market.license_url_required":
            path.append("license_url")
        elif code == "market.attribution_required":
            path.append("attribution")
        issues.append({"path": path, "code": code})
    return issues


async def _json_body(request: Request, *, optional: bool = False) -> bytes:
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip()
    json_type = content_type.lower() == "application/json"
    if not json_type and (not optional or content_type):
        raise HTTPException(415, detail={"code": "market.unsupported_media_type"})
    payload = bytearray()
    try:
        async for chunk in request.stream():
            if len(payload) + len(chunk) > _MAX_BODY_BYTES:
                raise HTTPException(
                    413, detail={"code": "market.observation_too_large"}
                )
            payload.extend(chunk)
    except ClientDisconnect:
        raise HTTPException(400, detail={"code": "market.incomplete_upload"}) from None
    if payload and not json_type:
        raise HTTPException(415, detail={"code": "market.unsupported_media_type"})
    return bytes(payload)


def _storage_unavailable(*, headers: dict[str, str] | None = None) -> HTTPException:
    return HTTPException(503, detail={"code": "market.storage_unavailable"}, headers=headers)


def _observation_workspace_changed() -> HTTPException:
    return HTTPException(409, detail={"code": "market.observation_workspace_changed"}, headers=_NO_STORE)


def _tracking_workspace_changed() -> HTTPException:
    return HTTPException(409, detail={"code": "market.tracking_workspace_changed"}, headers=_NO_STORE)


def create_market_router(*, database_path: Path) -> APIRouter:
    router = APIRouter(prefix="/market", tags=["market"])
    store = MarketObservationStore(database_path)
    service = MarketObservationService(store)
    workspace_file = ProfileWorkspaceFile(database_path)
    relink_service = MarketRelinkService(store)
    relinks = APIRouter(route_class=_RelinkRoute)

    def expected_workspace(scope: str | None) -> ProfileWorkspaceFile | None:
        if scope is None:
            return None
        if scope != workspace_file.scope:
            raise UserSettingsWorkspaceChanged()
        return workspace_file

    def read_market_observation(
        response: Response, expected_workspace_file: _ExpectedWorkspaceFile = None,
        confirm_workspace: Annotated[bool, Header(alias=CONFIRM_CARD_EDIT_WORKSPACE_HEADER)] = False,
    ) -> ImportedMarketObservation | None:
        try:
            workspace = expected_workspace(expected_workspace_file) or (workspace_file if confirm_workspace else None)
            observation = service.read(workspace_file=workspace)
        except UserSettingsWorkspaceChanged:
            raise _observation_workspace_changed() from None
        except sqlite3.Error:
            raise _storage_unavailable() from None
        if workspace is not None:
            response.headers[CARD_EDIT_WORKSPACE_FILE_HEADER] = workspace.scope
        return observation

    router.add_api_route("/observation", read_market_observation, methods=["GET"],
                         route_class_override=_ObservationRoute)

    def read_market_card_origin(
        card_key: UUID,
        response: Response,
        expected_workspace_file: _ExpectedWorkspaceFile = None,
    ) -> MarketCardOrigin | None:
        try:
            workspace = expected_workspace(expected_workspace_file)
            reference = service.read_card_origin(card_key, workspace_file=workspace)
        except UserSettingsWorkspaceChanged:
            raise HTTPException(409, detail={"code": "market.card_origin_workspace_changed"}) from None
        except sqlite3.Error:
            raise _storage_unavailable() from None
        if workspace is not None:
            response.headers[CARD_EDIT_WORKSPACE_FILE_HEADER] = workspace.scope
        if reference is None:
            return None
        return MarketCardOrigin(
            file_sha256=reference.file_sha256, posting_id=reference.posting_id, card_key=card_key,
        )

    router.add_api_route(
        "/observation/card-origin/{card_key}", read_market_card_origin, methods=["GET"],
        route_class_override=_CardOriginRoute,
    )

    def read_market_card_history(
        card_key: UUID,
        response: Response,
        expected_workspace_file: _ExpectedWorkspaceFile = None,
    ) -> MarketCardHistory | None:
        try:
            workspace = expected_workspace(expected_workspace_file)
            history = service.read_card_history(card_key, workspace_file=workspace)
        except UserSettingsWorkspaceChanged:
            raise card_edit_workspace_changed() from None
        except (sqlite3.Error, ValidationError):
            raise _storage_unavailable() from None
        if workspace is not None:
            response.headers[CARD_EDIT_WORKSPACE_FILE_HEADER] = workspace.scope
        return history

    router.add_api_route(
        "/observation/card-history/{card_key}", read_market_card_history, methods=["GET"],
        route_class_override=_CardHistoryRoute,
    )

    @router.get("/observation/card-draft")
    def read_market_card_draft(
        file_sha256: Annotated[SnapshotDigest, Query(min_length=64, max_length=64)],
        posting_id: Annotated[str, Query(min_length=1, max_length=_MAX_BODY_BYTES)],
        response: Response,
        expected_workspace_file: _ExpectedWorkspaceFile = None,
    ) -> MarketCardDraft:
        try:
            workspace = expected_workspace(expected_workspace_file)
            draft = service.read_card_draft(file_sha256, posting_id, workspace_file=workspace)
        except UserSettingsWorkspaceChanged:
            raise HTTPException(
                409, detail={"code": "market.card_draft_workspace_changed"}, headers=_NO_STORE,
            ) from None
        except MarketCardDraftStale:
            raise HTTPException(
                409, detail={"code": "market.card_draft_stale"}, headers=_NO_STORE
            ) from None
        except MarketCardDraftPostingMissing:
            raise HTTPException(
                404, detail={"code": "market.card_draft_posting_missing"}, headers=_NO_STORE
            ) from None
        except sqlite3.Error:
            raise _storage_unavailable(headers=_NO_STORE) from None
        response.headers.update(_NO_STORE)
        if workspace is not None:
            response.headers[CARD_EDIT_WORKSPACE_FILE_HEADER] = workspace.scope
        return draft

    def resolve_relink(
        file_sha256: str, posting_id: str, *,
        original_json: bytes | None = None,
        confirmation: tuple[str, UUID] | None = None,
    ) -> MarketRelinkCandidate | None:
        try:
            reference = MarketObservedPostingReference(file_sha256=file_sha256, posting_id=posting_id)
            return relink_service.relink(
                reference, original_json=original_json, confirmation=confirmation,
            )
        except MarketRelinkError as error:
            code = str(error)
            status = {
                "market.relink_posting_missing": 404,
                "market.relink_invalid_request": 422,
            }.get(code, 409)
            raise HTTPException(status, detail={"code": code}) from None
        except (sqlite3.Error, ValidationError):
            raise _storage_unavailable() from None

    @relinks.get("/observation/relink")
    def read_market_card_relink(
        file_sha256: Annotated[SnapshotDigest, Query()],
        posting_id: Annotated[str, Query(min_length=1, max_length=_MAX_BODY_BYTES)],
    ) -> MarketRelinkCandidate | None:
        return resolve_relink(file_sha256, posting_id)

    @relinks.post("/observation/relink")
    async def review_market_card_relink(
        file_sha256: Annotated[SnapshotDigest, Query()],
        posting_id: Annotated[str, Query(min_length=1, max_length=_MAX_BODY_BYTES)],
        request: Request,
    ) -> MarketRelinkCandidate | None:
        payload = await _json_body(request)
        return await run_in_threadpool(
            resolve_relink, file_sha256, posting_id, original_json=payload,
        )

    @relinks.put("/observation/relink")
    async def save_market_card_relink(
        file_sha256: Annotated[SnapshotDigest, Query()],
        posting_id: Annotated[str, Query(min_length=1, max_length=_MAX_BODY_BYTES)],
        original_file_sha256: Annotated[SnapshotDigest, Query()],
        card_key: UUID,
        request: Request,
    ) -> MarketRelinkCandidate | None:
        payload = await _json_body(request, optional=True)
        return await run_in_threadpool(
            resolve_relink, file_sha256, posting_id,
            original_json=payload or None, confirmation=(original_file_sha256, card_key),
        )

    router.include_router(relinks)

    async def save_observation(
        request: Request, *, workspace: ProfileWorkspaceFile | None = None,
        expected_file_sha256: str | None = None,
    ) -> ImportedMarketObservation:
        payload = await _json_body(request)
        try:
            return await run_in_threadpool(
                service.import_json, payload, workspace_file=workspace, expected_file_sha256=expected_file_sha256,
            )
        except ValidationError as error:
            raise _invalid_observation(_validation_issues(error)) from None
        except FutureMarketObservation:
            raise _invalid_observation(
                [{"path": ["observed_on"], "code": "market.future_observation"}]
            ) from None
        except UserSettingsWorkspaceChanged:
            raise _observation_workspace_changed() from None
        except MarketObservationChanged:
            raise HTTPException(409, detail={"code": "market.observation_changed"}) from None
        except sqlite3.Error:
            raise _storage_unavailable() from None

    @router.put("/observation")
    async def import_market_observation(
        request: Request,
        expected_workspace_file: Annotated[str | None, Header(alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER)] = None,
    ) -> ImportedMarketObservation:
        if expected_workspace_file is not None:
            raise _observation_workspace_changed()
        return await save_observation(request)

    async def import_market_observation_in_workspace(
        request: Request, response: Response, expected_workspace_file: _RequiredWorkspaceFile,
        expected_file_sha256: _ExpectedObservationDigest,
    ) -> ImportedMarketObservation:
        try:
            workspace = expected_workspace(expected_workspace_file)
            await run_in_threadpool(workspace_file.check_identity)
        except UserSettingsWorkspaceChanged:
            raise _observation_workspace_changed() from None
        observation = await save_observation(
            request, workspace=workspace,
            expected_file_sha256=None if expected_file_sha256 == "empty" else expected_file_sha256,
        )
        response.headers[CARD_EDIT_WORKSPACE_FILE_HEADER] = workspace_file.scope
        return observation

    router.add_api_route(
        "/observation/workspace-import", import_market_observation_in_workspace, methods=["PUT"],
        route_class_override=_ObservationRoute,
    )

    def read_market_tracking(
        response: Response, expected_workspace_file: _ExpectedWorkspaceFile = None,
    ) -> MarketTracking:
        try:
            workspace = expected_workspace(expected_workspace_file)
            tracking = service.read_tracking(workspace_file=workspace)
        except UserSettingsWorkspaceChanged:
            raise _tracking_workspace_changed() from None
        except sqlite3.Error:
            raise _storage_unavailable() from None
        if workspace is not None:
            response.headers[CARD_EDIT_WORKSPACE_FILE_HEADER] = workspace.scope
        return tracking

    router.add_api_route("/observation/tracking", read_market_tracking, methods=["GET"],
                         route_class_override=_TrackingRoute)

    async def save_tracking(
        request: Request, *, workspace: ProfileWorkspaceFile | None = None,
    ) -> MarketTracking:
        payload = await _json_body(request)
        try:
            settings = SaveMarketTracking.model_validate_json(payload)
        except ValidationError:
            raise HTTPException(
                422, detail={"code": "market.invalid_tracking"}
            ) from None
        try:
            return await run_in_threadpool(service.save_tracking, settings, workspace_file=workspace)
        except UserSettingsWorkspaceChanged:
            raise _tracking_workspace_changed() from None
        except MarketTrackingError as error:
            code = str(error)
            status = 422 if code == "market.invalid_tracking" else 409
            raise HTTPException(status, detail={"code": code}) from None
        except sqlite3.Error:
            raise _storage_unavailable() from None

    @router.put("/observation/tracking")
    async def save_market_tracking(
        request: Request,
        expected_workspace_file: Annotated[str | None, Header(alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER)] = None,
    ) -> MarketTracking:
        if expected_workspace_file is not None:
            raise _tracking_workspace_changed()
        return await save_tracking(request)

    async def save_market_tracking_in_workspace(
        request: Request, response: Response, expected_workspace_file: _RequiredWorkspaceFile,
    ) -> MarketTracking:
        try:
            workspace = expected_workspace(expected_workspace_file)
            await run_in_threadpool(workspace_file.check_identity)
        except UserSettingsWorkspaceChanged:
            raise _tracking_workspace_changed() from None
        tracking = await save_tracking(request, workspace=workspace)
        response.headers[CARD_EDIT_WORKSPACE_FILE_HEADER] = workspace_file.scope
        return tracking

    router.add_api_route(
        "/observation/tracking/workspace-save", save_market_tracking_in_workspace, methods=["PUT"],
        route_class_override=_TrackingRoute,
    )

    def read_market_tracking_review(
        response: Response, expected_workspace_file: _RequiredWorkspaceFile,
    ) -> MarketTrackingReview:
        if expected_workspace_file != workspace_file.scope:
            raise _tracking_workspace_changed()
        try:
            review = service.read_tracking_review(workspace_file=workspace_file)
        except UserSettingsWorkspaceChanged:
            raise _tracking_workspace_changed() from None
        except sqlite3.Error:
            raise _storage_unavailable() from None
        response.headers[CARD_EDIT_WORKSPACE_FILE_HEADER] = workspace_file.scope
        return review

    async def save_market_tracking_review(
        request: Request, response: Response, expected_workspace_file: _RequiredWorkspaceFile,
    ) -> MarketTrackingReviewItem:
        if expected_workspace_file != workspace_file.scope:
            raise _tracking_workspace_changed()
        try:
            await run_in_threadpool(workspace_file.check_identity)
            review = SaveMarketTrackingReview.model_validate_json(await _json_body(request))
            item = await run_in_threadpool(service.save_tracking_review, review, workspace_file=workspace_file)
        except UserSettingsWorkspaceChanged:
            raise _tracking_workspace_changed() from None
        except ValidationError:
            raise HTTPException(422, detail={"code": "market.invalid_tracking_review"}) from None
        except MarketTrackingError as error:
            code = str(error)
            status = 404 if code == "market.tracking_review_item_missing" else 409
            raise HTTPException(status, detail={"code": code}) from None
        except sqlite3.Error:
            raise _storage_unavailable() from None
        response.headers[CARD_EDIT_WORKSPACE_FILE_HEADER] = workspace_file.scope
        return item

    router.add_api_route(
        "/observation/tracking/review", read_market_tracking_review, methods=["GET"],
        route_class_override=_TrackingReviewRoute,
    )
    router.add_api_route(
        "/observation/tracking/review", save_market_tracking_review, methods=["PUT"],
        route_class_override=_TrackingReviewRoute,
    )

    return router
