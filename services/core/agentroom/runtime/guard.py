"""Guardrails enforced by the runtime, not the model: approval gate, plan/provider check and a
local cost-cap pre-check (defence in depth behind the gateway's own 429)."""
from __future__ import annotations

import asyncio
import json
from datetime import datetime, timezone

from sqlalchemy import insert, update

from .. import db
from ..plans import provider_allowed
from ..security import redact
from .gateway_client import GatewayError

DECISIONS = ("approve", "deny", "approve_remember")


class DecisionError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


def preview(obj, n: int = 200) -> str:
    s = obj if isinstance(obj, str) else json.dumps(redact(obj), ensure_ascii=False, default=str)
    return s if len(s) <= n else s[: n - 1] + "…"


def _today() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


class Guard:
    def __init__(self, core):
        self.core = core
        self.waiters: dict[str, asyncio.Event] = {}
        self._spent: dict[str, tuple[str, float]] = {}  # agent_id -> (UTC day, spent_today_usd)

    # ---- approvals
    @staticmethod
    def needs_approval(agent: dict, tool: str) -> bool:
        listed = agent["limits"].get("needs_approval_for", []) or []
        server = tool.split(".", 1)[0] if "." in tool else None
        needs = tool in listed or (server is not None and server in listed)
        return needs and tool not in (agent.get("remembered_approvals") or [])

    async def request_approval(self, agent: dict, task_id: str | None, tool: str, args: dict) -> str:
        """Create a pending approval, block the agent and wait. Returns approve|deny|approve_remember."""
        core, aid = self.core, db.new_id("ap")
        with core.engine.begin() as conn:
            conn.execute(insert(db.approvals).values(
                id=aid, tenant_id=agent["tenant_id"], agent_id=agent["id"], task_id=task_id, tool=tool,
                args=redact(args), status="pending", remember=False, created_at=db.utcnow()))
        ev = asyncio.Event()
        self.waiters[aid] = ev
        core.bus.append(agent["tenant_id"], "approval.requested",
                        {"approval_id": aid, "tool": tool, "args_preview": preview(args)},
                        agent["id"], agent["office_id"])
        core.runtime.set_state(agent["id"], "blocked", f"approval {aid}")
        core.runtime.speak(agent["id"], f"Waiting for your approval to use {tool}")
        try:
            while True:
                try:
                    await asyncio.wait_for(ev.wait(), timeout=core.settings.approval_poll_s)
                except asyncio.TimeoutError:
                    pass  # also poll the DB, in case another core process decided it
                row = core.one(db.approvals, id=aid)
                if row and row["status"] != "pending":
                    if row["status"] == "denied":
                        return "deny"
                    return "approve_remember" if row["remember"] else "approve"
        finally:
            self.waiters.pop(aid, None)

    def decide(self, tenant_id: str, approval_id: str, decision: str, by: str) -> dict:
        if decision not in DECISIONS:
            raise DecisionError(400, f"decision must be one of {', '.join(DECISIONS)}")
        core = self.core
        row = core.one(db.approvals, id=approval_id, tenant_id=tenant_id)
        if not row:
            raise DecisionError(404, "approval not found")
        status = "denied" if decision == "deny" else "approved"
        with core.engine.begin() as conn:
            n = conn.execute(update(db.approvals).where(
                db.approvals.c.id == approval_id, db.approvals.c.status == "pending").values(
                status=status, remember=decision == "approve_remember", decided_by=by,
                decided_at=db.utcnow())).rowcount
        if n == 0:
            raise DecisionError(409, f"approval already {row['status']}")
        agent = core.agent(row["agent_id"])
        if decision == "approve_remember" and agent:
            remembered = list(agent.get("remembered_approvals") or [])
            if row["tool"] not in remembered:
                remembered.append(row["tool"])
                core.update(db.agents, agent["id"], remembered_approvals=remembered)
        core.bus.append(tenant_id, "approval.decided",
                        {"approval_id": approval_id, "decision": decision, "by": by},
                        row["agent_id"], agent["office_id"] if agent else None)
        if approval_id in self.waiters:
            self.waiters[approval_id].set()
        return core.one(db.approvals, id=approval_id)

    # ---- plan + cost pre-checks
    def note_spend(self, agent_id: str, spent_today_usd: float | None) -> None:
        if spent_today_usd is not None:
            self._spent[agent_id] = (_today(), float(spent_today_usd))

    async def _known_spend(self, agent: dict) -> float | None:
        day = _today()
        cached = self._spent.get(agent["id"])
        if cached and cached[0] == day:
            return cached[1]
        try:
            usage = await self.core.gateway.usage(agent["tenant_id"])
        except GatewayError:
            return None
        spent = next((a.get("spent_usd", 0.0) for a in usage.get("agents", []) if a.get("agent_id") == agent["id"]),
                     0.0)
        self._spent[agent["id"]] = (day, float(spent))
        return float(spent)

    async def precheck(self, agent: dict) -> tuple[str, str] | None:
        """Return (reason, detail) if the call must not go out, else None."""
        plan = self.core.plan_of(agent["tenant_id"])
        llm = agent["llm"]
        for p in [llm.get("provider")] + ([llm["fallback"].get("provider")] if llm.get("fallback") else []):
            if not provider_allowed(plan, p):
                return "plan", f"provider '{p}' is not allowed on the {plan} plan"
        cap = agent["limits"].get("max_cost_usd_per_day")
        if cap is not None:
            spent = await self._known_spend(agent)
            if spent is not None and spent >= float(cap):
                return "cost_cap", f"local pre-check: spent ${spent:.6f} of ${float(cap):.6f} today"
        return None
