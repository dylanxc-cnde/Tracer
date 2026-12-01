import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path

from tracer.settings.workspace_file import ProfileWorkspaceFile


@contextmanager
def posting_transaction(
    database_path: Path,
    workspace_file: ProfileWorkspaceFile | None,
    *,
    write: bool = False,
    foreign_keys: bool = False,
) -> Iterator[sqlite3.Connection]:
    opened = (
        workspace_file.connect()
        if workspace_file is not None
        else sqlite3.connect(database_path)
    )
    with closing(opened) as connection, connection:
        if foreign_keys:
            connection.execute("PRAGMA foreign_keys = ON")
        if not write:
            connection.execute("PRAGMA query_only = ON")
        connection.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        if workspace_file is not None:
            workspace_file.check_snapshot(connection)
        try:
            yield connection
        finally:
            if workspace_file is not None:
                workspace_file.check_identity()
