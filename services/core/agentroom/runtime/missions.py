"""Missions: one big goal, planned by the lead agent's model into steps, built by several agents in a
shared folder. Each step is an ordinary task, so approvals, cost caps, events and the office all apply."""
from __future__ import annotations

import asyncio
import json
import logging
import re
from pathlib import Path

from sqlalchemy import insert, select, update

from .. import db

log = logging.getLogger("agentroom.missions")

MAX_PLAN_STEPS = 8
MAX_ACTIVE_PER_TENANT = 3
ACTIVE = ("planning", "running")
_FENCE = re.compile(r"```(?:json)?\s*(.*?)```", re.S)


def workspace_for(settings, tenant_id: str, mission_id: str) -> Path:
    return (Path(settings.workspace_root) / tenant_id / "missions" / mission_id).resolve()


def parse_plan(content: str, agent_ids: list[str], names: dict[str, str]) -> list[dict] | None:
    """Turn a planner reply into steps. Returns None when there is no usable plan.

    `depends_on` holds 1-based step numbers and may only point backwards, so there are no cycles."""
    if not isinstance(content, str):
        return None
    dec = json.JSONDecoder()
    raw = None
    for cand in [m.group(1) for m in _FENCE.finditer(content)] + [content]:
        for i, ch in enumerate(cand):
            if ch != "{":
                continue
            try:
                obj, _ = dec.raw_decode(cand[i:])
            except ValueError:
                continue
            if isinstance(obj, dict) and isinstance(obj.get("steps"), list):
                raw = obj["steps"]
                break
        if raw is not None:
            break
    if not raw:
        return None
    by_name = {names[a].strip().lower(): a for a in agent_ids}
    steps: list[dict] = []
    for item in raw[:MAX_PLAN_STEPS]:
        if not isinstance(item, dict) or not str(item.get("title") or "").strip():
            return None
        n = len(steps)
        deps = item.get("depends_on")
        deps = sorted({d - 1 for d in deps if type(d) is int and 1 <= d <= n}) if isinstance(deps, list) else []
        agent_id = by_name.get(str(item.get("agent") or "").strip().lower(), agent_ids[n % len(agent_ids)])
        steps.append({"title": str(item["title"]).strip()[:200],
                      "description": str(item.get("description") or "").strip()[:4000],
                      "agent_id": agent_id, "depends_on": deps, "task_id": None})
    return steps


class MissionRunner:
    def __init__(self, manager, poll_s: float = 0.25):
        self.m = manager
        self.core = manager.core
        self.poll_s = poll_s
        self.running: dict[str, asyncio.Task] = {}

    # ---- reads
    def get(self, mission_id: str) -> dict | None:
        return self.core.one(db.missions, id=mission_id)

    def active_count(self, tenant_id: str) -> int:
        with self.core.engine.connect() as conn:
            rows = conn.execute(select(db.missions.c.id).where(db.missions.c.tenant_id == tenant_id,
                                                                db.missions.c.status.in_(ACTIVE))).all()
        return len(rows)

    # ---- lifecycle
    def create(self, tenant_id: str, office_id: str | None, title: str, goal: str, agent_ids: list[str]) -> dict:
        mid = db.new_id("ms")
        with self.core.engine.begin() as conn:
            conn.execute(insert(db.missions).values(
                id=mid, tenant_id=tenant_id, office_id=office_id, title=title, goal=goal, agent_ids=agent_ids,
                plan=[], status="planning", created_at=db.utcnow()))
        workspace_for(self.core.settings, tenant_id, mid).mkdir(parents=True, exist_ok=True)
        self._emit(self.get(mid), "mission.created", {"title": title, "agents": agent_ids})
        t = self.m.spawn(self._run(mid))
        self.running[mid] = t
        t.add_done_callback(lambda _: self.running.pop(mid, None))
        return self.get(mid)

    def cancel(self, mission_id: str) -> dict:
        row = self.get(mission_id)
        if row and row["status"] in ACTIVE:
            self._finish(row, "cancelled", error="cancelled by user")
            t = self.running.get(mission_id)
            if t:
                t.cancel()
            self._drop_queued(mission_id)
        return self.get(mission_id)

    def recover(self) -> None:
        """After a restart nothing drives old missions any more."""
        with self.core.engine.connect() as conn:
            rows = [dict(r._mapping) for r in conn.execute(select(db.missions)
                                                           .where(db.missions.c.status.in_(ACTIVE)))]
        for row in rows:
            self._finish(row, "failed", error="interrupted: core restarted")
            self._drop_queued(row["id"])

    def _drop_queued(self, mission_id: str) -> None:
        with self.core.engine.begin() as conn:
            conn.execute(update(db.tasks).where(db.tasks.c.mission_id == mission_id, db.tasks.c.status == "queued")
                         .values(status="failed", error="mission stopped", updated_at=db.utcnow()))

    # ---- internals
    def _emit(self, row: dict, type_: str, data: dict, agent_id: str | None = None) -> None:
        self.core.bus.append(row["tenant_id"], type_, {"mission_id": row["id"], **data},
                             agent_id or row["agent_ids"][0], row["office_id"])

    def _finish(self, row: dict, status: str, error: str | None = None, summary: str | None = None) -> None:
        self.core.update(db.missions, row["id"], status=status, error=error, summary=summary, updated_at=db.utcnow())
        self._emit(row, f"mission.{status}", {"error": error} if error else {"summary": (summary or "")[:500]})

    async def _plan(self, row: dict, agents: dict[str, dict]) -> tuple[list[dict] | None, str]:
        lead_id = row["agent_ids"][0]
        rt = self.m.agents.get(lead_id)
        if rt is None:
            return None, "the lead agent is not running"
        team = "\n".join(f"- {a['name']}: {a['role']}" for a in agents.values())
        messages = [
            {"role": "system", "content":
                f"You are the planning lead of a small team of AI agents. Break a goal into 2 to {MAX_PLAN_STEPS} "
                "concrete steps. Agents share one folder of files, so later steps read what earlier steps wrote. "
                'Reply with exactly one JSON object and nothing else: {"steps": [{"title": "...", '
                '"description": "what to do and which files to write", "agent": "<team member name>", '
                '"depends_on": [<step numbers, 1-based>]}]}'},
            {"role": "user", "content": f"PLAN: {row['title']}\n{row['goal']}\n\nTEAM:\n{team}"}]
        names = {a: agents[a]["name"] for a in row["agent_ids"]}
        async with rt.lock:
            self.m.set_state(lead_id, "thinking", "planning a mission")
            self.m.speak(lead_id, f"Planning: {row['title']}")
            try:
                for _ in range(2):
                    resp = await rt.chat(self.core.agent(lead_id), messages, max_tokens=None, mission=True)
                    if resp is None:
                        return None, f"the planner call failed: {rt._last_refusal[1]}"
                    steps = parse_plan(resp.get("content", ""), row["agent_ids"], names)
                    if steps:
                        return steps, ""
                    messages.append({"role": "assistant", "content": resp.get("content", "")})
                    messages.append({"role": "user", "content": "That was not a valid plan. Reply with the JSON only."})
                return None, "the planner did not return a usable plan"
            finally:
                self.m.set_state(lead_id, "idle", "plan finished")
                rt.last_active = asyncio.get_running_loop().time()

    def _step_text(self, row: dict, steps: list[dict], i: int, results: dict[int, str]) -> str:
        step = steps[i]
        lines = [f"You are doing step {i + 1} of {len(steps)} of a team mission.", f"MISSION: {row['goal']}", "",
                 f"YOUR STEP: {step['description'] or step['title']}", "",
                 "The team shares one folder. Use list_files and read_file to see earlier work, and write_file to "
                 "save your own as real, complete files (no placeholders). Finish with a short summary of what "
                 "you wrote."]
        done = [f"- Step {d + 1} ({steps[d]['title']}): {results[d][:1500]}" for d in step["depends_on"]
                if d in results]
        if done:
            lines += ["", "Results of the steps you depend on:", *done]
        return "\n".join(lines)[:19000]

    async def _run(self, mission_id: str) -> None:
        row = self.get(mission_id)
        try:
            agents = {a: self.core.agent(a) for a in row["agent_ids"]}
            steps, why = await self._plan(row, agents)
            if not steps:
                self._finish(row, "failed", error=why)
                return
            self.core.update(db.missions, mission_id, plan=steps, status="running", updated_at=db.utcnow())
            self._emit(row, "mission.planned", {"steps": [s["title"] for s in steps]})
            results: dict[int, str] = {}
            live: dict[int, str] = {}  # step index -> task id
            waiting = set(range(len(steps)))
            failure = ""
            while waiting or live:
                if not failure:
                    for i in sorted(waiting):
                        if not all(d in results for d in steps[i]["depends_on"]):
                            continue
                        agent_id = steps[i]["agent_id"]
                        if agent_id not in self.m.agents:
                            failure = f"step {i + 1}: its agent was fired"
                            break
                        task = self.m.create_task(row["tenant_id"], row["office_id"], steps[i]["title"],
                                                  self._step_text(row, steps, i, results), [agent_id],
                                                  mission_id=mission_id)
                        steps[i]["task_id"] = task["id"]
                        live[i] = task["id"]
                        waiting.discard(i)
                        self.core.update(db.missions, mission_id, plan=steps, updated_at=db.utcnow())
                if not live:
                    break
                await asyncio.sleep(self.poll_s)
                for i, tid in list(live.items()):
                    t = self.core.one(db.tasks, id=tid)
                    if t["status"] == "done":
                        results[i] = t["result"] or ""
                        del live[i]
                        self._emit(row, "mission.step", {"step": i + 1, "ok": True}, steps[i]["agent_id"])
                    elif t["status"] == "failed":
                        failure = failure or f"step {i + 1} failed: {t['error']}"
                        del live[i]
                        self._emit(row, "mission.step", {"step": i + 1, "ok": False}, steps[i]["agent_id"])
            if failure or waiting:
                self._finish(row, "failed", error=failure or "no step could start")
            else:
                self._finish(row, "done", summary=results[len(steps) - 1])
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # a mission bug must not stay "running" for ever
            log.exception("mission %s crashed", mission_id)
            self._finish(row, "failed", error=f"internal error: {type(exc).__name__}")
