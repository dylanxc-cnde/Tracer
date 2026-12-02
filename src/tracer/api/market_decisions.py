import sqlite3
from collections.abc import Callable
from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from tracer.errors.settings_errors import UserSettingsWorkspaceChanged
from tracer.market.decisions import (
    MarketDecision, MarketDecisionError, MarketDecisions, MarketDecisionStore, SaveMarketDecision,
)
from tracer.settings.workspace_file import ProfileWorkspaceFile

from .market import _NoStoreMarketRoute, _RequiredWorkspaceFile, _json_body, _storage_unavailable
from .postings import CARD_EDIT_WORKSPACE_FILE_HEADER


class _DecisionRoute(_NoStoreMarketRoute):
    invalid_request_code = "market.invalid_decision"


def create_market_decisions_router(*, database_path: Path) -> APIRouter:
    router = APIRouter(prefix="/market/decisions", tags=["market"], route_class=_DecisionRoute)
    workspace = ProfileWorkspaceFile(database_path)
    store = MarketDecisionStore(database_path, workspace)
    receipt = {CARD_EDIT_WORKSPACE_FILE_HEADER: workspace.scope}

    def perform[T](operation: Callable[[], T], response: Response, expected_workspace_file: str) -> T:
        try:
            if expected_workspace_file != workspace.scope:
                raise UserSettingsWorkspaceChanged()
            value = operation()
        except UserSettingsWorkspaceChanged:
            raise HTTPException(409, detail={"code": "market.decision_workspace_changed"}) from None
        except MarketDecisionError as error:
            raise HTTPException(409, detail={"code": str(error)}) from None
        except (sqlite3.Error, ValidationError):
            raise _storage_unavailable() from None
        response.headers.update(receipt)
        return value

    @router.get("")
    def list_decisions(response: Response, expected_workspace_file: _RequiredWorkspaceFile) -> MarketDecisions:
        return perform(store.list, response, expected_workspace_file)

    @router.get("/{decision_id}")
    def read_decision(
        decision_id: UUID, response: Response, expected_workspace_file: _RequiredWorkspaceFile,
    ) -> MarketDecision:
        decision = perform(lambda: store.read(decision_id), response, expected_workspace_file)
        if decision is None:
            raise HTTPException(404, detail={"code": "market.decision_not_found"}, headers=receipt)
        return decision

    @router.post("", status_code=201)
    async def save_decision(
        request: Request, response: Response, expected_workspace_file: _RequiredWorkspaceFile,
    ) -> MarketDecision:
        try:
            facts = SaveMarketDecision.model_validate_json(await _json_body(request))
        except ValidationError:
            raise HTTPException(422, detail={"code": "market.invalid_decision"}) from None
        return await run_in_threadpool(perform, lambda: store.save(facts), response, expected_workspace_file)

    return router
