"""Database schema (SQLAlchemy Core). Postgres + pgvector in production; SQLite for tests and the demo."""
from __future__ import annotations

import json
import secrets
from datetime import datetime, timezone

from sqlalchemy import (
    JSON, BigInteger, Boolean, Column, DateTime, ForeignKey, Index, Integer, MetaData,
    String, Table, Text, UniqueConstraint, create_engine, event, inspect, text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.engine import Engine
from sqlalchemy.pool import StaticPool
from sqlalchemy.types import TypeDecorator

EMBED_DIM = 768

try:  # pgvector is only needed on Postgres
    from pgvector.sqlalchemy import Vector as _PgVector
except ImportError:  # pragma: no cover
    _PgVector = None

metadata = MetaData()

Json = JSON().with_variant(JSONB(), "postgresql")
BigId = BigInteger().with_variant(Integer(), "sqlite")  # sqlite autoincrement needs INTEGER


class Embedding(TypeDecorator):
    """vector(768) on Postgres, JSON text on SQLite."""

    impl = Text
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if dialect.name == "postgresql":
            if _PgVector is None:
                raise RuntimeError("pgvector package is required on Postgres")
            return dialect.type_descriptor(_PgVector(EMBED_DIM))
        return dialect.type_descriptor(Text())

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if dialect.name == "postgresql":
            return [float(x) for x in value]
        return json.dumps([float(x) for x in value])

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        if dialect.name == "postgresql":
            return [float(x) for x in value]
        return json.loads(value)


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def new_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(6)}"


def _ts(name: str = "created_at", **kw):
    return Column(name, DateTime(timezone=True), nullable=False, default=utcnow, **kw)


orgs = Table(
    "orgs", metadata,
    Column("id", String(32), primary_key=True),
    Column("name", String(200), nullable=False),
    Column("plan", String(16), nullable=False, default="solo"),
    _ts(),
)

users = Table(
    "users", metadata,
    Column("id", String(32), primary_key=True),
    Column("org_id", String(32), ForeignKey("orgs.id"), nullable=False, index=True),
    Column("email", String(320), nullable=False, unique=True),
    Column("password_hash", String(300), nullable=False),
    Column("role", String(16), nullable=False, default="owner", server_default="owner"),  # owner|member
    _ts(),
)

invites = Table(
    "invites", metadata,
    Column("id", String(32), primary_key=True),
    Column("tenant_id", String(32), ForeignKey("orgs.id"), nullable=False, index=True),
    Column("email", String(320), nullable=False),            # lower-cased
    Column("code_hash", String(64), nullable=False, unique=True),  # sha256 hex of the code; code never stored
    Column("created_by", String(32), ForeignKey("users.id"), nullable=False),
    _ts(),
    Column("expires_at", DateTime(timezone=True), nullable=False),
    Column("used_at", DateTime(timezone=True), nullable=True),
    Column("used_by", String(32), nullable=True),
)

offices = Table(
    "offices", metadata,
    Column("id", String(32), primary_key=True),
    Column("tenant_id", String(32), ForeignKey("orgs.id"), nullable=False, index=True),
    Column("name", String(200), nullable=False),
    _ts(),
)

floors = Table(
    "floors", metadata,
    Column("id", String(32), primary_key=True),
    Column("tenant_id", String(32), ForeignKey("orgs.id"), nullable=False, index=True),
    Column("office_id", String(32), ForeignKey("offices.id"), nullable=False, index=True),
    Column("name", String(100), nullable=False),
    Column("desks", Integer, nullable=False),
    Column("position", Integer, nullable=False, default=0, server_default="0"),  # display/hire order
    UniqueConstraint("office_id", "name", name="uq_floor_name"),
)

agents = Table(
    "agents", metadata,
    Column("id", String(32), primary_key=True),
    Column("tenant_id", String(32), ForeignKey("orgs.id"), nullable=False, index=True),
    Column("office_id", String(32), ForeignKey("offices.id"), nullable=False),
    Column("floor_id", String(32), ForeignKey("floors.id"), nullable=False),
    Column("floor", String(100), nullable=False),
    Column("desk", Integer, nullable=True),          # NULL once fired (desk freed)
    Column("name", String(200), nullable=False),
    Column("role", String(200), nullable=False),
    Column("role_key", String(200), nullable=False, index=True),
    Column("avatar", String(100), nullable=False, default="dev-1"),
    Column("llm", Json, nullable=False),             # {provider, model, key_id?, fallback?}
    Column("skills", Json, nullable=False, default=list),
    Column("tools", Json, nullable=False, default=list),
    Column("connectors", Json, nullable=False, default=list),
    Column("limits", Json, nullable=False),          # {max_cost_usd_per_day, needs_approval_for}
    Column("remembered_approvals", Json, nullable=False, default=list),
    Column("status", String(16), nullable=False, default="idle"),
    Column("workspace", String(500), nullable=False),
    _ts(),
    Column("fired_at", DateTime(timezone=True), nullable=True),
)

tasks = Table(
    "tasks", metadata,
    Column("id", String(32), primary_key=True),
    Column("tenant_id", String(32), ForeignKey("orgs.id"), nullable=False, index=True),
    Column("office_id", String(32), nullable=True),
    Column("title", String(300), nullable=False),
    Column("description", Text, nullable=False, default=""),
    Column("assignees", Json, nullable=False),
    Column("status", String(16), nullable=False, default="queued"),  # queued|running|done|failed
    Column("mission_id", String(32), nullable=True),
    Column("result", Text, nullable=True),
    Column("error", Text, nullable=True),
    _ts(),
    Column("updated_at", DateTime(timezone=True), nullable=True),
)

missions = Table(
    "missions", metadata,
    Column("id", String(32), primary_key=True),
    Column("tenant_id", String(32), ForeignKey("orgs.id"), nullable=False, index=True),
    Column("office_id", String(32), nullable=True),
    Column("title", String(300), nullable=False),
    Column("goal", Text, nullable=False),
    Column("agent_ids", Json, nullable=False),       # first one plans
    Column("plan", Json, nullable=False),            # [{title, description, agent_id, depends_on, task_id}]
    Column("status", String(16), nullable=False, default="planning"),  # planning|running|done|failed|cancelled
    Column("summary", Text, nullable=True),
    Column("error", Text, nullable=True),
    _ts(),
    Column("updated_at", DateTime(timezone=True), nullable=True),
)

approvals = Table(
    "approvals", metadata,
    Column("id", String(32), primary_key=True),
    Column("tenant_id", String(32), ForeignKey("orgs.id"), nullable=False, index=True),
    Column("agent_id", String(32), ForeignKey("agents.id"), nullable=False),
    Column("task_id", String(32), nullable=True),
    Column("tool", String(200), nullable=False),
    Column("args", Json, nullable=False),
    Column("status", String(16), nullable=False, default="pending"),  # pending|approved|denied
    Column("remember", Boolean, nullable=False, default=False),
    Column("decided_by", String(320), nullable=True),
    _ts(),
    Column("decided_at", DateTime(timezone=True), nullable=True),
)

meetings = Table(
    "meetings", metadata,
    Column("id", String(32), primary_key=True),
    Column("tenant_id", String(32), ForeignKey("orgs.id"), nullable=False, index=True),
    Column("office_id", String(32), nullable=True),
    Column("topic", String(300), nullable=False),
    Column("attendees", Json, nullable=False),
    Column("task_id", String(32), nullable=True),
    Column("status", String(16), nullable=False, default="scheduled"),  # scheduled|running|ended
    Column("summary", Text, nullable=True),
    _ts(),
)

skills = Table(
    "skills", metadata,
    Column("id", String(32), primary_key=True),
    Column("tenant_id", String(32), ForeignKey("orgs.id"), nullable=False, index=True),
    Column("name", String(100), nullable=False),
    Column("description", Text, nullable=False, default=""),
    Column("body", Text, nullable=False, default=""),
    _ts(),
    UniqueConstraint("tenant_id", "name", name="uq_skill_name"),
)

tools_catalog = Table(
    "tools_catalog", metadata,
    Column("id", String(32), primary_key=True),
    Column("tenant_id", String(32), ForeignKey("orgs.id"), nullable=False, index=True),
    Column("name", String(100), nullable=False),
    Column("kind", String(16), nullable=False),      # mcp_stdio (built-ins live in code)
    Column("command", Json, nullable=False),
    Column("description", Text, nullable=False, default=""),
    _ts(),
    UniqueConstraint("tenant_id", "name", name="uq_tool_name"),
)

connectors = Table(
    "connectors", metadata,
    Column("id", String(32), primary_key=True),
    Column("tenant_id", String(32), ForeignKey("orgs.id"), nullable=False, index=True),
    Column("name", String(100), nullable=False),
    Column("kind", String(50), nullable=False),
    Column("token_enc", Text, nullable=False),       # Fernet ciphertext, never returned
    Column("revoked", Boolean, nullable=False, default=False),
    _ts(),
    UniqueConstraint("tenant_id", "name", name="uq_connector_name"),
)

agent_connectors = Table(
    "agent_connectors", metadata,
    Column("id", String(32), primary_key=True),
    Column("tenant_id", String(32), ForeignKey("orgs.id"), nullable=False, index=True),
    Column("agent_id", String(32), ForeignKey("agents.id"), nullable=False, index=True),
    Column("connector_id", String(32), ForeignKey("connectors.id"), nullable=False),
    Column("revoked", Boolean, nullable=False, default=False),
    _ts(),
    Column("revoked_at", DateTime(timezone=True), nullable=True),
)

api_keys = Table(
    "api_keys", metadata,
    Column("id", String(32), primary_key=True),
    Column("tenant_id", String(32), ForeignKey("orgs.id"), nullable=False, index=True),
    Column("name", String(100), nullable=False),
    Column("provider", String(32), nullable=False),
    Column("base_url", String(500), nullable=True),
    Column("key_enc", Text, nullable=False),         # Fernet ciphertext, never returned
    _ts(),
)

events = Table(
    "events", metadata,
    Column("id", BigId, primary_key=True, autoincrement=True),
    Column("tenant_id", String(32), nullable=False),
    Column("office_id", String(32), nullable=True),
    Column("agent_id", String(32), nullable=True),
    Column("ts", DateTime(timezone=True), nullable=False),
    Column("type", String(40), nullable=False),
    Column("data", Json, nullable=False),
    Index("ix_events_tenant_id_id", "tenant_id", "id"),
    Index("ix_events_tenant_type_agent", "tenant_id", "type", "agent_id"),
)

agent_memory = Table(
    "agent_memory", metadata,
    Column("id", BigId, primary_key=True, autoincrement=True),
    Column("tenant_id", String(32), nullable=False),
    Column("role_key", String(200), nullable=False),
    Column("agent_id", String(32), nullable=True),
    Column("kind", String(16), nullable=False),      # task|meeting|note
    Column("text", Text, nullable=False),
    Column("embedding", Embedding(), nullable=False),
    _ts(),
    Index("ix_agent_memory_tenant_role", "tenant_id", "role_key"),
)


def make_engine(url: str) -> Engine:
    if url.startswith("sqlite"):
        kw: dict = {"connect_args": {"check_same_thread": False}}
        if url in ("sqlite://", "sqlite:///:memory:"):
            kw["poolclass"] = StaticPool
        engine = create_engine(url, **kw)

        @event.listens_for(engine, "connect")
        def _pragmas(dbapi_conn, _):  # pragma: no cover - trivial
            cur = dbapi_conn.cursor()
            cur.execute("PRAGMA foreign_keys=ON")
            cur.execute("PRAGMA journal_mode=WAL")
            cur.close()

        return engine
    return create_engine(url, pool_pre_ping=True)


# v1.1 columns added to tables that may already exist (create_all never alters a table).
# (table, column, DDL type + default). Existing rows get the default: users -> 'owner', floors -> 0.
_ADDED_COLUMNS = (
    ("users", "role", "VARCHAR(16) NOT NULL DEFAULT 'owner'"),
    ("floors", "position", "INTEGER NOT NULL DEFAULT 0"),
    ("tasks", "mission_id", "VARCHAR(32)"),
)
_ADDED_INDEXES = (
    "CREATE INDEX IF NOT EXISTS ix_events_tenant_type_agent ON events (tenant_id, type, agent_id)",
)


def upgrade_db(engine: Engine) -> list[str]:
    """Bring a v1.0 database up to v1.1 in place. Idempotent. Returns the columns it added."""
    added = []
    insp = inspect(engine)
    with engine.begin() as conn:
        for table, col, ddl in _ADDED_COLUMNS:
            if col not in {c["name"] for c in insp.get_columns(table)}:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}"))
                added.append(f"{table}.{col}")
        for stmt in _ADDED_INDEXES:
            conn.execute(text(stmt))
    return added


def init_db(engine: Engine) -> list[str]:
    """Create tables, then upgrade older databases in place.
    On Postgres also enable pgvector and the HNSW cosine index."""
    if engine.dialect.name == "postgresql":
        with engine.begin() as conn:
            conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
        metadata.create_all(engine)
        with engine.begin() as conn:
            conn.execute(text(
                "CREATE INDEX IF NOT EXISTS ix_agent_memory_embedding_hnsw "
                "ON agent_memory USING hnsw (embedding vector_cosine_ops)"
            ))
    else:
        metadata.create_all(engine)
    return upgrade_db(engine)


def aware(dt: datetime | None) -> datetime | None:
    """SQLite hands back naive datetimes; everything we store is UTC."""
    if dt is not None and dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def row_dict(row) -> dict | None:
    return dict(row._mapping) if row is not None else None
