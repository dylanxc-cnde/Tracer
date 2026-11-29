import sqlite3
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

from tracer.market.models import ImportedMarketObservation
from tracer.market.service import FutureMarketObservation, MarketObservationService
from tracer.market.store import MarketObservationStore


_MAX_BODY_BYTES = 1024 * 1024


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


def create_market_router(*, database_path: Path) -> APIRouter:
    router = APIRouter(prefix="/market", tags=["market"])
    service = MarketObservationService(MarketObservationStore(database_path))

    @router.get("/observation")
    def read_market_observation() -> ImportedMarketObservation | None:
        try:
            return service.read()
        except sqlite3.Error:
            raise HTTPException(
                503, detail={"code": "market.storage_unavailable"}
            ) from None

    @router.put("/observation")
    async def import_market_observation(request: Request) -> ImportedMarketObservation:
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
            raise HTTPException(
                400, detail={"code": "market.incomplete_upload"}
            ) from None

        try:
            return await run_in_threadpool(service.import_json, bytes(payload))
        except ValidationError as error:
            raise _invalid_observation(_validation_issues(error)) from None
        except FutureMarketObservation:
            raise _invalid_observation(
                [{"path": ["observed_on"], "code": "market.future_observation"}]
            ) from None
        except sqlite3.Error:
            raise HTTPException(
                503, detail={"code": "market.storage_unavailable"}
            ) from None

    return router
