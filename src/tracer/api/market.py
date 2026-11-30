import sqlite3
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

from tracer.market.models import (
    ImportedMarketObservation,
    MarketCardDraft,
    MarketTracking,
    SaveMarketTracking,
    SnapshotDigest,
)
from tracer.market.service import (
    FutureMarketObservation,
    MarketCardDraftPostingMissing,
    MarketCardDraftStale,
    MarketObservationService,
    MarketTrackingError,
)
from tracer.market.store import MarketObservationStore


_MAX_BODY_BYTES = 1024 * 1024
_NO_STORE = {"Cache-Control": "no-store"}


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


async def _json_body(request: Request) -> bytes:
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip()
    if content_type.lower() != "application/json":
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
    return bytes(payload)


def _storage_unavailable(*, headers: dict[str, str] | None = None) -> HTTPException:
    return HTTPException(503, detail={"code": "market.storage_unavailable"}, headers=headers)


def create_market_router(*, database_path: Path) -> APIRouter:
    router = APIRouter(prefix="/market", tags=["market"])
    service = MarketObservationService(MarketObservationStore(database_path))

    @router.get("/observation")
    def read_market_observation() -> ImportedMarketObservation | None:
        try:
            return service.read()
        except sqlite3.Error:
            raise _storage_unavailable() from None

    @router.get("/observation/card-draft")
    def read_market_card_draft(
        file_sha256: Annotated[SnapshotDigest, Query(min_length=64, max_length=64)],
        posting_id: Annotated[str, Query(min_length=1, max_length=_MAX_BODY_BYTES)],
        response: Response,
    ) -> MarketCardDraft:
        try:
            draft = service.read_card_draft(file_sha256, posting_id)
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
        return draft

    @router.put("/observation")
    async def import_market_observation(request: Request) -> ImportedMarketObservation:
        payload = await _json_body(request)
        try:
            return await run_in_threadpool(service.import_json, payload)
        except ValidationError as error:
            raise _invalid_observation(_validation_issues(error)) from None
        except FutureMarketObservation:
            raise _invalid_observation(
                [{"path": ["observed_on"], "code": "market.future_observation"}]
            ) from None
        except sqlite3.Error:
            raise _storage_unavailable() from None

    @router.get("/observation/tracking")
    def read_market_tracking() -> MarketTracking:
        try:
            return service.read_tracking()
        except sqlite3.Error:
            raise _storage_unavailable() from None

    @router.put("/observation/tracking")
    async def save_market_tracking(request: Request) -> MarketTracking:
        payload = await _json_body(request)
        try:
            settings = SaveMarketTracking.model_validate_json(payload)
        except ValidationError:
            raise HTTPException(
                422, detail={"code": "market.invalid_tracking"}
            ) from None
        try:
            return await run_in_threadpool(service.save_tracking, settings)
        except MarketTrackingError as error:
            code = str(error)
            status = 422 if code == "market.invalid_tracking" else 409
            raise HTTPException(status, detail={"code": code}) from None
        except sqlite3.Error:
            raise _storage_unavailable() from None

    return router
