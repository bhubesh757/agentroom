import asyncio
import os
import secrets
import sys
import time
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from agentroom.api import create_app  # noqa: E402
from agentroom.config import Settings  # noqa: E402

PG_URL = os.environ.get("DATABASE_URL_TEST")
# AGENTROOM_TEST_BACKEND=postgres runs EVERY app in the suite on DATABASE_URL_TEST, each in its own
# throwaway schema (search_path=<schema>,public so the pgvector type in public resolves).
TEST_BACKEND = os.environ.get("AGENTROOM_TEST_BACKEND", "sqlite")
_PG_SCHEMAS: list[str] = []


def pg_schema_url() -> str:
    """A fresh, empty schema on DATABASE_URL_TEST (dropped at session end). The public schema must
    stay free of AgentRoom tables, or create_all would see them through search_path and reuse them."""
    from sqlalchemy import create_engine, text

    schema = "t_" + secrets.token_hex(6)
    eng = create_engine(PG_URL)
    with eng.begin() as conn:
        conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    eng.dispose()
    _PG_SCHEMAS.append(schema)
    return f"{PG_URL}{'&' if '?' in PG_URL else '?'}options=-csearch_path%3D{schema},public"


def pytest_sessionstart(session):
    if not PG_URL:
        return
    from sqlalchemy import create_engine, text

    eng = create_engine(PG_URL)
    try:
        with eng.connect() as conn:
            leftover = conn.execute(text("SELECT 1 FROM information_schema.tables "
                                         "WHERE table_schema = 'public' AND table_name = 'users'")).first()
    finally:
        eng.dispose()
    if leftover:
        raise pytest.UsageError("DATABASE_URL_TEST: public.users exists; the suite needs an empty test database "
                                "(it works in throwaway schemas that would otherwise see public's tables)")


def pytest_sessionfinish(session, exitstatus):
    if not _PG_SCHEMAS:
        return
    from sqlalchemy import create_engine, text

    eng = create_engine(PG_URL)
    for schema in _PG_SCHEMAS:  # one transaction each: a single one runs out of lock slots
        with eng.begin() as conn:
            conn.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
    eng.dispose()
FAKE_MCP = str(Path(__file__).with_name("fake_mcp_server.py"))


def make_settings(tmp_path: Path, **kw) -> Settings:
    base = dict(database_url=f"sqlite:///{tmp_path / 'test.db'}", secret_key=secrets.token_urlsafe(32),
                relay_jwt_secret="relay-test-secret-0123456789abcdef", dev=True, workspace_root=str(tmp_path / "ws"),
                break_after_idle_s=3600, break_length_s=1, approval_poll_s=0.1, web_dist=str(tmp_path / "noweb"),
                allow_mcp_stdio=True)
    if TEST_BACKEND == "postgres" and "database_url" not in kw:
        if not PG_URL:
            raise RuntimeError("AGENTROOM_TEST_BACKEND=postgres needs DATABASE_URL_TEST")
        base["database_url"] = pg_schema_url()
    base.update(kw)
    return Settings(**base)


class Api:
    """Thin helper around an in-process client: signup, auth headers, event waits."""

    def __init__(self, client: httpx.AsyncClient, app):
        self.c = client
        self.app = app

    @property
    def core(self):
        return self.app.state.core

    async def signup(self, email=None, org="Acme", password="correct-horse-1") -> dict:
        email = email or f"u{secrets.token_hex(4)}@example.com"
        r = await self.c.post("/api/auth/signup", json={"email": email, "password": password, "org_name": org})
        assert r.status_code == 200, r.text
        body = r.json()
        body["h"] = {"Authorization": f"Bearer {body['token']}"}
        return body

    async def hire(self, h, name="Priya", role="Coder", floor="Engineering", tools=None, needs=(), cap=1.0,
                   provider="mock", expect=201, **extra) -> dict:
        body = {"name": name, "role": role, "floor": floor, "llm": {"provider": provider, "model": "m"},
                "tools": tools if tools is not None else ["write_file", "read_file"],
                "limits": {"max_cost_usd_per_day": cap, "needs_approval_for": list(needs)}, **extra}
        r = await self.c.post("/api/agents", json=body, headers=h)
        assert r.status_code == expect, r.text
        return r.json()

    async def member(self, owner_h, email=None, password="member-pass-123") -> dict:
        """Invite a member into the owner's org and sign them up."""
        email = email or f"m{secrets.token_hex(4)}@example.com"
        r = await self.c.post("/api/org/invites", json={"email": email}, headers=owner_h)
        assert r.status_code == 201, r.text
        r = await self.c.post("/api/auth/signup", json={"email": email, "password": password,
                                                        "invite_code": r.json()["invite_code"]})
        assert r.status_code == 200, r.text
        body = r.json()
        body["h"] = {"Authorization": f"Bearer {body['token']}"}
        return body

    async def task(self, h, title, assignees, description="") -> dict:
        r = await self.c.post("/api/tasks", json={"title": title, "description": description,
                                                  "assignees": assignees}, headers=h)
        assert r.status_code == 201, r.text
        return r.json()

    async def events(self, h, since=0, limit=1000) -> list[dict]:
        r = await self.c.get("/api/events", params={"since": since, "limit": limit}, headers=h)
        assert r.status_code == 200, r.text
        return r.json()["events"]

    async def wait(self, h, pred, timeout=15.0) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            for e in await self.events(h):
                if pred(e):
                    return e
            await asyncio.sleep(0.05)
        raise AssertionError("timed out waiting for event")

    async def wait_task(self, h, task_id, timeout=15.0) -> dict:
        return await self.wait(h, lambda e: e["type"] in ("task.done", "task.failed")
                               and e["data"].get("task_id") == task_id, timeout)


@pytest.fixture
def settings(tmp_path):
    return make_settings(tmp_path)


@pytest.fixture
async def api(settings):
    app = create_app(settings)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://core") as c:
            yield Api(c, app)


@pytest.fixture
async def make_api(tmp_path):
    """Factory for apps with custom settings (and optional gateway/relay overrides)."""
    stack = []

    async def _make(core=None, **kw):
        s = make_settings(tmp_path / f"a{len(stack)}", **kw)
        (tmp_path / f"a{len(stack)}").mkdir(exist_ok=True)
        app = create_app(s, core=core(s) if core else None)
        cm = app.router.lifespan_context(app)
        await cm.__aenter__()
        client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://core")
        stack.append((cm, client))
        return Api(client, app)

    yield _make
    for cm, client in reversed(stack):
        await client.aclose()
        await cm.__aexit__(None, None, None)
