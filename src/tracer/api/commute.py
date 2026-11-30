import sqlite3
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

from tracer.market.commute import (
    CommuteEstimateError,
    CommuteEstimateRequest,
    MarketCommuteService,
)
from tracer.market.commute_models import (
    CommuteProvider,
    CommuteProviderUnavailable,
    CommuteResult,
    CommuteSource,
)
from tracer.market.service import MarketObservationService
from tracer.market.store import MarketObservationStore


_MAX_BODY_BYTES = 1024 * 1024
_NO_STORE = {"Cache-Control": "no-store"}
_ESTIMATE_ERRORS = {
    "invalid_workplace": 422,
    "invalid_departure": 422,
    "invalid_station": 422,
    "observation_changed": 409,
    "source_changed": 409,
    "not_configured": 503,
}


def _error(status_code: int, code: str) -> HTTPException:
    return HTTPException(status_code, detail={"code": code}, headers=_NO_STORE)


async def _read_estimate(request: Request) -> CommuteEstimateRequest:
    media_type = request.headers.get("content-type", "").split(";", 1)[0].strip()
    if media_type.lower() != "application/json":
        raise _error(415, "market.unsupported_media_type")
    payload = bytearray()
    try:
        async for chunk in request.stream():
            if len(payload) + len(chunk) > _MAX_BODY_BYTES:
                raise _error(413, "market.commute_request_too_large")
            payload.extend(chunk)
    except ClientDisconnect:
        raise _error(400, "market.incomplete_upload") from None
    try:
        return CommuteEstimateRequest.model_validate_json(payload)
    except ValidationError:
        raise _error(422, "market.commute_invalid_request") from None


def create_market_commute_router(
    *, database_path: Path, provider: CommuteProvider | None
) -> APIRouter:
    router = APIRouter(prefix="/market/commute", tags=["market"])
    observations = MarketObservationService(MarketObservationStore(database_path))
    service = MarketCommuteService(observations, provider)

    @router.get("/source")
    def read_commute_source(response: Response) -> CommuteSource | None:
        response.headers.update(_NO_STORE)
        return service.source()

    @router.post(
        "/estimate",
        openapi_extra={
            "requestBody": {
                "required": True,
                "content": {
                    "application/json": {
                        "schema": CommuteEstimateRequest.model_json_schema()
                    }
                },
            }
        },
    )
    async def estimate_commute(request: Request, response: Response) -> CommuteResult:
        estimate = await _read_estimate(request)
        try:
            result = await run_in_threadpool(service.estimate, estimate)
        except CommuteEstimateError as error:
            code = str(error)
            raise _error(_ESTIMATE_ERRORS[code], f"market.commute_{code}") from None
        except (CommuteProviderUnavailable, sqlite3.Error):
            raise _error(503, "market.commute_unavailable") from None
        response.headers.update(_NO_STORE)
        return result

    return router
