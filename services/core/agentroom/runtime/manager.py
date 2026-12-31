"""RuntimeManager: one asyncio task per non-fired agent, task queues, meetings, state changes."""
from __future__ import annotations

import asyncio
import logging

from sqlalchemy import insert, select, update

from .. import db
from .agent import AgentRuntime
from .guard import Guard
from .meetings import run_meeting
from .missions import MissionRunner

log = logging.getLogger("agentroom.runtime")

STATES = ("idle", "thinking", "acting", "blocked", "on_break", "in_meeting", "fired")


class RuntimeManager:
    def __init__(self, core):
        self.core = core
        self.guard = Guard(core)
        self.agents: dict[str, AgentRuntime] = {}
        self._bg: set[asyncio.Task] = set()
        self.missions = MissionRunner(self)

    # ---- events helpers
    def set_state(self, agent_id: str, to: str, reason: str) -> None:
        assert to in STATES, to
        agent = self.core.agent(agent_id)
        if not agent or agent["status"] == to:
            return
        if agent["status"] == "fired":
            return  # fired is final
        self.core.update(db.agents, agent_id, status=to)
        self.core.bus.append(agent["tenant_id"], "agent.state", {"from": agent["status"], "to": to, "reason": reason},
                             agent_id, agent["office_id"])

    def speak(self, agent_id: str, text: str) -> None:
        agent = self.core.agent(agent_id)
        if not agent or not text:
            return
        text = " ".join(str(text).split())
        if len(text) > 120:
            text = text[:119] + "…"
        self.core.bus.append(agent["tenant_id"], "speech", {"text": text}, agent_id, agent["office_id"])

    def spawn(self, coro) -> asyncio.Task:
        t = asyncio.get_running_loop().create_task(coro)
        self._bg.add(t)
        t.add_done_callback(self._bg.discard)
        return t

    # ---- lifecycle
    async def start_all(self) -> None:
        """Start every non-fired agent; recover tasks/approvals left over from a previous run."""
        core = self.core
        with core.engine.begin() as conn:
            pending = conn.execute(select(db.approvals.c.id).where(db.approvals.c.status == "pending")).all()
            conn.execute(update(db.approvals).where(db.approvals.c.status == "pending").values(
                status="denied", decided_by="system:restart", decided_at=db.utcnow()))
            running = conn.execute(select(db.tasks).where(db.tasks.c.status == "running")).all()
            queued = conn.execute(select(db.tasks).where(db.tasks.c.status == "queued")
                                  .order_by(db.tasks.c.created_at)).all()
            live = conn.execute(select(db.agents).where(db.agents.c.status != "fired")).all()
        if pending:
            log.info("denied %d approvals left pending by a previous run", len(pending))
        for a in live:
            if a.status != "idle":
                self.set_state(a.id, "idle", "core restarted")
            self.start_agent(a.id, a.tenant_id)
        for t in running:
            lead = t.assignees[0] if t.assignees else None
            agent = core.agent(lead) if lead else None
            core.update(db.tasks, t.id, status="failed", error="interrupted: core restarted", updated_at=db.utcnow())
            core.bus.append(t.tenant_id, "task.failed", {"task_id": t.id, "error": "interrupted: core restarted"},
                            lead, agent["office_id"] if agent else None)
        self.missions.recover()
        for t in queued:
            if t.mission_id:
                continue
            if t.assignees and t.assignees[0] in self.agents:
                self.agents[t.assignees[0]].enqueue(t.id)

    def start_agent(self, agent_id: str, tenant_id: str) -> None:
        if agent_id in self.agents:
            return
        rt = AgentRuntime(self, agent_id, tenant_id)
        self.agents[agent_id] = rt
        rt.start()

    def is_running(self, agent_id: str) -> bool:
        rt = self.agents.get(agent_id)
        return bool(rt and rt.task and not rt.task.done())

    async def stop_agent(self, agent_id: str, reason: str = "agent fired") -> None:
        """Stop the loop, fail its current and queued tasks, deny its pending approvals."""
        rt = self.agents.pop(agent_id, None)
        core = self.core
        if rt is None:
            return
        current = rt.current_task_id
        if rt.task:
            rt.task.cancel()
            try:
                await rt.task
            except (asyncio.CancelledError, Exception):
                pass
        failed = [current] if current else []
        while not rt.queue.empty():
            failed.append(rt.queue.get_nowait())
        for tid in failed:
            t = core.one(db.tasks, id=tid)
            if t and t["status"] in ("queued", "running"):
                rt._fail(tid, reason)
        with core.engine.connect() as conn:
            pend = conn.execute(select(db.approvals.c.id).where(db.approvals.c.agent_id == agent_id,
                                                                db.approvals.c.status == "pending")).all()
        for (aid,) in pend:
            try:
                self.guard.decide(rt.tenant_id, aid, "deny", "system")
            except Exception:
                pass

    async def stop_all(self) -> None:
        for t in list(self._bg):
            t.cancel()
        for rt in list(self.agents.values()):
            if rt.task:
                rt.task.cancel()
        await asyncio.gather(*[rt.task for rt in self.agents.values() if rt.task], *self._bg,
                             return_exceptions=True)
        self.agents.clear()

    # ---- work
    def submit_task(self, task: dict) -> None:
        """1 assignee: queue it. 2+: kickoff meeting first, then the first assignee does the work."""
        lead = task["assignees"][0]
        if len(task["assignees"]) < 2:
            self.agents[lead].enqueue(task["id"])
            return

        async def kickoff_then_work():
            mid = self.create_meeting(task["tenant_id"], task["office_id"], f"Kickoff: {task['title']}",
                                      task["assignees"], task_id=task["id"])
            try:
                await run_meeting(self, mid)
            except Exception:
                log.exception("kickoff meeting %s failed", mid)
            if lead in self.agents:
                self.agents[lead].enqueue(task["id"])

        self.spawn(kickoff_then_work())

    def create_task(self, tenant_id: str, office_id: str | None, title: str, description: str,
                    assignees: list[str], mission_id: str | None = None) -> dict:
        """Insert a queued task, emit task.created (agent_id = lead) and hand it to the runtime."""
        tid = db.new_id("t")
        with self.core.engine.begin() as conn:
            conn.execute(insert(db.tasks).values(id=tid, tenant_id=tenant_id, office_id=office_id, title=title,
                                                 description=description, assignees=assignees, status="queued",
                                                 mission_id=mission_id,
                                                 created_at=db.utcnow()))
        self.core.bus.append(tenant_id, "task.created", {"task_id": tid, "title": title, "assignees": assignees},
                             assignees[0], office_id)
        task = self.core.one(db.tasks, id=tid)
        self.submit_task(task)
        return task

    def create_meeting(self, tenant_id: str, office_id: str | None, topic: str, attendees: list[str],
                       task_id: str | None = None) -> str:
        mid = db.new_id("mt")
        with self.core.engine.begin() as conn:
            conn.execute(insert(db.meetings).values(id=mid, tenant_id=tenant_id, office_id=office_id, topic=topic,
                                                    attendees=attendees, task_id=task_id, status="scheduled",
                                                    created_at=db.utcnow()))
        return mid

    def start_meeting(self, meeting_id: str, create_tasks: bool = False) -> asyncio.Task:
        return self.spawn(run_meeting(self, meeting_id, create_tasks=create_tasks))
