"""FastAPI app: every endpoint in CONTRACTS §5. All /api/* rows are tenant-scoped; a foreign id is a 404."""
from __future__ import annotations

import hashlib
import io
import json
import logging
import re
import secrets
import zipfile
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import func, insert, select, update
from sqlalchemy.exc import IntegrityError

from . import __version__, db, plans
from .config import Settings
from .core import Core
from .runtime.gateway_client import GatewayError
from .runtime.guard import DecisionError
from .runtime.memory import role_key
from .runtime.missions import MAX_ACTIVE_PER_TENANT, workspace_for
from .runtime.tools import BUILTIN_TOOLS, MAX_READ, ToolError, list_workspace, resolve_in
from .security import hash_password, verify_password

log = logging.getLogger("agentroom.api")

PROVIDERS = ("ollama", "openai", "gemini", "mock")
_DUMMY_HASH = hash_password("agentroom-dummy-password")
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
DEFAULT_FLOORS = ("AI Lab", "Engineering", "Business", "Command")  # CONTRACTS §7, in this order
DEFAULT_DESKS = 6
INVITE_TTL = timedelta(days=7)
WORKSPACE_LIST_MAX = 200
ARCHIVE_MAX = 10 * 1024 * 1024
ACTIVE_STATES = ("thinking", "acting")


# ---------------------------------------------------------------- request bodies
class SignupIn(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=8, max_length=200)
    org_name: str | None = Field(default=None, max_length=200)  # required unless invite_code is given
    invite_code: str | None = Field(default=None, max_length=200)


class InviteIn(BaseModel):
    email: str = Field(min_length=3, max_length=320)


class LoginIn(BaseModel):
    email: str
    password: str


class PlanIn(BaseModel):
    plan: Literal["solo", "pro", "team"]


class FloorIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    desks: int = Field(ge=1, le=50)


class OfficeIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    floors: list[FloorIn] = Field(min_length=1, max_length=20)


class FallbackIn(BaseModel):
    provider: str
    model: str = ""
    key_id: str | None = None


class LlmIn(BaseModel):
    provider: str
    model: str = ""
    key_id: str | None = None
    fallback: FallbackIn | None = None


class LimitsIn(BaseModel):
    max_cost_usd_per_day: float = Field(default=1.0, ge=0)
    needs_approval_for: list[str] = Field(default_factory=list)


class HireIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    role: str = Field(min_length=1, max_length=200)
    avatar: str = Field(default="dev-1", max_length=100)
    office_id: str | None = None
    floor: str | None = None
    llm: LlmIn
    skills: list[str] = Field(default_factory=list)
    tools: list[str] = Field(default_factory=list)
    connectors: list[str] = Field(default_factory=list)
    limits: LimitsIn = Field(default_factory=LimitsIn)


class PatchIn(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    avatar: str | None = None
    llm: LlmIn | None = None
    skills: list[str] | None = None
    tools: list[str] | None = None
    connectors: list[str] | None = None
    limits: LimitsIn | None = None


class FireIn(BaseModel):
    reason: str = Field(default="fired by user", max_length=300)


class SkillIn(BaseModel):
    name: str
    description: str = ""
    body: str = Field(default="", max_length=20000)


class ToolIn(BaseModel):
    name: str
    kind: Literal["mcp_stdio"]
    command: list[str] = Field(min_length=1)
    description: str = ""


class ConnectorIn(BaseModel):
    name: str
    kind: str = Field(min_length=1, max_length=50)
    token: str = Field(min_length=1, max_length=10000)


class KeyIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    provider: str
    base_url: str | None = None
    api_key: str = Field(min_length=1, max_length=2000)


class TaskIn(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    description: str = Field(default="", max_length=20000)
    assignees: list[str] = Field(min_length=1, max_length=10)


class MissionIn(BaseModel):
    goal: str = Field(min_length=10, max_length=12000)
    title: str = Field(default="", max_length=200)
    agent_ids: list[str] = Field(min_length=1, max_length=6)


class DecisionIn(BaseModel):
    decision: str


class MeetingIn(BaseModel):
    topic: str = Field(min_length=1, max_length=300)
    attendees: list[str] = Field(min_length=2, max_length=10)
    create_tasks: bool = False


# ---------------------------------------------------------------- helpers
@dataclass
class Ctx:
    user: dict
    org: dict

    @property
    def tenant(self) -> str:
        return self.org["id"]

    @property
    def plan(self) -> str:
        return self.org["plan"]

    @property
    def role(self) -> str:
        return self.user.get("role") or "owner"


def _user_out(u: dict) -> dict:
    return {"id": u["id"], "email": u["email"], "org_id": u["org_id"], "role": u.get("role") or "owner",
            "created_at": db.iso(u["created_at"])}


def _require_owner(ctx: "Ctx", what: str) -> None:
    if ctx.role != "owner":
        raise HTTPException(403, f"only an org owner can {what}")


def _invite_hash(code: str) -> str:
    # codes are 192-bit random tokens, so a plain SHA-256 is enough (no password stretching needed)
    return hashlib.sha256(code.strip().encode("utf-8")).hexdigest()


def _today_start() -> datetime:
    now = datetime.now(timezone.utc)
    return now.replace(hour=0, minute=0, second=0, microsecond=0)


def _org_out(o: dict) -> dict:
    return {"id": o["id"], "name": o["name"], "plan": o["plan"]}


def _check_name(name: str, what: str) -> None:
    if not NAME_RE.match(name):
        raise HTTPException(400, f"{what} name must match [a-z0-9][a-z0-9_-]* (max 64 chars)")


def _rows(core: Core, q) -> list[dict]:
    with core.engine.connect() as conn:
        return [dict(r._mapping) for r in conn.execute(q)]


def create_app(settings: Settings | None = None, core: Core | None = None) -> FastAPI:
    settings = settings or (core.settings if core else Settings.from_env())

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        c = app.state.core = core or Core(settings)
        await c.start()
        try:
            yield
        finally:
            await c.stop()

    app = FastAPI(title="AgentRoom core", version=__version__, lifespan=lifespan)
    app.add_middleware(CORSMiddleware, allow_origins=list(settings.cors_origins), allow_credentials=False,
                       allow_methods=["*"], allow_headers=["Authorization", "Content-Type"])

    def get_core(request: Request) -> Core:
        return request.app.state.core

    def auth(request: Request) -> Ctx:
        c = get_core(request)
        header = request.headers.get("authorization", "")
        token = header[7:] if header.lower().startswith("bearer ") else ""
        claims = c.crypto.read_session(token) if token else None
        if not claims:
            raise HTTPException(401, "not signed in", headers={"WWW-Authenticate": "Bearer"})
        user = c.one(db.users, id=claims["sub"])
        if not user or user["org_id"] != claims.get("tenant_id"):
            raise HTTPException(401, "not signed in", headers={"WWW-Authenticate": "Bearer"})
        return Ctx(user=user, org=c.one(db.orgs, id=user["org_id"]))

    # ---------------------------------------------------------- tenant-scoped lookups
    def own(c: Core, table, ctx: Ctx, row_id: str, what: str) -> dict:
        row = c.one(table, id=row_id, tenant_id=ctx.tenant)
        if not row:
            raise HTTPException(404, f"{what} not found")
        return row

    def agent_out(c: Core, a: dict, stats: dict | None = None) -> dict:
        out = {"id": a["id"], "name": a["name"], "role": a["role"], "role_key": a["role_key"],
               "avatar": a["avatar"], "office_id": a["office_id"], "floor": a["floor"], "desk": a["desk"],
               "llm": a["llm"], "skills": a["skills"], "tools": a["tools"], "connectors": a["connectors"],
               "limits": a["limits"], "remembered_approvals": a["remembered_approvals"], "status": a["status"],
               "running": c.runtime.is_running(a["id"]), "created_at": db.iso(a["created_at"]),
               "fired_at": db.iso(a["fired_at"])}
        if stats is not None:
            out.update(stats.get(a["id"]) or _empty_stats())
        return out

    def _empty_stats() -> dict:
        return {"current_task": None, "spent_today_usd": 0.0, "calls_today": 0, "tokens_today": 0,
                "pending_approval_id": None, "tasks_done": 0, "tasks_failed": 0}

    async def agent_stats(c: Core, tenant: str, agent_ids: list[str] | None = None) -> dict[str, dict]:
        """Live stats for a tenant's agents: 1 usage lookup + 3 grouped/filtered queries, whatever the
        number of agents (no per-agent queries). agent_ids narrows the SQL to those agents."""
        stats: dict[str, dict] = {}

        def st(aid: str) -> dict:
            return stats.setdefault(aid, _empty_stats())

        u = await usage_today(c, tenant)
        for row in u["agents"]:
            if not row.get("agent_id") or (agent_ids is not None and row["agent_id"] not in agent_ids):
                continue
            s_ = st(row["agent_id"])
            s_["spent_today_usd"] = round(float(row.get("spent_usd") or 0), 8)
            s_["calls_today"] = int(row.get("calls") or 0)
            s_["tokens_today"] = int(row.get("tokens_in") or 0) + int(row.get("tokens_out") or 0)
        ev = db.events.c
        tq = (select(db.tasks.c.id, db.tasks.c.title, db.tasks.c.status, db.tasks.c.assignees, db.tasks.c.updated_at)
              .where(db.tasks.c.tenant_id == tenant, db.tasks.c.status == "running"))
        aq = (select(db.approvals.c.agent_id, func.min(db.approvals.c.id).label("id"))
              .where(db.approvals.c.tenant_id == tenant, db.approvals.c.status == "pending")
              .group_by(db.approvals.c.agent_id))
        cq = (select(ev.agent_id, ev.type, func.count().label("n"))
              .where(ev.tenant_id == tenant, ev.type.in_(("task.done", "task.failed")), ev.agent_id.is_not(None))
              .group_by(ev.agent_id, ev.type))
        if agent_ids is not None:
            aq = aq.where(db.approvals.c.agent_id.in_(agent_ids))
            cq = cq.where(ev.agent_id.in_(agent_ids))
        with c.engine.connect() as conn:
            running = conn.execute(tq).all()
            pend = conn.execute(aq).all()
            counts = conn.execute(cq).all()
        for t in running:  # few rows: only tasks running right now; the lead (assignees[0]) works it
            lead = (t.assignees or [None])[0]
            if lead and (agent_ids is None or lead in agent_ids):
                st(lead)["current_task"] = {"id": t.id, "title": t.title, "status": t.status,
                                            "started_at": db.iso(t.updated_at)}
        for r in pend:
            st(r.agent_id)["pending_approval_id"] = r.id
        for r in counts:
            st(r.agent_id)["tasks_done" if r.type == "task.done" else "tasks_failed"] = int(r.n)
        return stats

    def validate_llm(c: Core, ctx: Ctx, llm: LlmIn) -> dict:
        for p, key_id in [(llm.provider, llm.key_id)] + ([(llm.fallback.provider, llm.fallback.key_id)]
                                                         if llm.fallback else []):
            if p not in PROVIDERS:
                raise HTTPException(400, f"unknown provider '{p}' (known: {', '.join(PROVIDERS)})")
            plans.enforce_provider(ctx.plan, p)
            if key_id:
                plans.enforce_byo_keys(ctx.plan)
                if not c.one(db.api_keys, id=key_id, tenant_id=ctx.tenant):
                    raise HTTPException(400, f"unknown key_id '{key_id}'")
            elif p == "openai" or (p == "gemini" and not c.settings.gemini_server_key):
                raise HTTPException(400, f"provider '{p}' needs a bring-your-own key (llm.key_id)")
        return llm.model_dump(exclude_none=True)

    def validate_catalog(c: Core, ctx: Ctx, skills: list[str], tools: list[str]) -> None:
        known_skills = {r["name"] for r in _rows(c, select(db.skills.c.name).where(db.skills.c.tenant_id == ctx.tenant))}
        missing = [s for s in skills if s not in known_skills]
        if missing:
            raise HTTPException(400, f"unknown skills: {', '.join(missing)}")
        servers = {r["name"] for r in _rows(c, select(db.tools_catalog.c.name)
                                            .where(db.tools_catalog.c.tenant_id == ctx.tenant))}
        bad = [t for t in tools if t not in BUILTIN_TOOLS and t.partition(".")[0] not in servers]
        if bad:
            raise HTTPException(400, f"unknown tools: {', '.join(bad)}")

    def resolve_connectors(c: Core, ctx: Ctx, names: list[str]) -> list[dict]:
        if not names:
            return []
        plans.enforce_connectors(ctx.plan)
        rows = _rows(c, select(db.connectors).where(db.connectors.c.tenant_id == ctx.tenant,
                                                     db.connectors.c.name.in_(names)))
        found = {r["name"]: r for r in rows}
        missing = [n for n in names if n not in found]
        if missing:
            raise HTTPException(400, f"unknown connectors: {', '.join(missing)}")
        revoked = [n for n in names if found[n]["revoked"]]
        if revoked:
            raise HTTPException(409, f"connectors revoked: {', '.join(revoked)}")
        return [found[n] for n in dict.fromkeys(names)]

    def grant(conn, ctx: Ctx, agent_id: str, connector_rows: list[dict]) -> None:
        for r in connector_rows:
            conn.execute(insert(db.agent_connectors).values(id=db.new_id("gr"), tenant_id=ctx.tenant,
                                                            agent_id=agent_id, connector_id=r["id"],
                                                            revoked=False, created_at=db.utcnow()))

    def revoke_grants(conn, agent_id: str, names: list[str] | None = None) -> list[str]:
        q = (select(db.agent_connectors.c.id, db.connectors.c.name)
             .join(db.connectors, db.connectors.c.id == db.agent_connectors.c.connector_id)
             .where(db.agent_connectors.c.agent_id == agent_id, db.agent_connectors.c.revoked.is_(False)))
        rows = [r for r in conn.execute(q).all() if names is None or r.name in names]
        if rows:
            conn.execute(update(db.agent_connectors).where(db.agent_connectors.c.id.in_([r.id for r in rows]))
                         .values(revoked=True, revoked_at=db.utcnow()))
        return sorted({r.name for r in rows})

    async def usage_today(c: Core, tenant: str) -> dict:
        try:
            u = await c.gateway.usage(tenant)
            return {"day": u.get("day"), "agents": u.get("agents", []), "source": "gateway"}
        except GatewayError:
            pass  # fall back to our own llm.call events
        day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        start = datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=timezone.utc)
        rows = _rows(c, select(db.events.c.agent_id, db.events.c.data).where(
            db.events.c.tenant_id == tenant, db.events.c.type == "llm.call", db.events.c.ts >= start))
        agg: dict[str, dict] = {}
        for r in rows:
            a = agg.setdefault(r["agent_id"], {"agent_id": r["agent_id"], "spent_usd": 0.0, "tokens_in": 0,
                                               "tokens_out": 0, "calls": 0})
            a["spent_usd"] += r["data"].get("cost_usd") or 0
            a["tokens_in"] += r["data"].get("tokens_in") or 0
            a["tokens_out"] += r["data"].get("tokens_out") or 0
            a["calls"] += 1
        return {"day": day, "agents": list(agg.values()), "source": "events"}

    async def gateway_healthy(c: Core) -> bool:
        probe = getattr(c.gateway, "healthy", None)
        if probe is None:
            return True  # custom in-process gateway objects (tests) are reachable by definition
        try:
            return bool(await probe())
        except Exception:
            return False

    # ---------------------------------------------------------- health + metrics
    @app.get("/healthz")
    async def healthz(request: Request):
        c = get_core(request)
        with c.engine.connect() as conn:
            conn.execute(select(1))
        return {"ok": True}

    @app.get("/metrics", response_class=PlainTextResponse)
    async def metrics(request: Request):
        c = get_core(request)
        with c.engine.connect() as conn:
            by_status = dict(conn.execute(select(db.agents.c.status, func.count()).group_by(db.agents.c.status)).all())
            pending = conn.execute(select(func.count()).select_from(db.approvals)
                                   .where(db.approvals.c.status == "pending")).scalar_one()
        return c.metrics.render(by_status, pending)

    # ---------------------------------------------------------- auth
    @app.post("/api/auth/signup")
    async def signup(body: SignupIn, request: Request):
        c = get_core(request)
        email = body.email.strip().lower()
        if not EMAIL_RE.match(email):
            raise HTTPException(400, "invalid email")
        if c.one(db.users, email=email):
            raise HTTPException(409, "email already registered")
        user_id, now = db.new_id("u"), db.utcnow()
        if body.invite_code:
            return await signup_with_invite(c, body, email, user_id, now)
        org_name = (body.org_name or "").strip()
        if not org_name:
            raise HTTPException(400, "org_name is required (or sign up with an invite_code)")
        org_id, office_id = db.new_id("org"), db.new_id("off")
        try:
            with c.engine.begin() as conn:
                conn.execute(insert(db.orgs).values(id=org_id, name=org_name, plan="solo", created_at=now))
                conn.execute(insert(db.users).values(id=user_id, org_id=org_id, email=email, role="owner",
                                                     password_hash=hash_password(body.password), created_at=now))
                conn.execute(insert(db.offices).values(id=office_id, tenant_id=org_id, name="HQ", created_at=now))
                for pos, fname in enumerate(DEFAULT_FLOORS):
                    conn.execute(insert(db.floors).values(id=db.new_id("fl"), tenant_id=org_id, office_id=office_id,
                                                          name=fname, desks=DEFAULT_DESKS, position=pos))
        except IntegrityError:
            raise HTTPException(409, "email already registered")
        user, org = c.one(db.users, id=user_id), c.one(db.orgs, id=org_id)
        return {"token": c.crypto.issue_session(user_id, org_id), "user": _user_out(user), "org": _org_out(org)}

    async def signup_with_invite(c: Core, body: SignupIn, email: str, user_id: str, now: datetime) -> dict:
        bad = HTTPException(400, "invite code is invalid, expired or already used")
        inv = c.one(db.invites, code_hash=_invite_hash(body.invite_code))
        if not inv or inv["used_at"] is not None or db.aware(inv["expires_at"]) <= now:
            raise bad
        if inv["email"] != email:
            raise HTTPException(403, "this invite was issued for a different email address")
        pw_hash = hash_password(body.password)
        try:
            with c.engine.begin() as conn:
                # single use, race-free: only one transaction can flip used_at from NULL
                res = conn.execute(update(db.invites).where(db.invites.c.id == inv["id"],
                                                            db.invites.c.used_at.is_(None))
                                   .values(used_at=now, used_by=user_id))
                if res.rowcount != 1:
                    raise bad
                conn.execute(insert(db.users).values(id=user_id, org_id=inv["tenant_id"], email=email, role="member",
                                                     password_hash=pw_hash, created_at=now))
        except IntegrityError:
            raise HTTPException(409, "email already registered")
        user, org = c.one(db.users, id=user_id), c.one(db.orgs, id=inv["tenant_id"])
        return {"token": c.crypto.issue_session(user_id, org["id"]), "user": _user_out(user), "org": _org_out(org)}

    @app.post("/api/auth/login")
    async def login(body: LoginIn, request: Request):
        c = get_core(request)
        user = c.one(db.users, email=body.email.strip().lower())
        # verify against a dummy hash when the user is unknown, so timing doesn't reveal which emails exist
        if not verify_password(body.password, user["password_hash"] if user else _DUMMY_HASH) or not user:
            raise HTTPException(401, "wrong email or password")
        org = c.one(db.orgs, id=user["org_id"])
        return {"token": c.crypto.issue_session(user["id"], org["id"]), "user": _user_out(user), "org": _org_out(org)}

    @app.get("/api/me")
    async def me(request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        u = await usage_today(c, ctx.tenant)
        return {"user": _user_out(ctx.user), "org": _org_out(ctx.org), "plan": ctx.plan,
                "limits": plans.limits_for(ctx.plan),
                "server_keys": ["gemini"] if c.settings.gemini_server_key else [],
                "usage_today_usd": round(sum(a.get("spent_usd", 0) for a in u["agents"]), 8)}

    @app.post("/api/auth/ws-token")
    async def ws_token(request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        if not c.crypto.relay_configured:
            raise HTTPException(503, "realtime relay is not configured; poll /api/events instead")
        return {"token": c.crypto.issue_ws_token(ctx.user["id"], ctx.tenant), "relay_url": c.settings.relay_public_url}

    # ---------------------------------------------------------- plans
    @app.get("/api/plans")
    async def list_plans():
        return {"plans": [{"name": k, **v} for k, v in plans.PLANS.items()]}

    @app.post("/api/org/plan")
    async def set_plan(body: PlanIn, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        _require_owner(ctx, "change the plan")
        if not c.settings.allow_plan_switch:
            raise HTTPException(403, "plan switching is disabled on this deployment (billing handles plans)")
        c.update(db.orgs, ctx.tenant, plan=body.plan)
        return {"org": _org_out(c.one(db.orgs, id=ctx.tenant)), "limits": plans.limits_for(body.plan)}

    # ---------------------------------------------------------- org: invites + members
    @app.post("/api/org/invites", status_code=201)
    async def create_invite(body: InviteIn, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        _require_owner(ctx, "invite members")
        email = body.email.strip().lower()
        if not EMAIL_RE.match(email):
            raise HTTPException(400, "invalid email")
        if c.one(db.users, email=email):
            raise HTTPException(409, "email already registered")
        code = "inv_" + secrets.token_urlsafe(24)  # 192 bits; shown once, only its hash is stored
        now = db.utcnow()
        expires = now + INVITE_TTL
        with c.engine.begin() as conn:
            conn.execute(insert(db.invites).values(id=db.new_id("inv"), tenant_id=ctx.tenant, email=email,
                                                   code_hash=_invite_hash(code), created_by=ctx.user["id"],
                                                   created_at=now, expires_at=expires))
        return {"invite_code": code, "email": email, "expires_at": db.iso(expires)}

    @app.get("/api/org/members")
    async def list_members(request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        rows = _rows(c, select(db.users.c.id, db.users.c.email, db.users.c.role, db.users.c.created_at)
                     .where(db.users.c.org_id == ctx.tenant).order_by(db.users.c.created_at))
        return {"members": [{"id": r["id"], "email": r["email"], "role": r["role"] or "owner",
                             "created_at": db.iso(r["created_at"])} for r in rows]}

    # ---------------------------------------------------------- overview
    @app.get("/api/overview")
    async def overview(request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        t = db.tasks.c
        start = _today_start()
        with c.engine.connect() as conn:
            live = conn.execute(select(db.agents.c.status, db.agents.c.limits).where(
                db.agents.c.tenant_id == ctx.tenant, db.agents.c.status != "fired")).all()
            by_status = dict(conn.execute(select(t.status, func.count()).where(t.tenant_id == ctx.tenant)
                                          .group_by(t.status)).all())
            ended_today = conn.execute(select(t.status, t.updated_at).where(
                t.tenant_id == ctx.tenant, t.status.in_(("done", "failed")), t.updated_at >= start)).all()
            approvals_pending = conn.execute(select(func.count()).select_from(db.approvals).where(
                db.approvals.c.tenant_id == ctx.tenant, db.approvals.c.status == "pending")).scalar_one()
        states = [r.status for r in live]
        done_by_hour = [0] * 24
        failed_today = 0
        for r in ended_today:
            if r.status == "done":
                done_by_hour[db.aware(r.updated_at).astimezone(timezone.utc).hour] += 1
            else:
                failed_today += 1
        u = await usage_today(c, ctx.tenant)
        return {
            "agents": {"total": len(states), "active": sum(s_ in ACTIVE_STATES for s_ in states),
                       "idle": states.count("idle"), "away": states.count("on_break"),
                       "blocked": states.count("blocked"), "in_meeting": states.count("in_meeting")},
            "tasks": {"queued": int(by_status.get("queued", 0)), "running": int(by_status.get("running", 0)),
                      "done_today": sum(done_by_hour), "failed_today": failed_today,
                      "total": int(sum(by_status.values()))},
            "done_by_hour": done_by_hour,
            "spend_today_usd": round(sum(float(a.get("spent_usd") or 0) for a in u["agents"]), 8),
            "daily_limit_usd": round(sum(float((r.limits or {}).get("max_cost_usd_per_day") or 0) for r in live), 8),
            "tokens_today": int(sum(int(a.get("tokens_in") or 0) + int(a.get("tokens_out") or 0)
                                    for a in u["agents"])),
            "approvals_pending": int(approvals_pending),
            "plan": ctx.plan,
            "health": {"core": True, "gateway": await gateway_healthy(c), "relay": await c.bus.relay_healthy()},
        }

    # ---------------------------------------------------------- offices
    def office_out(c: Core, o: dict) -> dict:
        fl = _rows(c, select(db.floors).where(db.floors.c.office_id == o["id"])
                   .order_by(db.floors.c.position, db.floors.c.name))
        seated = _rows(c, select(db.agents.c.id, db.agents.c.floor_id, db.agents.c.desk).where(
            db.agents.c.office_id == o["id"], db.agents.c.status != "fired"))
        floors = []
        for f in fl:
            occ = sorted(({"desk": s["desk"], "agent_id": s["id"]} for s in seated if s["floor_id"] == f["id"]),
                         key=lambda d: d["desk"])
            floors.append({"id": f["id"], "name": f["name"], "desks": f["desks"], "occupied": occ})
        return {"id": o["id"], "name": o["name"], "floors": floors, "created_at": db.iso(o["created_at"])}

    @app.get("/api/offices")
    async def list_offices(request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        rows = _rows(c, select(db.offices).where(db.offices.c.tenant_id == ctx.tenant).order_by(db.offices.c.created_at))
        return {"offices": [office_out(c, o) for o in rows]}

    @app.post("/api/offices", status_code=201)
    async def create_office(body: OfficeIn, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        with c.engine.connect() as conn:
            n = conn.execute(select(func.count()).select_from(db.offices)
                             .where(db.offices.c.tenant_id == ctx.tenant)).scalar_one()
        plans.enforce_offices(ctx.plan, n)
        names = [f.name for f in body.floors]
        if len(set(names)) != len(names):
            raise HTTPException(400, "floor names must be unique")
        oid = db.new_id("off")
        with c.engine.begin() as conn:
            conn.execute(insert(db.offices).values(id=oid, tenant_id=ctx.tenant, name=body.name, created_at=db.utcnow()))
            for pos, f in enumerate(body.floors):
                conn.execute(insert(db.floors).values(id=db.new_id("fl"), tenant_id=ctx.tenant, office_id=oid,
                                                      name=f.name, desks=f.desks, position=pos))
        return office_out(c, c.one(db.offices, id=oid))

    # ---------------------------------------------------------- agents
    @app.get("/api/agents")
    async def list_agents(request: Request, status: str | None = None, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        q = select(db.agents).where(db.agents.c.tenant_id == ctx.tenant).order_by(db.agents.c.created_at)
        if status:
            q = q.where(db.agents.c.status == status)
        rows = _rows(c, q)
        stats = await agent_stats(c, ctx.tenant)
        return {"agents": [agent_out(c, a, stats) for a in rows]}

    @app.get("/api/agents/{agent_id}")
    async def get_agent(agent_id: str, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        a = own(c, db.agents, ctx, agent_id, "agent")
        return agent_out(c, a, await agent_stats(c, ctx.tenant, [a["id"]]))

    @app.post("/api/agents", status_code=201)
    async def hire(body: HireIn, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        with c.engine.connect() as conn:
            active = conn.execute(select(func.count()).select_from(db.agents).where(
                db.agents.c.tenant_id == ctx.tenant, db.agents.c.status != "fired")).scalar_one()
        plans.enforce_agents(ctx.plan, active)
        llm = validate_llm(c, ctx, body.llm)
        validate_catalog(c, ctx, body.skills, body.tools)
        conns = resolve_connectors(c, ctx, body.connectors)
        if body.office_id:
            office = own(c, db.offices, ctx, body.office_id, "office")
        else:
            office = _rows(c, select(db.offices).where(db.offices.c.tenant_id == ctx.tenant)
                           .order_by(db.offices.c.created_at).limit(1))
            if not office:
                raise HTTPException(409, "no office to hire into")
            office = office[0]
        fq = (select(db.floors).where(db.floors.c.office_id == office["id"])
              .order_by(db.floors.c.position, db.floors.c.name))
        floors = _rows(c, fq)
        floor = next((f for f in floors if f["name"] == body.floor), None) if body.floor else (floors[0] if floors else None)
        if not floor:
            raise HTTPException(404, f"floor '{body.floor}' not found in office {office['name']}")
        aid = db.new_id("ag")
        workspace = (Path(c.settings.workspace_root) / ctx.tenant / aid).resolve()
        with c.engine.begin() as conn:
            taken = {r.desk for r in conn.execute(select(db.agents.c.desk).where(
                db.agents.c.floor_id == floor["id"], db.agents.c.status != "fired"))}
            free = [d for d in range(1, floor["desks"] + 1) if d not in taken]
            if not free:
                raise HTTPException(409, f"floor '{floor['name']}' is full ({floor['desks']} desks)")
            conn.execute(insert(db.agents).values(
                id=aid, tenant_id=ctx.tenant, office_id=office["id"], floor_id=floor["id"], floor=floor["name"],
                desk=free[0], name=body.name, role=body.role, role_key=role_key(body.role), avatar=body.avatar,
                llm=llm, skills=list(dict.fromkeys(body.skills)), tools=list(dict.fromkeys(body.tools)),
                connectors=[r["name"] for r in conns], limits=body.limits.model_dump(), remembered_approvals=[],
                status="idle", workspace=str(workspace), created_at=db.utcnow()))
            grant(conn, ctx, aid, conns)
        workspace.mkdir(parents=True, exist_ok=True)
        c.bus.append(ctx.tenant, "agent.hired", {
            "name": body.name, "role": body.role, "avatar": body.avatar, "floor": floor["name"], "desk": free[0],
            "llm": {"provider": llm["provider"], "model": llm.get("model", "")}}, aid, office["id"])
        c.runtime.start_agent(aid, ctx.tenant)
        return agent_out(c, c.agent(aid))

    @app.patch("/api/agents/{agent_id}")
    async def patch_agent(agent_id: str, body: PatchIn, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        a = own(c, db.agents, ctx, agent_id, "agent")
        if a["status"] == "fired":
            raise HTTPException(409, "agent is fired")
        values, fields = {}, []
        if body.name is not None:
            values["name"] = body.name
        if body.avatar is not None:
            values["avatar"] = body.avatar
        if body.llm is not None:
            values["llm"] = validate_llm(c, ctx, body.llm)
        validate_catalog(c, ctx, body.skills or [], body.tools or [])
        if body.skills is not None:
            values["skills"] = list(dict.fromkeys(body.skills))
        if body.tools is not None:
            values["tools"] = list(dict.fromkeys(body.tools))
        if body.limits is not None:
            values["limits"] = body.limits.model_dump()
        new_conns = None
        if body.connectors is not None:
            new_conns = resolve_connectors(c, ctx, body.connectors)
            values["connectors"] = [r["name"] for r in new_conns]
        fields = [k for k, v in values.items() if a.get(k) != v]
        with c.engine.begin() as conn:
            if values:
                conn.execute(update(db.agents).where(db.agents.c.id == agent_id).values(**values))
            if new_conns is not None:
                keep = {r["name"] for r in new_conns}
                current = set(a["connectors"] or [])
                revoke_grants(conn, agent_id, sorted(current - keep))
                grant(conn, ctx, agent_id, [r for r in new_conns if r["name"] not in current])
        if fields:
            c.bus.append(ctx.tenant, "agent.updated", {"fields": fields}, agent_id, a["office_id"])
        return agent_out(c, c.agent(agent_id))

    @app.post("/api/agents/{agent_id}/fire")
    async def fire(agent_id: str, request: Request, body: FireIn | None = None, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        a = own(c, db.agents, ctx, agent_id, "agent")
        _require_owner(ctx, "fire agents")
        if a["status"] == "fired":
            raise HTTPException(409, "agent is already fired")
        reason = body.reason if body else "fired by user"
        await c.runtime.stop_agent(agent_id, "agent fired")
        a = c.agent(agent_id)
        with c.engine.begin() as conn:
            revoked = revoke_grants(conn, agent_id)
            conn.execute(update(db.agents).where(db.agents.c.id == agent_id).values(
                status="fired", desk=None, connectors=[], fired_at=db.utcnow()))
        c.bus.append(ctx.tenant, "agent.state", {"from": a["status"], "to": "fired", "reason": reason},
                     agent_id, a["office_id"])
        c.bus.append(ctx.tenant, "agent.fired", {"reason": reason, "revoked_connectors": revoked},
                     agent_id, a["office_id"])
        return agent_out(c, c.agent(agent_id))

    # ---------------------------------------------------------- catalogs
    @app.get("/api/catalog/skills")
    async def list_skills(request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        rows = _rows(c, select(db.skills).where(db.skills.c.tenant_id == ctx.tenant).order_by(db.skills.c.name))
        return {"skills": [{"id": r["id"], "name": r["name"], "description": r["description"], "body": r["body"]}
                           for r in rows]}

    @app.post("/api/catalog/skills", status_code=201)
    async def add_skill(body: SkillIn, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        _check_name(body.name, "skill")
        sid = db.new_id("sk")
        try:
            with c.engine.begin() as conn:
                conn.execute(insert(db.skills).values(id=sid, tenant_id=ctx.tenant, name=body.name,
                                                      description=body.description, body=body.body,
                                                      created_at=db.utcnow()))
        except IntegrityError:
            raise HTTPException(409, f"skill '{body.name}' already exists")
        return {"id": sid, "name": body.name, "description": body.description, "body": body.body}

    @app.get("/api/catalog/tools")
    async def list_tools(request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        builtin = [{"name": n, "kind": "builtin", "description": d} for n, d in BUILTIN_TOOLS.items()]
        rows = _rows(c, select(db.tools_catalog).where(db.tools_catalog.c.tenant_id == ctx.tenant)
                     .order_by(db.tools_catalog.c.name))
        return {"tools": builtin + [{"id": r["id"], "name": r["name"], "kind": r["kind"], "command": r["command"],
                                     "description": r["description"]} for r in rows]}

    @app.post("/api/catalog/tools", status_code=201)
    async def add_tool(body: ToolIn, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        if not c.settings.allow_mcp_stdio:
            raise HTTPException(403, "registering mcp_stdio servers is disabled on this deployment "
                                     "(AGENTROOM_ALLOW_MCP_STDIO=1 to enable; commands run on the core host)")
        _check_name(body.name, "tool server")
        if body.name in BUILTIN_TOOLS:
            raise HTTPException(409, f"'{body.name}' is a built-in tool")
        tid = db.new_id("tl")
        try:
            with c.engine.begin() as conn:
                conn.execute(insert(db.tools_catalog).values(id=tid, tenant_id=ctx.tenant, name=body.name,
                                                             kind=body.kind, command=body.command,
                                                             description=body.description, created_at=db.utcnow()))
        except IntegrityError:
            raise HTTPException(409, f"tool '{body.name}' already exists")
        return {"id": tid, "name": body.name, "kind": body.kind, "command": body.command,
                "description": body.description}

    def connector_out(c: Core, r: dict) -> dict:
        holders = _rows(c, select(db.agent_connectors.c.agent_id).where(
            db.agent_connectors.c.connector_id == r["id"], db.agent_connectors.c.revoked.is_(False)))
        return {"id": r["id"], "name": r["name"], "kind": r["kind"], "revoked": r["revoked"],
                "agents": [h["agent_id"] for h in holders], "created_at": db.iso(r["created_at"])}

    @app.get("/api/catalog/connectors")
    async def list_connectors(request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        rows = _rows(c, select(db.connectors).where(db.connectors.c.tenant_id == ctx.tenant)
                     .order_by(db.connectors.c.name))
        return {"connectors": [connector_out(c, r) for r in rows]}

    @app.post("/api/catalog/connectors", status_code=201)
    async def add_connector(body: ConnectorIn, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        plans.enforce_connectors(ctx.plan)
        _check_name(body.name, "connector")
        cid = db.new_id("cn")
        try:
            with c.engine.begin() as conn:
                conn.execute(insert(db.connectors).values(id=cid, tenant_id=ctx.tenant, name=body.name,
                                                          kind=body.kind, token_enc=c.crypto.encrypt(body.token),
                                                          revoked=False, created_at=db.utcnow()))
        except IntegrityError:
            raise HTTPException(409, f"connector '{body.name}' already exists")
        return connector_out(c, c.one(db.connectors, id=cid))

    # ---------------------------------------------------------- BYO keys
    def key_out(r: dict) -> dict:
        return {"id": r["id"], "name": r["name"], "provider": r["provider"], "base_url": r["base_url"],
                "created_at": db.iso(r["created_at"])}

    @app.get("/api/keys")
    async def list_keys(request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        rows = _rows(c, select(db.api_keys).where(db.api_keys.c.tenant_id == ctx.tenant).order_by(db.api_keys.c.name))
        return {"keys": [key_out(r) for r in rows]}

    @app.post("/api/keys", status_code=201)
    async def add_key(body: KeyIn, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        _require_owner(ctx, "add API keys")
        plans.enforce_byo_keys(ctx.plan)
        if body.provider not in PROVIDERS:
            raise HTTPException(400, f"unknown provider '{body.provider}'")
        if body.base_url and not re.match(r"^https?://", body.base_url):
            raise HTTPException(400, "base_url must start with http:// or https://")
        kid = db.new_id("key")
        with c.engine.begin() as conn:
            conn.execute(insert(db.api_keys).values(id=kid, tenant_id=ctx.tenant, name=body.name,
                                                    provider=body.provider, base_url=body.base_url,
                                                    key_enc=c.crypto.encrypt(body.api_key), created_at=db.utcnow()))
        return key_out(c.one(db.api_keys, id=kid))

    # ---------------------------------------------------------- tasks
    def task_out(t: dict) -> dict:
        return {"id": t["id"], "title": t["title"], "description": t["description"], "assignees": t["assignees"],
                "status": t["status"], "result": t["result"], "error": t["error"],
                "created_at": db.iso(t["created_at"]), "updated_at": db.iso(t["updated_at"])}

    def live_agents(c: Core, ctx: Ctx, ids: list[str]) -> list[dict]:
        if len(set(ids)) != len(ids):
            raise HTTPException(400, "duplicate agent ids")
        out = []
        for i in ids:
            a = own(c, db.agents, ctx, i, "agent")
            if a["status"] == "fired":
                raise HTTPException(409, f"agent {i} is fired")
            out.append(a)
        return out

    @app.get("/api/tasks")
    async def list_tasks(request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        rows = _rows(c, select(db.tasks).where(db.tasks.c.tenant_id == ctx.tenant).order_by(db.tasks.c.created_at))
        return {"tasks": [task_out(t) for t in rows]}

    @app.get("/api/tasks/{task_id}")
    async def get_task(task_id: str, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        return task_out(own(c, db.tasks, ctx, task_id, "task"))

    @app.post("/api/tasks", status_code=201)
    async def create_task(body: TaskIn, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        agents_ = live_agents(c, ctx, body.assignees)
        task = c.runtime.create_task(ctx.tenant, agents_[0]["office_id"], body.title, body.description,
                                     body.assignees)
        return task_out(task)

    # ---------------------------------------------------------- missions
    def mission_out(c: Core, m: dict) -> dict:
        ids = [s["task_id"] for s in m["plan"] if s.get("task_id")]
        by_id = {t["id"]: t for t in _rows(c, select(db.tasks).where(db.tasks.c.id.in_(ids)))} if ids else {}
        steps = []
        for s in m["plan"]:
            t = by_id.get(s.get("task_id")) or {}
            steps.append({**s, "status": t.get("status") or "waiting", "result": t.get("result"),
                          "error": t.get("error")})
        return {"id": m["id"], "title": m["title"], "goal": m["goal"], "agent_ids": m["agent_ids"],
                "status": m["status"], "summary": m["summary"], "error": m["error"], "steps": steps,
                "created_at": db.iso(m["created_at"]), "updated_at": db.iso(m["updated_at"])}

    @app.get("/api/missions")
    async def list_missions(request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        rows = _rows(c, select(db.missions).where(db.missions.c.tenant_id == ctx.tenant)
                     .order_by(db.missions.c.created_at))
        return {"missions": [mission_out(c, m) for m in rows]}

    @app.get("/api/missions/{mission_id}")
    async def get_mission(mission_id: str, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        return mission_out(c, own(c, db.missions, ctx, mission_id, "mission"))

    @app.post("/api/missions", status_code=201)
    async def create_mission(body: MissionIn, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        agents_ = live_agents(c, ctx, body.agent_ids)
        if c.runtime.missions.active_count(ctx.tenant) >= MAX_ACTIVE_PER_TENANT:
            raise HTTPException(409, f"{MAX_ACTIVE_PER_TENANT} missions are already running; wait or cancel one")
        goal = body.goal.strip()
        title = body.title.strip() or goal.splitlines()[0][:80]
        row = c.runtime.missions.create(ctx.tenant, agents_[0]["office_id"], title, goal, body.agent_ids)
        return mission_out(c, row)

    @app.post("/api/missions/{mission_id}/cancel")
    async def cancel_mission(mission_id: str, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        own(c, db.missions, ctx, mission_id, "mission")
        return mission_out(c, c.runtime.missions.cancel(mission_id))

    def mission_dir(c: Core, ctx: Ctx, mission_id: str) -> Path:
        own(c, db.missions, ctx, mission_id, "mission")
        return workspace_for(c.settings, ctx.tenant, mission_id)

    @app.get("/api/missions/{mission_id}/files")
    async def mission_files(mission_id: str, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        return {"files": list_workspace(mission_dir(c, ctx, mission_id), WORKSPACE_LIST_MAX)}

    @app.get("/api/missions/{mission_id}/files/content")
    async def mission_file(mission_id: str, path: str, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        return read_text_file(mission_dir(c, ctx, mission_id), path)

    @app.get("/api/missions/{mission_id}/archive")
    async def mission_archive(mission_id: str, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        root = mission_dir(c, ctx, mission_id)
        buf, total = io.BytesIO(), 0
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for f in list_workspace(root, WORKSPACE_LIST_MAX):
                total += f["size"]
                if total > ARCHIVE_MAX:
                    raise HTTPException(413, "mission files are too large to zip")
                z.write(root / f["path"], f["path"])
        return Response(buf.getvalue(), media_type="application/zip",
                        headers={"Content-Disposition": f'attachment; filename="{mission_id}.zip"'})

    # ---------------------------------------------------------- approvals
    def approval_out(r: dict) -> dict:
        return {"id": r["id"], "agent_id": r["agent_id"], "task_id": r["task_id"], "tool": r["tool"],
                "args": r["args"], "status": r["status"], "remember": r["remember"], "decided_by": r["decided_by"],
                "created_at": db.iso(r["created_at"]), "decided_at": db.iso(r["decided_at"])}

    @app.get("/api/approvals")
    async def list_approvals(request: Request, status: str | None = None, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        q = select(db.approvals).where(db.approvals.c.tenant_id == ctx.tenant).order_by(db.approvals.c.created_at)
        if status:
            q = q.where(db.approvals.c.status == status)
        return {"approvals": [approval_out(r) for r in _rows(c, q)]}

    @app.post("/api/approvals/{approval_id}")
    async def decide(approval_id: str, body: DecisionIn, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        try:
            row = c.runtime.guard.decide(ctx.tenant, approval_id, body.decision, ctx.user["email"])
        except DecisionError as exc:
            raise HTTPException(exc.status, exc.detail)
        return approval_out(row)

    # ---------------------------------------------------------- meetings
    def meeting_out(m: dict) -> dict:
        return {"id": m["id"], "topic": m["topic"], "attendees": m["attendees"], "task_id": m["task_id"],
                "status": m["status"], "summary": m["summary"], "created_at": db.iso(m["created_at"])}

    @app.get("/api/meetings")
    async def list_meetings(request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        rows = _rows(c, select(db.meetings).where(db.meetings.c.tenant_id == ctx.tenant)
                     .order_by(db.meetings.c.created_at))
        return {"meetings": [meeting_out(m) for m in rows]}

    @app.post("/api/meetings", status_code=201)
    async def create_meeting(body: MeetingIn, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        agents_ = live_agents(c, ctx, body.attendees)
        mid = c.runtime.create_meeting(ctx.tenant, agents_[0]["office_id"], body.topic, body.attendees)
        c.runtime.start_meeting(mid, create_tasks=body.create_tasks)
        return meeting_out(c.one(db.meetings, id=mid))

    # ---------------------------------------------------------- events, usage, audit, memory
    @app.get("/api/events")
    async def list_events(request: Request, since: int = 0, limit: int = 500, agent_id: str | None = None,
                          type: str | None = None, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        limit = max(1, min(limit, 1000))
        types = [t_.strip() for t_ in type.split(",") if t_.strip()][:50] if type else None
        evs = c.bus.list(ctx.tenant, since=max(0, since), limit=limit, agent_id=agent_id or None, types=types)
        return {"events": evs, "last_id": evs[-1]["id"] if evs else since}

    @app.get("/api/usage")
    async def usage(request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        u = await usage_today(c, ctx.tenant)
        names = {r["id"]: r["name"] for r in _rows(c, select(db.agents.c.id, db.agents.c.name)
                                                   .where(db.agents.c.tenant_id == ctx.tenant))}
        agents_ = [{**a, "name": names.get(a.get("agent_id"))} for a in u["agents"] if a.get("agent_id") in names]
        return {"day": u["day"], "source": u["source"], "agents": agents_,
                "total_usd": round(sum(a.get("spent_usd", 0) for a in agents_), 8)}

    @app.get("/api/audit/export")
    async def audit_export(request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        _require_owner(ctx, "export the audit log")
        plans.enforce_audit_export(ctx.plan)

        def gen():
            since = 0
            while True:
                batch = c.bus.list(ctx.tenant, since=since, limit=1000)
                if not batch:
                    return
                for ev in batch:
                    yield json.dumps(ev, ensure_ascii=False) + "\n"
                since = batch[-1]["id"]

        return StreamingResponse(gen(), media_type="application/x-ndjson",
                                 headers={"Content-Disposition": f'attachment; filename="audit-{ctx.tenant}.jsonl"'})

    # ---------------------------------------------------------- agent workspace (read-only)
    def workspace_of(a: dict) -> Path:
        return Path(a["workspace"])

    @app.get("/api/agents/{agent_id}/workspace")
    async def workspace_list(agent_id: str, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        a = own(c, db.agents, ctx, agent_id, "agent")
        return {"files": list_workspace(workspace_of(a), WORKSPACE_LIST_MAX)}

    def read_text_file(ws: Path, path: str):
        not_found = HTTPException(404, "file not found")
        if not ws.is_dir() or "\x00" in path:
            raise not_found
        try:
            target = resolve_in(ws, path)  # same sandbox rules as the tools: no abs, no '..', no symlink out
        except ToolError:
            raise not_found
        try:
            if not target.is_file():  # dirs, FIFOs, sockets, devices: never opened
                raise not_found
            with open(target, "rb") as fh:
                raw = fh.read(MAX_READ + 1)
        except OSError:
            raise not_found
        if len(raw) > MAX_READ:
            return JSONResponse({"detail": f"file is larger than {MAX_READ // 1024} KB"}, status_code=413)
        if b"\x00" in raw:
            return JSONResponse({"detail": "binary file"}, status_code=415)
        try:
            content = raw.decode("utf-8")
        except UnicodeDecodeError:
            return JSONResponse({"detail": "binary file"}, status_code=415)
        rel = target.relative_to(ws.resolve()).as_posix()
        return {"path": rel, "content": content}

    @app.get("/api/agents/{agent_id}/workspace/file")
    async def workspace_file(agent_id: str, path: str, request: Request, ctx: Ctx = Depends(auth)):
        c = get_core(request)
        a = own(c, db.agents, ctx, agent_id, "agent")
        return read_text_file(workspace_of(a), path)

    @app.get("/api/memory")
    async def memory(request: Request, role: str, q: str = "", ctx: Ctx = Depends(auth)):
        c = get_core(request)
        return {"role_key": role_key(role),
                "matches": await c.memory.recall(ctx.tenant, role_key(role), q or role, k=3)}

    # ---------------------------------------------------------- web (Next.js static export)
    web = Path(settings.web_dist)
    if web.is_dir():
        app.mount("/app", StaticFiles(directory=str(web), html=True), name="web")

    return app
