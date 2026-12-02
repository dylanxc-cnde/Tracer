from functools import partial
from pathlib import Path
from uuid import UUID, uuid4

from fastapi import FastAPI, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from tracer.home.store import HomeStore
from tracer.market.commute_models import CommuteProvider
from tracer.market.commute_otp import create_otp_commute_provider_from_env
from tracer.postings.parsers.openai_posting_parser import (
    OpenAIPostingParser,
)
from tracer.settings.api_key_store import ApiKeyStore
from tracer.settings.settings_store import SettingsStore

from .commute import create_market_commute_router
from .home import create_home_router
from .home_weekly_review import create_home_weekly_review_router
from .market import create_market_router
from .market_decisions import create_market_decisions_router
from .matching import create_matching_router
from .postings import (
    CARD_CREATION_ID_HEADER,
    CARD_CREATION_INVALID_DETAIL,
    CARD_CREATION_KEY_HEADER,
    CARD_CREATION_WORKSPACE_FILE_HEADER,
    CARD_CREATION_WORKSPACE_HEADER,
    CARD_EDIT_WORKSPACE_FILE_HEADER,
    EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER,
    create_postings_router,
)
from .profiles import create_profiles_router
from .search import create_search_router
from .settings import (
    PROFILE_REVISION_HEADER,
    PROFILE_WORKSPACE_FILE_HEADER,
    PROFILE_WORKSPACE_HEADER,
    create_settings_router,
)


DEFAULT_DATABASE_PATH = Path(".local/tracer.sqlite3")


def create_app(
    *,
    database_path: Path = DEFAULT_DATABASE_PATH,
    posting_parser: OpenAIPostingParser | None = None,
    api_key_store: ApiKeyStore | None = None,
    commute_provider: CommuteProvider | None = None,
) -> FastAPI:
    """Create the Tracer HTTP application.

    Args:
        database_path: The SQLite database file to use.
        posting_parser: An optional parser supplied by tests or the caller.
        api_key_store: Optional credential storage; defaults to lazy native storage.
        commute_provider: Optional route source; defaults to local configuration.

    Returns:
        The configured FastAPI application.
    """
    if commute_provider is None:
        commute_provider = create_otp_commute_provider_from_env()
    database_path = database_path.resolve()
    database_path.parent.mkdir(parents=True, exist_ok=True)

    app = FastAPI()
    # A restored database on the same local port starts a different app instance.
    workspace_id = str(uuid4())
    credentials = api_key_store if api_key_store is not None else ApiKeyStore()
    home_store = HomeStore(database_path)

    @app.exception_handler(RequestValidationError)
    async def handle_request_validation_error(
        request: Request, error: RequestValidationError
    ) -> JSONResponse:
        if request.url.path == "/search" or request.url.path.startswith("/search/"):
            return JSONResponse(status_code=422, content={"detail": "search.invalid_request"})
        if request.url.path == "/market/observation/card-draft":
            return JSONResponse(
                status_code=422,
                content={"detail": {"code": "market.card_draft_invalid_request"}},
                headers={"Cache-Control": "no-store"},
            )
        if request.url.path == "/home" or request.url.path.startswith("/home/"):
            route = request.scope.get("route")
            headers = (
                {"Cache-Control": "no-store"}
                if getattr(route, "name", None) == "read_interview_preparation"
                or EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER in request.headers
                or request.url.path.endswith("/workspace-create")
                else None
            )
            return JSONResponse(
                status_code=422,
                content={"detail": "home.invalid_request"},
                headers=headers,
            )
        if request.method == "POST" and request.url.path in {"/posting/card", "/posting/card/creation-receipt"}:
            headers: dict[str, str] = {}
            body = error.body if isinstance(error.body, dict) else {}
            creation_id = body.get("creation_id")
            if isinstance(creation_id, str):
                try:
                    headers[CARD_CREATION_ID_HEADER] = str(UUID(creation_id))
                except ValueError:
                    pass
            if (
                request.url.path == "/posting/card/creation-receipt"
                or "expected_workspace_file" in body
                or headers
            ):
                headers["Cache-Control"] = "no-store"
                return JSONResponse(
                    status_code=422,
                    content={"detail": CARD_CREATION_INVALID_DETAIL},
                    headers=headers,
                )
        route_name = getattr(request.scope.get("route"), "name", None)
        if route_name in {
            "read_posting_card", "read_posting_cards",
            "update_posting_card_in_workspace", "delete_posting_card_in_workspace",
        } or (route_name == "read_original_posting_card"
              and EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER in request.headers):
            return JSONResponse(
                status_code=422,
                content={"detail": "posting.card_edit_invalid_request"},
                headers={"Cache-Control": "no-store"},
            )
        if request.url.path in {"/profile", "/goal"} or request.url.path.startswith(
            "/matching/card/"
        ):
            # Personal request validation must not echo facts or evidence text.
            headers = (
                {"Cache-Control": "no-store"}
                if (EXPECTED_CARD_EDIT_WORKSPACE_FILE_HEADER in request.headers
                    or route_name in {"evaluate_match_in_workspace", "save_judgment_in_workspace"})
                else None
            )
            return JSONResponse(
                status_code=422, content={"detail": "personal.invalid_request"}, headers=headers,
            )
        if request.method == "POST" and request.url.path == "/settings/ai/providers":
            # Validation errors can echo the full request, including secrets.
            # Do not serialize input, field names, context, or the raw error here.
            return JSONResponse(
                status_code=422, content={"detail": "Invalid AI provider settings."}
            )
        if request.method in {"PATCH", "PUT", "DELETE"} and (
            request.url.path.startswith("/settings/ai/providers/")
            or request.url.path == "/settings/ai/tasks/posting_parse"
        ):
            # Even public-field requests may contain unexpected sensitive fields,
            # or secrets in invalid path parameters. Do not echo any validation data.
            return JSONResponse(
                status_code=422, content={"detail": "Invalid AI settings."}
            )
        return await request_validation_exception_handler(request, error)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://localhost:5173",
            "http://127.0.0.1:5173",
        ],
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=[
            PROFILE_REVISION_HEADER,
            PROFILE_WORKSPACE_HEADER,
            PROFILE_WORKSPACE_FILE_HEADER,
            CARD_CREATION_ID_HEADER,
            CARD_CREATION_KEY_HEADER,
            CARD_CREATION_WORKSPACE_HEADER,
            CARD_CREATION_WORKSPACE_FILE_HEADER,
            CARD_EDIT_WORKSPACE_FILE_HEADER,
        ],
    )

    @app.get("/health")
    def get_health() -> dict[str, str]:
        return {"status": "ok"}

    app.include_router(
        create_postings_router(
            database_path=database_path,
            workspace_id=workspace_id,
            posting_parser=posting_parser,
            api_key_store=credentials,
            scoped_activity_hook=home_store.record_card_activity,
            record_card_update=partial(home_store.record_card_activity_on, kind="card_updated"),
        )
    )
    app.include_router(
        create_settings_router(
            database_path=database_path, profile_workspace=workspace_id, api_key_store=credentials
        )
    )
    # New local entities are lazy: registration and unrelated Settings requests
    # must not create their tables or confirm empty personal facts.
    app.include_router(create_profiles_router(database_path=database_path))
    app.include_router(create_matching_router(database_path=database_path))
    app.include_router(create_search_router(database_path=database_path))
    app.include_router(create_market_router(database_path=database_path))
    app.include_router(create_market_decisions_router(database_path=database_path))
    app.include_router(
        create_market_commute_router(
            database_path=database_path, provider=commute_provider
        )
    )
    # Legacy Settings tables already initialize during app registration. Home
    # reads use only get(); the new Home tables remain lazy until an explicit write.
    app.include_router(create_home_router(
        database_path=database_path, settings_store=SettingsStore(database_path),
    ))
    app.include_router(create_home_weekly_review_router(database_path=database_path))

    return app
