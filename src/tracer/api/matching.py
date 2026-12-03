import sqlite3
from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from pydantic import ValidationError

from tracer.errors.settings_errors import UserSettingsWorkspaceChanged
from tracer.matching.models import EvaluateMatchRequest, MatchView, SaveJudgmentRequest
from tracer.matching.service import CardNotFound, MatchService
from tracer.profiles.store import InvalidReference, RevisionConflict
from tracer.settings.workspace_file import ProfileWorkspaceFile

from .postings import (
    CARD_EDIT_WORKSPACE_FILE_HEADER,
    ExpectedCardEditWorkspaceFile,
    card_edit_workspace_changed,
)


def create_matching_router(*, database_path: Path) -> APIRouter:
    service = MatchService(database_path)
    workspace_file = ProfileWorkspaceFile(database_path)
    # Deliberately outside "/posting/": that namespace and its "postings" tag are
    # reserved for posting import/card routes (see tests/api/test_posting_routes.py).
    router = APIRouter(prefix="/matching/card/{card_key}", tags=["matching"])

    def perform(operation, *, receipt: dict[str, str] | None = None):
        try:
            return operation()
        except CardNotFound:
            raise HTTPException(404, detail="match.card_not_found", headers=receipt) from None
        except UserSettingsWorkspaceChanged:
            raise card_edit_workspace_changed() from None
        except RevisionConflict:
            raise HTTPException(409, detail="match.inputs_changed") from None
        except InvalidReference:
            raise HTTPException(422, detail="match.invalid_basis") from None
        except (sqlite3.Error, ValidationError):
            headers = {"Cache-Control": "no-store"} if receipt is not None else None
            raise HTTPException(503, detail="match.storage_unavailable", headers=headers) from None

    @router.get("", response_model=MatchView)
    def read_match(
        card_key: UUID,
        response: Response,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> MatchView:
        if expected_workspace_file is None:
            return perform(lambda: service.get(card_key))
        if expected_workspace_file != workspace_file.scope:
            raise card_edit_workspace_changed()
        receipt = {
            "Cache-Control": "no-store",
            CARD_EDIT_WORKSPACE_FILE_HEADER: workspace_file.scope,
        }
        view = perform(lambda: service.get(card_key, workspace_file=workspace_file), receipt=receipt)
        response.headers.update(receipt)
        return view

    @router.get("/history", response_model=tuple[MatchView, ...])
    def read_history(
        card_key: UUID,
        response: Response,
        include_revisions: bool = False,
        include_card_evidence: bool = False,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> tuple[MatchView, ...]:
        if expected_workspace_file is None:
            return perform(lambda: service.history(card_key, include_revisions=include_revisions))
        if expected_workspace_file != workspace_file.scope:
            raise card_edit_workspace_changed()
        receipt = {
            "Cache-Control": "no-store",
            CARD_EDIT_WORKSPACE_FILE_HEADER: workspace_file.scope,
        }
        history = perform(
            lambda: service.history(
                card_key, include_revisions=include_revisions, include_card_evidence=include_card_evidence,
                workspace_file=workspace_file,
            ),
            receipt=receipt,
        )
        response.headers.update(receipt)
        return history

    @router.post("/evaluate", response_model=MatchView)
    def evaluate_match(card_key: UUID, request: EvaluateMatchRequest) -> MatchView:
        return perform(lambda: service.evaluate(card_key, request))

    @router.put("/{match_id}/judgment/{target_id}", response_model=MatchView)
    def save_judgment(
        card_key: UUID, match_id: UUID, target_id: UUID, request: SaveJudgmentRequest,
    ) -> MatchView:
        return perform(lambda: service.save_judgment(card_key, match_id, target_id, request))

    def write_in_workspace(operation, response: Response, expected_workspace_file: str | None):
        if expected_workspace_file != workspace_file.scope:
            raise card_edit_workspace_changed()
        receipt = {
            "Cache-Control": "no-store",
            CARD_EDIT_WORKSPACE_FILE_HEADER: workspace_file.scope,
        }
        try:
            view = perform(operation, receipt=receipt)
        except HTTPException as error:
            error.headers = {**(error.headers or {}), "Cache-Control": "no-store"}
            raise
        response.headers.update(receipt)
        return view

    @router.post("/evaluate-in-workspace", response_model=MatchView)
    def evaluate_match_in_workspace(
        card_key: UUID, request: EvaluateMatchRequest, response: Response,
        expected_workspace_file: ExpectedCardEditWorkspaceFile,
    ) -> MatchView:
        return write_in_workspace(
            lambda: service.evaluate(card_key, request, workspace_file=workspace_file),
            response, expected_workspace_file,
        )

    @router.put("/{match_id}/judgment/{target_id}/workspace-write", response_model=MatchView)
    def save_judgment_in_workspace(
        card_key: UUID, match_id: UUID, target_id: UUID, request: SaveJudgmentRequest,
        response: Response, expected_workspace_file: ExpectedCardEditWorkspaceFile,
    ) -> MatchView:
        return write_in_workspace(
            lambda: service.save_judgment(card_key, match_id, target_id, request, workspace_file=workspace_file),
            response, expected_workspace_file,
        )

    return router
