import sqlite3
from collections.abc import Callable
from datetime import date
from pathlib import Path
from typing import Annotated, TypeVar
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException, Query, Response
from pydantic import AwareDatetime, ValidationError

from tracer.errors.settings_errors import UserSettingsWorkspaceChanged
from tracer.home.models import (
    AdjustEventRequest,
    ApplicationInterviewPreparation,
    ApplicationInterviewReflection,
    ApplicationInterviews,
    ApplicationMaterials,
    ApplicationRecord,
    ApplicationStatusChangeReceipt,
    ChangeApplicationRequest,
    CreateApplicationRequest,
    CreateEventRequest,
    CreateTaskRequest,
    EventCreationReceipt,
    InterviewNote,
    InterviewPreparation,
    SaveInterviewNoteRequest,
    SaveInterviewPreparationRequest,
    ScheduleEvent,
    Task,
    WorkspaceAdjustEventRequest,
    WorkspaceApplicationStatusRequest,
)
from tracer.home.store import HomeError, HomeStore
from tracer.matching.models import MatchRecord
from tracer.settings.settings_store import SettingsStore
from tracer.settings.workspace_file import ProfileWorkspaceFile

from .postings import (
    CARD_EDIT_WORKSPACE_FILE_HEADER,
    CARD_EDIT_WORKSPACE_FILE_PATTERN,
    EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER,
    ExpectedCardEditWorkspaceFile,
    card_edit_workspace_changed,
)


RequiredWorkspaceFile = Annotated[str, Header(
    alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER,
    pattern=CARD_EDIT_WORKSPACE_FILE_PATTERN,
)]
_T = TypeVar("_T")


def create_home_router(*, database_path: Path, settings_store: SettingsStore) -> APIRouter:
    store = HomeStore(database_path)
    workspace_file = ProfileWorkspaceFile(database_path)
    router = APIRouter(prefix="/home", tags=["home"])

    def perform(operation):
        try:
            return operation()
        except HomeError as error:
            status = {
                "home.invalid_request": 422,
                "home.id_conflict": 409,
                "home.not_found": 404,
                "home.card_not_found": 404,
                "home.adjustment_not_found": 404,
                "home.assessment_not_found": 404,
                "home.application_exists": 409,
                "home.application_status_change_not_found": 404,
                "home.application_status_change_id_conflict": 409,
                "home.application_status_conflict": 409,
                "home.application_status_unchanged": 409,
                "home.assessment_unavailable": 409,
                "home.assessment_after_application": 409,
                "home.event_revision_required": 409,
                "home.event_revision_conflict": 409,
                "home.preparation_conflict": 409,
                "home.reflection_conflict": 409,
            }[error.code]
            raise HTTPException(status, detail=error.code) from None
        except (sqlite3.Error, ValidationError):
            # Never expose titles, stored payloads, database paths or raw errors.
            raise HTTPException(503, detail="home.storage_unavailable") from None

    def perform_workspace(
        operation: Callable[[ProfileWorkspaceFile], _T], response: Response,
        expected_workspace_file: str | None,
    ) -> _T:
        if expected_workspace_file is not None and expected_workspace_file != workspace_file.scope:
            raise card_edit_workspace_changed()
        try:
            data = perform(lambda: operation(workspace_file))
        except UserSettingsWorkspaceChanged:
            raise card_edit_workspace_changed() from None
        except HTTPException as error:
            error.headers = {**(error.headers or {}), "Cache-Control": "no-store"}
            if error.status_code == 404:
                error.headers[CARD_EDIT_WORKSPACE_FILE_HEADER] = workspace_file.scope
            raise
        response.headers.update({
            "Cache-Control": "no-store", CARD_EDIT_WORKSPACE_FILE_HEADER: workspace_file.scope,
        })
        return data

    def perform_note_read(operation, response: Response):
        try:
            note = perform(operation)
        except HTTPException as error:
            error.headers = {**(error.headers or {}), "Cache-Control": "no-store"}
            raise
        response.headers["Cache-Control"] = "no-store"
        return note

    def read_usage(connection: sqlite3.Connection):
        settings = settings_store.read_on(connection)
        providers = settings.ai.providers if settings else ()
        return {
            "status": "not_recorded", "tokens": None, "estimated_cost_usd": None,
            "providers": tuple({
                "provider_key": provider.provider_key,
                "display_name": provider.display_name,
                "provider": provider.provider,
                "monthly_budget_usd": provider.monthly_budget_usd,
                "budget_status": "not_set" if provider.monthly_budget_usd is None else (
                    "zero" if provider.monthly_budget_usd == 0 else "set"
                ),
            } for provider in providers),
        }

    @router.get("/overview")
    def read_overview(
        response: Response,
        today: date, day_start: AwareDatetime, day_end: AwareDatetime,
        upcoming_end: AwareDatetime, interviews_end: AwareDatetime,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> dict:
        if not day_start < day_end <= upcoming_end or not day_end <= interviews_end:
            raise HTTPException(422, detail="home.invalid_request")

        def read(file: ProfileWorkspaceFile):
            return store.overview(
                today=today, day_start=day_start, day_end=day_end,
                upcoming_end=upcoming_end, interviews_end=interviews_end,
                read_usage=read_usage, workspace_file=file,
            )

        return perform_workspace(read, response, expected_workspace_file)

    @router.get("/activity")
    def read_activity(
        response: Response,
        start: AwareDatetime = Query(alias="from"),
        end: AwareDatetime = Query(alias="to"),
        include_linked_jobs: bool = False,
        include_application_statuses: bool = False,
        include_application_origins: bool = False,
        include_interview_origins: bool = False,
        application_id: UUID | None = None,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> dict:
        if start >= end:
            raise HTTPException(422, detail="home.invalid_request")
        return perform_workspace(
            lambda file: store.activity(
                start,
                end,
                include_linked_jobs=include_linked_jobs,
                include_application_statuses=include_application_statuses,
                include_application_origins=include_application_origins,
                include_interview_origins=include_interview_origins,
                application_id=application_id,
                workspace_file=file,
            ),
            response,
            expected_workspace_file,
        )

    @router.post("/tasks", status_code=201, response_model=Task)
    def create_task(request: CreateTaskRequest) -> Task:
        return perform(lambda: store.create_task(request))

    @router.post("/tasks/{task_id}/complete", response_model=Task)
    def complete_task(task_id: UUID) -> Task:
        return perform(lambda: store.set_task_completed(task_id, True))

    @router.post("/tasks/{task_id}/reopen", response_model=Task)
    def reopen_task(task_id: UUID) -> Task:
        return perform(lambda: store.set_task_completed(task_id, False))

    @router.post("/events", status_code=201, response_model=ScheduleEvent)
    def create_event(
        request: CreateEventRequest,
        expected_workspace_file: Annotated[str | None, Header(alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER)] = None,
    ) -> ScheduleEvent:
        if expected_workspace_file is not None:
            raise card_edit_workspace_changed()
        return perform(lambda: store.create_event(request))

    @router.post("/events/workspace-create", status_code=201, response_model=ScheduleEvent)
    def create_event_in_workspace(
        request: CreateEventRequest, response: Response,
        expected_workspace_file: RequiredWorkspaceFile,
    ) -> ScheduleEvent:
        return perform_workspace(
            lambda file: store.create_event(request, workspace_file=file),
            response, expected_workspace_file,
        )

    @router.get("/events/{event_id}", response_model=ScheduleEvent)
    def read_event(
        event_id: UUID, response: Response,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> ScheduleEvent:
        return perform_workspace(
            lambda file: store.read_event(event_id, workspace_file=file),
            response, expected_workspace_file,
        )

    @router.get("/events/{event_id}/creation", response_model=EventCreationReceipt)
    def read_event_creation(
        event_id: UUID, response: Response, expected_workspace_file: RequiredWorkspaceFile,
    ) -> EventCreationReceipt:
        return perform_workspace(
            lambda file: store.read_event_creation(event_id, workspace_file=file),
            response, expected_workspace_file,
        )

    @router.patch("/events/{event_id}", response_model=ScheduleEvent)
    def adjust_event(
        event_id: UUID, request: AdjustEventRequest,
        expected_workspace_file: Annotated[str | None, Header(alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER)] = None,
    ) -> ScheduleEvent:
        if expected_workspace_file is not None:
            raise card_edit_workspace_changed()
        return perform(lambda: store.adjust_event(event_id, request))

    @router.patch("/events/{event_id}/workspace-adjust", response_model=ScheduleEvent)
    def adjust_event_in_workspace(
        event_id: UUID, request: WorkspaceAdjustEventRequest, response: Response,
        expected_workspace_file: RequiredWorkspaceFile,
    ) -> ScheduleEvent:
        return perform_workspace(
            lambda file: store.adjust_event(event_id, request, workspace_file=file),
            response, expected_workspace_file,
        )

    @router.get(
        "/events/{event_id}/adjustments/{adjustment_id}", response_model=ScheduleEvent
    )
    def read_event_adjustment(
        event_id: UUID, adjustment_id: UUID, response: Response,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> ScheduleEvent:
        if expected_workspace_file is not None:
            return perform_workspace(
                lambda file: store.read_event_adjustment(event_id, adjustment_id, workspace_file=file),
                response, expected_workspace_file,
            )
        return perform(lambda: store.read_event_adjustment(event_id, adjustment_id))

    @router.post("/applications", status_code=201, response_model=ApplicationRecord)
    def create_application(
        request: CreateApplicationRequest,
        expected_workspace_file: Annotated[str | None, Header(alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER)] = None,
    ) -> ApplicationRecord:
        if expected_workspace_file is not None:
            raise card_edit_workspace_changed()
        return perform(lambda: store.create_application(request))

    @router.post("/applications/workspace-create", status_code=201, response_model=ApplicationRecord)
    def create_application_in_workspace(
        request: CreateApplicationRequest, response: Response,
        expected_workspace_file: RequiredWorkspaceFile,
    ) -> ApplicationRecord:
        return perform_workspace(
            lambda file: store.create_application(request, workspace_file=file),
            response, expected_workspace_file,
        )

    @router.get(
        "/applications/{application_id}/materials", response_model=ApplicationMaterials
    )
    def read_application_materials(
        application_id: UUID, response: Response,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> ApplicationMaterials:
        if expected_workspace_file is not None:
            return perform_workspace(
                lambda file: store.read_application_materials(application_id, workspace_file=file),
                response, expected_workspace_file,
            )
        materials = perform(lambda: store.read_application_materials(application_id))
        response.headers["Cache-Control"] = "no-store"
        return materials

    @router.get("/applications/{application_id}/assessment", response_model=MatchRecord)
    def read_application_assessment(
        application_id: UUID, response: Response,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> MatchRecord:
        if expected_workspace_file is not None:
            return perform_workspace(
                lambda file: store.read_application_assessment(application_id, workspace_file=file),
                response, expected_workspace_file,
            )
        return perform(lambda: store.read_application_assessment(application_id))

    @router.patch("/applications/{application_id}", response_model=ApplicationRecord)
    def change_application(
        application_id: UUID, request: ChangeApplicationRequest,
        expected_workspace_file: Annotated[str | None, Header(alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER)] = None,
    ) -> ApplicationRecord:
        if expected_workspace_file is not None:
            raise card_edit_workspace_changed()
        return perform(lambda: store.change_application(application_id, request))

    @router.patch("/applications/{application_id}/workspace-status", response_model=ApplicationStatusChangeReceipt)
    def change_application_in_workspace(
        application_id: UUID, request: WorkspaceApplicationStatusRequest, response: Response,
        expected_workspace_file: RequiredWorkspaceFile,
    ) -> ApplicationStatusChangeReceipt:
        return perform_workspace(
            lambda file: store.change_application_in_workspace(application_id, request, workspace_file=file),
            response, expected_workspace_file,
        )

    @router.get("/applications/{application_id}/status-changes/{change_id}", response_model=ApplicationStatusChangeReceipt)
    def read_application_status_change(
        application_id: UUID, change_id: UUID, response: Response,
        expected_workspace_file: RequiredWorkspaceFile,
    ) -> ApplicationStatusChangeReceipt:
        return perform_workspace(
            lambda file: store.read_application_status_change(application_id, change_id, workspace_file=file),
            response, expected_workspace_file,
        )

    @router.get(
        "/applications/{application_id}/interviews", response_model=ApplicationInterviews
    )
    def read_application_interviews(
        application_id: UUID, response: Response,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> ApplicationInterviews:
        if expected_workspace_file is not None:
            return perform_workspace(
                lambda file: store.application_interviews(application_id, workspace_file=file),
                response, expected_workspace_file,
            )
        return perform(lambda: store.application_interviews(application_id))

    @router.get(
        "/applications/{application_id}/interviews/{event_id}/preparation",
        response_model=ApplicationInterviewPreparation,
    )
    def read_interview_preparation(
        application_id: UUID,
        event_id: UUID,
        response: Response,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> ApplicationInterviewPreparation:
        if expected_workspace_file is not None:
            return perform_workspace(
                lambda file: store.read_interview_preparation(application_id, event_id, workspace_file=file),
                response, expected_workspace_file,
            )
        return perform_note_read(
            lambda: store.read_interview_preparation(application_id, event_id),
            response,
        )

    @router.put(
        "/applications/{application_id}/interviews/{event_id}/preparation",
        response_model=InterviewPreparation,
    )
    def save_interview_preparation(
        application_id: UUID,
        event_id: UUID,
        request: SaveInterviewPreparationRequest,
        expected_workspace_file: Annotated[str | None, Header(alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER)] = None,
    ) -> InterviewPreparation:
        if expected_workspace_file is not None:
            raise card_edit_workspace_changed()
        return perform(
            lambda: store.save_interview_preparation(application_id, event_id, request)
        )

    @router.put(
        "/applications/{application_id}/interviews/{event_id}/preparation/workspace-save",
        response_model=ApplicationInterviewPreparation,
    )
    def save_interview_preparation_in_workspace(
        application_id: UUID, event_id: UUID, request: SaveInterviewPreparationRequest, response: Response,
        expected_workspace_file: RequiredWorkspaceFile,
    ) -> ApplicationInterviewPreparation:
        note = perform_workspace(
            lambda file: store.save_interview_preparation(application_id, event_id, request, workspace_file=file),
            response, expected_workspace_file,
        )
        return ApplicationInterviewPreparation(
            application_id=application_id, event_id=event_id, text=note.text, revision=note.revision,
        )

    @router.get(
        "/applications/{application_id}/interviews/{event_id}/reflection",
        response_model=ApplicationInterviewReflection,
    )
    def read_interview_reflection(
        application_id: UUID, event_id: UUID, response: Response,
        expected_workspace_file: ExpectedCardEditWorkspaceFile = None,
    ) -> ApplicationInterviewReflection:
        if expected_workspace_file is not None:
            return perform_workspace(
                lambda file: store.read_interview_reflection(application_id, event_id, workspace_file=file),
                response, expected_workspace_file,
            )
        return perform_note_read(
            lambda: store.read_interview_reflection(application_id, event_id),
            response,
        )

    @router.put(
        "/applications/{application_id}/interviews/{event_id}/reflection",
        response_model=InterviewNote,
    )
    def save_interview_reflection(
        application_id: UUID,
        event_id: UUID,
        request: SaveInterviewNoteRequest,
        expected_workspace_file: Annotated[str | None, Header(alias=EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER)] = None,
    ) -> InterviewNote:
        if expected_workspace_file is not None:
            raise card_edit_workspace_changed()
        return perform(
            lambda: store.save_interview_reflection(application_id, event_id, request)
        )

    @router.put(
        "/applications/{application_id}/interviews/{event_id}/reflection/workspace-save",
        response_model=ApplicationInterviewReflection,
    )
    def save_interview_reflection_in_workspace(
        application_id: UUID, event_id: UUID, request: SaveInterviewNoteRequest, response: Response,
        expected_workspace_file: RequiredWorkspaceFile,
    ) -> ApplicationInterviewReflection:
        note = perform_workspace(
            lambda file: store.save_interview_reflection(application_id, event_id, request, workspace_file=file),
            response, expected_workspace_file,
        )
        return ApplicationInterviewReflection(
            application_id=application_id, event_id=event_id, text=note.text, revision=note.revision,
        )

    return router
