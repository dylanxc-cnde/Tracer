import argparse
import json
import sqlite3
import sys
from pathlib import Path
from uuid import UUID
from zipfile import BadZipFile

from tracer.workspace_archive import (
    DATABASE_FILENAME,
    WorkspaceArchiveError,
    export_workspace,
    restore_workspace,
    verify_workspace_archive,
)


def serve_workspace(workspace: Path, port: int) -> None:
    import uvicorn

    from tracer.api.app import create_app
    from tracer.errors.settings_errors import (
        ApiKeyStoreError,
        PostingParserConfigurationError,
    )
    from tracer.postings.models.posting_import import PostingImportRequest
    from tracer.postings.models.posting_parse import PostingParseResult
    from tracer.postings.parsers.openai_posting_parser import OpenAIPostingParser
    from tracer.settings.api_key_store import ApiKeyStore
    from tracer.workspace_archive import verify_workspace

    class IsolatedKeys(ApiKeyStore):
        def get(self, provider_key: UUID) -> None:
            return None

        def save(self, provider_key: UUID, api_key: str) -> None:
            raise ApiKeyStoreError(
                "Credential storage is unavailable in an isolated workspace."
            )

        def delete(self, provider_key: UUID) -> bool:
            raise ApiKeyStoreError(
                "Credential storage is unavailable in an isolated workspace."
            )

    class IsolatedParser(OpenAIPostingParser):
        def __init__(self) -> None:
            pass

        def parse(self, request: PostingImportRequest) -> PostingParseResult:
            raise PostingParserConfigurationError(
                "Parsing is unavailable in an isolated workspace."
            )

    database = workspace / DATABASE_FILENAME
    verify_workspace(database)
    app = create_app(
        database_path=database,
        api_key_store=IsolatedKeys(),
        posting_parser=IsolatedParser(),
    )
    uvicorn.run(app, host="127.0.0.1", port=port)


def check_commute(
    config: Path, origin: str, latitude: float, longitude: float, departure_local: str
) -> int:
    from tracer.market.commute import CommuteEstimateError, parse_berlin_departure
    from tracer.market.commute_models import CommutePlanned, CommuteProviderUnavailable
    from tracer.market.commute_otp import load_otp_commute_provider

    if not -90 <= latitude <= 90:
        raise ValueError("Latitude must be between -90 and 90.")
    if not -180 <= longitude <= 180:
        raise ValueError("Longitude must be between -180 and 180.")
    try:
        departure = parse_berlin_departure(departure_local)
    except CommuteEstimateError:
        raise ValueError(
            "Use an unambiguous Berlin departure in YYYY-MM-DDTHH:MM form."
        ) from None

    provider = load_otp_commute_provider(config)
    station = next(
        (stop for stop in provider.source.stations if stop.id == origin), None
    )
    if station is None:
        raise ValueError(
            "Choose a feed-qualified starting station ID from the manifest."
        )
    output = {
        "source": provider.source.model_dump(mode="json", exclude={"stations"}),
        "origin": station.model_dump(mode="json"),
        "destination": {"latitude": latitude, "longitude": longitude},
        "requested_at": departure.isoformat(),
    }
    try:
        result = provider.plan(
            origin_stop_id=origin,
            latitude=latitude,
            longitude=longitude,
            departure=departure,
        )
    except CommuteProviderUnavailable:
        print(json.dumps({**output, "result": {"status": "unavailable"}}, indent=2))
        print(
            "Check that the configured local OTP graph is running and retry.",
            file=sys.stderr,
        )
        return 3

    print(json.dumps({**output, "result": result.model_dump(mode="json")}, indent=2))
    return 0 if isinstance(result, CommutePlanned) else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Move a Tracer workspace or check a local commute source."
    )
    commands = parser.add_subparsers(dest="command", required=True)
    export = commands.add_parser(
        "export", help="Make a new portable archive from a saved workspace."
    )
    export.add_argument(
        "--database", type=Path, required=True, help="Existing Tracer SQLite database."
    )
    export.add_argument("--output", type=Path, required=True, help="New archive path.")
    verify = commands.add_parser(
        "verify", help="Check an archive without restoring it."
    )
    verify.add_argument(
        "--archive", type=Path, required=True, help="Workspace archive to verify."
    )
    restore = commands.add_parser(
        "restore", help="Verify an archive and restore it into a new directory."
    )
    restore.add_argument(
        "--archive", type=Path, required=True, help="Workspace archive."
    )
    restore.add_argument(
        "--destination", type=Path, required=True, help="New workspace directory."
    )
    serve = commands.add_parser(
        "serve", help="Open a separate workspace without provider credentials."
    )
    serve.add_argument(
        "--workspace", type=Path, required=True, help="Workspace directory to open."
    )
    serve.add_argument(
        "--port", default=8000, type=int, help="Loopback HTTP port, default 8000."
    )
    commute = commands.add_parser("check-commute", help="Check one route on local OTP.")
    commute.add_argument(
        "--config", type=Path, required=True, help="Local commute manifest."
    )
    commute.add_argument(
        "--origin", required=True, help="Feed-qualified public stop ID."
    )
    commute.add_argument(
        "--latitude", type=float, required=True, help="Destination latitude."
    )
    commute.add_argument(
        "--longitude", type=float, required=True, help="Destination longitude."
    )
    commute.add_argument(
        "--departure", required=True, help="Berlin date and time, YYYY-MM-DDTHH:MM."
    )
    args = parser.parse_args(argv)

    if args.command == "check-commute":
        try:
            return check_commute(
                args.config, args.origin, args.latitude, args.longitude, args.departure
            )
        except ValueError as error:
            commute.error(str(error))

    try:
        if args.command == "export":
            export_workspace(args.database, args.output)
            print(f"Workspace archive written to {args.output}")
        elif args.command == "verify":
            verify_workspace_archive(args.archive)
            print(f"Verified workspace archive: {args.archive}")
        elif args.command == "restore":
            restore_workspace(args.archive, args.destination)
            print(f"Verified workspace restored to {args.destination}")
        else:
            if not 1 <= args.port <= 65535:
                parser.error("The port must be from 1 to 65535.")
            serve_workspace(args.workspace, args.port)
    except KeyboardInterrupt:
        if args.command != "export":
            raise
        print("Workspace export cancelled.", file=sys.stderr)
        return 130
    except FileExistsError:
        parser.error("The output already exists. Choose a new path.")
    except FileNotFoundError:
        parser.error("A source or parent directory does not exist.")
    except WorkspaceArchiveError as error:
        parser.error(str(error))
    except (OSError, sqlite3.Error, BadZipFile, ValueError, RuntimeError):
        parser.error(
            "Could not verify or access the workspace. Check the inputs and permissions."
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
