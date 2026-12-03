"""SQLite store for the research hub.

One database file per data folder (`Data/research/research.db`), so hubs, resources,
extraction jobs, matrix cells and canvas layout all live in real tables that can be
queried with SQL later (see `service.run_query`).

Schema notes:
  * `cells` is one row per (job, resource, field) and carries provenance: quote, page,
    confidence and model. A human edit sets `state='human'`, which re-runs never overwrite.
  * `cache` makes a re-run free for anything unchanged: the key is a hash of the source
    text, template version, field and model.
"""
from __future__ import annotations

import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path

from storage import get_data_dir

SCHEMA = """
CREATE TABLE IF NOT EXISTS hubs (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    note        TEXT NOT NULL DEFAULT '',
    is_sample   INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS resources (
    id          TEXT PRIMARY KEY,
    hub_id      TEXT NOT NULL REFERENCES hubs(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    authors     TEXT NOT NULL DEFAULT '',
    year        INTEGER,
    venue       TEXT NOT NULL DEFAULT '',
    doc_hash    TEXT NOT NULL DEFAULT '',
    doc_path    TEXT NOT NULL DEFAULT '',
    source_text TEXT NOT NULL DEFAULT '',
    page_count  INTEGER NOT NULL DEFAULT 0,
    state       TEXT NOT NULL DEFAULT 'queued',
    error       TEXT NOT NULL DEFAULT '',
    added_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS resources_hub ON resources(hub_id);

CREATE TABLE IF NOT EXISTS templates (
    id          TEXT PRIMARY KEY,
    hub_id      TEXT NOT NULL REFERENCES hubs(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    version     INTEGER NOT NULL DEFAULT 1,
    instruction TEXT NOT NULL DEFAULT '',
    updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS templates_hub ON templates(hub_id);

CREATE TABLE IF NOT EXISTS fields (
    id          TEXT PRIMARY KEY,
    template_id TEXT NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
    key         TEXT NOT NULL,
    label       TEXT NOT NULL,
    type        TEXT NOT NULL DEFAULT 'text',
    options     TEXT NOT NULL DEFAULT '[]',
    prompt      TEXT NOT NULL DEFAULT '',
    position    INTEGER NOT NULL DEFAULT 0,
    UNIQUE(template_id, key)
);

CREATE TABLE IF NOT EXISTS jobs (
    id               TEXT PRIMARY KEY,
    hub_id           TEXT NOT NULL REFERENCES hubs(id) ON DELETE CASCADE,
    template_id      TEXT NOT NULL,
    template_version INTEGER NOT NULL,
    model            TEXT NOT NULL DEFAULT '',
    state            TEXT NOT NULL DEFAULT 'queued',
    message          TEXT NOT NULL DEFAULT '',
    total            INTEGER NOT NULL DEFAULT 0,
    finished_cells   INTEGER NOT NULL DEFAULT 0,
    failed_cells     INTEGER NOT NULL DEFAULT 0,
    created_at       TEXT NOT NULL,
    started_at       TEXT,
    finished_at      TEXT
);
CREATE INDEX IF NOT EXISTS jobs_hub ON jobs(hub_id);

CREATE TABLE IF NOT EXISTS cells (
    id          TEXT PRIMARY KEY,
    job_id      TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    resource_id TEXT NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
    field_key   TEXT NOT NULL,
    value       TEXT,
    quote       TEXT NOT NULL DEFAULT '',
    page        INTEGER,
    confidence  REAL,
    model       TEXT NOT NULL DEFAULT '',
    state       TEXT NOT NULL DEFAULT 'pending',
    error       TEXT NOT NULL DEFAULT '',
    edited_at   TEXT,
    extracted_at TEXT,
    UNIQUE(job_id, resource_id, field_key)
);
CREATE INDEX IF NOT EXISTS cells_job ON cells(job_id);

CREATE TABLE IF NOT EXISTS cache (
    key         TEXT PRIMARY KEY,
    value       TEXT,
    quote       TEXT NOT NULL DEFAULT '',
    page        INTEGER,
    confidence  REAL,
    model       TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nodes (
    id          TEXT PRIMARY KEY,
    hub_id      TEXT NOT NULL REFERENCES hubs(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL DEFAULT 'note',
    ref_kind    TEXT NOT NULL DEFAULT '',
    ref_id      TEXT NOT NULL DEFAULT '',
    ref_path    TEXT NOT NULL DEFAULT '',
    ref_page    INTEGER,
    label       TEXT NOT NULL DEFAULT '',
    detail      TEXT NOT NULL DEFAULT '',
    tone        TEXT NOT NULL DEFAULT 'slate',
    x           REAL NOT NULL DEFAULT 0,
    y           REAL NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS nodes_hub ON nodes(hub_id);

CREATE TABLE IF NOT EXISTS edges (
    id          TEXT PRIMARY KEY,
    hub_id      TEXT NOT NULL REFERENCES hubs(id) ON DELETE CASCADE,
    source      TEXT NOT NULL,
    target      TEXT NOT NULL,
    label       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS edges_hub ON edges(hub_id);

CREATE TABLE IF NOT EXISTS memos (
    id            TEXT PRIMARY KEY,
    notebook_id   TEXT NOT NULL DEFAULT '',
    notebook_name TEXT NOT NULL DEFAULT '',
    title         TEXT NOT NULL DEFAULT '',
    body          TEXT NOT NULL DEFAULT '',
    emoji         TEXT NOT NULL DEFAULT '',
    file          TEXT NOT NULL DEFAULT '',
    doc_path      TEXT NOT NULL DEFAULT '',
    page          INTEGER,
    created       REAL NOT NULL DEFAULT 0
);
"""

_init_lock = threading.Lock()
_initialized: str | None = None


def db_path() -> Path:
    return get_data_dir() / "research" / "research.db"


def _apply(conn: sqlite3.Connection) -> None:
    conn.executescript(SCHEMA)
    columns = {row[1] for row in conn.execute("PRAGMA table_info(resources)").fetchall()}
    if "doc_path" not in columns:
        conn.execute("ALTER TABLE resources ADD COLUMN doc_path TEXT NOT NULL DEFAULT ''")
    node_columns = {row[1] for row in conn.execute("PRAGMA table_info(nodes)").fetchall()}
    if "ref_path" not in node_columns:
        conn.execute("ALTER TABLE nodes ADD COLUMN ref_path TEXT NOT NULL DEFAULT ''")
    if "ref_page" not in node_columns:
        conn.execute("ALTER TABLE nodes ADD COLUMN ref_page INTEGER")


@contextmanager
def session():
    """Write connection with foreign keys on and the schema applied once per data folder."""
    global _initialized
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=20)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys = ON")
        with _init_lock:
            if _initialized != str(path):
                conn.execute("PRAGMA journal_mode = WAL")
                _apply(conn)
                conn.commit()
                _initialized = str(path)
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def read_session():
    """Read-only connection, used by the SQL console so a query can never mutate data."""
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with _init_lock:
        if _initialized != str(path):
            with session() as conn:
                _apply(conn)
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=5)
    conn.row_factory = sqlite3.Row
    return conn
