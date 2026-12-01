import sqlite3
from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import ValidationError

from tracer.errors.settings_errors import UserSettingsWorkspaceChanged
from tracer.search.service import HomeType, SearchRecord, SearchResults, SearchService
from tracer.settings.workspace_file import ProfileWorkspaceFile

from .postings import (
    CARD_EDIT_WORKSPACE_FILE_HEADER,
    ExpectedCardEditWorkspaceFile,
    card_edit_workspace_changed,
)


def create_search_router(*, database_path: Path) -> APIRouter:
    service = SearchService(database_path)
    workspace_file = ProfileWorkspaceFile(database_path)
    router = APIRouter(prefix="/search", tags=["search"])

    def perform(operation, expected_workspace_file: str | None):
        if expected_workspace_file is not None and expected_workspace_file != workspace_file.scope:
            raise card_edit_workspace_changed()
        try:
            return operation()
        except UserSettingsWorkspaceChanged:
            raise card_edit_workspace_changed() from None
        except (sqlite3.Error, ValidationError):
            # Never echo query text, payloads, SQL, database paths or raw errors.
            raise HTTPException(503, detail="search.storage_unavailable", headers={"Cache-Control": "no-store"}) from None

    receipt = {"Cache-Control": "no-store", CARD_EDIT_WORKSPACE_FILE_HEADER: workspace_file.scope}

    @router.get("", response_model=SearchResults)
    def search_local(
        response: Response,
        q: str = Query(min_length=1, max_length=200),
        limit: int = Query(default=20, ge=1, le=50),
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> SearchResults:
        if not q.strip():
            raise HTTPException(422, detail="search.invalid_request")
        results = perform(lambda: service.search(q, limit, workspace_file=workspace_file), expected_workspace_file)
        response.headers.update(receipt)
        return results

    @router.get("/records/{kind}/{identity}", response_model=SearchRecord)
    def read_search_record(
        kind: HomeType,
        identity: UUID,
        response: Response,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> SearchRecord:
        record = perform(lambda: service.get_record(kind, identity, workspace_file=workspace_file), expected_workspace_file)
        if record is None:
            raise HTTPException(404, detail="search.not_found", headers=receipt)
        response.headers.update(receipt)
        return record

    return router
