import sqlite3
from collections.abc import Callable
from datetime import date, datetime
from pathlib import Path
from typing import Annotated
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import ValidationError

from tracer.errors.settings_errors import UserSettingsWorkspaceChanged
from tracer.home.weekly_review import (
    SaveWeeklyReview, WeeklyReview, WeeklyReviewError, WeeklyReviewStore, WeeklyReviewWeek, accepts_week,
)
from tracer.settings.workspace_file import ProfileWorkspaceFile

from .home import RequiredWorkspaceFile
from .postings import CARD_EDIT_WORKSPACE_FILE_HEADER, card_edit_workspace_changed


_NoStore = {"Cache-Control": "no-store"}
_WeekStart = Annotated[str, Query(pattern=r"^\d{4}-\d{2}-\d{2}$")]
_BERLIN = ZoneInfo("Europe/Berlin")


class _WeeklyReviewRoute(APIRoute):
    def get_route_handler(self):
        handle = super().get_route_handler()

        async def handle_uncached(request: Request) -> Response:
            try:
                response = await handle(request)
            except RequestValidationError:
                raise HTTPException(422, detail="home.invalid_request", headers=_NoStore) from None
            except HTTPException as error:
                error.headers = {**(error.headers or {}), **_NoStore}
                raise
            response.headers.update(_NoStore)
            return response

        return handle_uncached


def create_home_weekly_review_router(*, database_path: Path) -> APIRouter:
    router = APIRouter(prefix="/home/weekly-review", tags=["home"], route_class=_WeeklyReviewRoute)
    workspace = ProfileWorkspaceFile(database_path)
    store = WeeklyReviewStore(database_path, workspace)

    def handle[T](operation: Callable[[date], T], week: str, expected_file: str, response: Response) -> T:
        if expected_file != workspace.scope:
            raise card_edit_workspace_changed()
        try:
            week_start = date.fromisoformat(week)
        except ValueError:
            raise HTTPException(422, detail="home.invalid_request") from None
        if not accepts_week(week_start, datetime.now(_BERLIN).date()):
            raise HTTPException(422, detail="home.invalid_request")
        try:
            result = operation(week_start)
        except UserSettingsWorkspaceChanged:
            raise card_edit_workspace_changed() from None
        except WeeklyReviewError as error:
            raise HTTPException(409, detail=str(error)) from None
        except (sqlite3.Error, ValidationError):
            raise HTTPException(503, detail="home.storage_unavailable") from None
        response.headers[CARD_EDIT_WORKSPACE_FILE_HEADER] = workspace.scope
        return result

    @router.get("")
    def read_weekly_review(
        week_start: _WeekStart, response: Response, expected_workspace_file: RequiredWorkspaceFile,
    ) -> WeeklyReviewWeek:
        return handle(store.read, week_start, expected_workspace_file, response)

    @router.post("")
    def save_weekly_review(
        week_start: _WeekStart, request: SaveWeeklyReview, response: Response, expected_workspace_file: RequiredWorkspaceFile,
    ) -> WeeklyReview:
        return handle(lambda week: store.save(week, request), week_start, expected_workspace_file, response)

    return router
