"""SQLite storage. One short-lived connection per operation keeps it thread-safe."""
import json
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone

SCHEMA = """
PRAGMA journal_mode=WAL;

CREATE TABLE IF NOT EXISTS nodes (
    name TEXT PRIMARY KEY,
    hostname TEXT,
    ip TEXT,
    agent_version TEXT,
    last_seen TEXT,          -- controller time of last report (UTC)
    clock_skew_ms REAL,      -- received_at - agent sent_at
    last_report TEXT         -- full JSON of the latest report
);

CREATE TABLE IF NOT EXISTS samples (
    id INTEGER PRIMARY KEY,
    node TEXT NOT NULL,
    ts TEXT NOT NULL,
    cpu REAL, mem REAL, swap REAL, disk REAL, load1 REAL,
    net_rx INTEGER, net_tx INTEGER
);
CREATE INDEX IF NOT EXISTS samples_node_ts ON samples(node, ts);

CREATE TABLE IF NOT EXISTS incidents (
    id INTEGER PRIMARY KEY,
    node TEXT NOT NULL,
    type TEXT NOT NULL,
    target TEXT NOT NULL,
    severity TEXT,
    status TEXT NOT NULL,          -- OPEN, AWAITING_APPROVAL, RECOVERING, VERIFYING, ESCALATED, RESOLVED
    first_bad_at TEXT,             -- first observation that was unhealthy
    detected_at TEXT NOT NULL,     -- when the rule's persistence window was satisfied
    updated_at TEXT,
    action_started_at TEXT,        -- first recovery job created
    verified_at TEXT,              -- controller confirmed health after recovery
    resolved_at TEXT,
    observation TEXT,              -- what was actually observed
    diagnosis TEXT,                -- likely explanation (clearly labelled as such)
    diagnostics TEXT,              -- JSON: bounded evidence (journal lines, unit properties)
    action TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_action_at TEXT,
    verify_deadline TEXT,
    approved_by TEXT,
    note TEXT,
    resolution TEXT
);
-- At most one unresolved incident per (node, type, target): duplicates are impossible.
CREATE UNIQUE INDEX IF NOT EXISTS one_active_incident
    ON incidents(node, type, target) WHERE status != 'RESOLVED';

CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    incident_id INTEGER,
    node TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    attempt INTEGER,
    initiated_by TEXT,             -- engine or admin
    status TEXT NOT NULL,          -- PENDING, CLAIMED, SUCCEEDED, FAILED, REJECTED, EXPIRED, LOST
    timeout_s INTEGER,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    claimed_at TEXT,
    lease_until TEXT,
    started_at TEXT,
    completed_at TEXT,
    exit_code INTEGER,
    output TEXT
);
CREATE INDEX IF NOT EXISTS jobs_node_status ON jobs(node, status);

CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY,
    ts TEXT NOT NULL,
    actor TEXT NOT NULL,
    node TEXT,
    incident_id INTEGER,
    event TEXT NOT NULL,
    details TEXT
);
"""

ACTIVE_STATUSES = ("OPEN", "AWAITING_APPROVAL", "RECOVERING", "VERIFYING", "ESCALATED")


def now() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime | None = None) -> str:
    return (dt or now()).isoformat(timespec="milliseconds")


def parse(ts: str | None) -> datetime | None:
    return datetime.fromisoformat(ts) if ts else None


class Database:
    def __init__(self, path: str):
        self.path = path
        self.write_lock = threading.Lock()
        with self.conn() as c:
            c.executescript(SCHEMA)

    @contextmanager
    def conn(self):
        c = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        c.row_factory = sqlite3.Row
        try:
            yield c
        finally:
            c.close()

    def query(self, sql, args=()):
        with self.conn() as c:
            return [dict(r) for r in c.execute(sql, args).fetchall()]

    def one(self, sql, args=()):
        rows = self.query(sql, args)
        return rows[0] if rows else None

    def execute(self, sql, args=()):
        with self.write_lock, self.conn() as c:
            cur = c.execute(sql, args)
            return cur.lastrowid

    @contextmanager
    def transaction(self):
        """BEGIN IMMEDIATE takes the write lock up front, so claim-then-update is atomic."""
        with self.write_lock, self.conn() as c:
            c.execute("BEGIN IMMEDIATE")
            try:
                yield c
                c.execute("COMMIT")
            except Exception:
                c.execute("ROLLBACK")
                raise

    def audit(self, actor, event, node=None, incident_id=None, details=None):
        if details is not None and not isinstance(details, str):
            details = json.dumps(details, default=str)
        self.execute(
            "INSERT INTO audit(ts, actor, node, incident_id, event, details) VALUES (?,?,?,?,?,?)",
            (iso(), actor, node, incident_id, event, details),
        )
