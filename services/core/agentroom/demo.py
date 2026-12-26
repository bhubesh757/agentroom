"""Zero-setup scripted demo: fresh SQLite, in-process mock gateway, short break timers.
Drives the real API in-process and writes every event of the demo org as a JSON list."""
from __future__ import annotations

import asyncio
import json
import secrets
import sys
import tempfile
import time
from pathlib import Path

import httpx

from .api import create_app
from .config import Settings

ALL_EVENT_TYPES = {
    "agent.hired", "agent.updated", "agent.fired", "agent.state", "speech", "task.created", "task.started",
    "task.done", "task.failed", "llm.call", "llm.refused", "tool.call", "tool.result", "approval.requested",
    "approval.decided", "meeting.started", "meeting.message", "meeting.ended",
}


def _say(msg: str) -> None:
    print(f"[demo] {msg}", file=sys.stderr)


async def run_demo(out: str, db_url: str | None = None, quiet: bool = False) -> list[dict]:
    with tempfile.TemporaryDirectory(prefix="agentroom-demo-") as tmp:
        return await _run(out, db_url, quiet, Path(tmp))


async def _run(out: str, db_url: str | None, quiet: bool, tmp: Path) -> list[dict]:
    settings = Settings(
        database_url=db_url or f"sqlite:///{tmp / 'demo.db'}", secret_key=secrets.token_urlsafe(32),
        relay_jwt_secret=secrets.token_urlsafe(32), dev=True, workspace_root=str(tmp / "workspaces"),
        break_after_idle_s=2.0, break_length_s=1.5, approval_poll_s=0.2, web_dist=str(tmp / "no-web"))
    say = (lambda m: None) if quiet else _say
    app = create_app(settings)
    t0 = time.monotonic()
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://core") as c:

            async def call(method: str, path: str, **kw) -> dict:
                r = await c.request(method, path, headers=h, **kw)
                if r.status_code >= 400:
                    raise RuntimeError(f"{method} {path} -> {r.status_code} {r.text}")
                return r.json()

            async def wait_for(pred, timeout: float = 20.0) -> dict:
                deadline = time.monotonic() + timeout
                while time.monotonic() < deadline:
                    evs = (await call("GET", "/api/events", params={"limit": 1000}))["events"]
                    for e in evs:
                        if pred(e):
                            return e
                    await asyncio.sleep(0.1)
                raise TimeoutError("demo: expected event did not happen")

            h: dict = {}
            r = await c.post("/api/auth/signup", json={"email": "demo@example.com", "password": "demo-password-1",
                                                       "org_name": "Demo Co"})
            h["Authorization"] = f"Bearer {r.json()['token']}"
            say("signed up Demo Co (solo plan)")
            await call("POST", "/api/catalog/skills", json={
                "name": "python-tdd", "description": "Write a failing test first",
                "body": "1. Write a small test.\n2. Make it pass.\n3. Keep functions tiny."})

            def hire(name, role, floor, tools, needs=(), cap=1.0, avatar="dev-1", skills=()):
                return call("POST", "/api/agents", json={
                    "name": name, "role": role, "avatar": avatar, "floor": floor,
                    "llm": {"provider": "mock", "model": "mock-1"}, "skills": list(skills), "tools": tools,
                    "limits": {"max_cost_usd_per_day": cap, "needs_approval_for": list(needs)}})

            priya = await hire("Priya", "Coder", "Engineering", ["write_file", "read_file", "run_tests"],
                               ["run_tests"], 1.0, "dev-1", ["python-tdd"])
            arjun = await hire("Arjun", "Tester", "Engineering", ["read_file", "run_tests", "list_files"],
                               cap=1.0, avatar="dev-2")
            meera = await hire("Meera", "Writer", "Business", ["search", "send_email"], ["send_email"], 1.0, "writer-1")
            say("hired Priya (Coder, Engineering), Arjun (Tester, Engineering), Meera (Writer, Business)")

            await call("POST", "/api/org/plan", json={"plan": "pro"})
            await call("POST", "/api/catalog/connectors", json={"name": "gmail", "kind": "gmail",
                                                                 "token": "demo-not-a-real-token"})
            await call("PATCH", f"/api/agents/{meera['id']}", json={"connectors": ["gmail"]})
            kabir = await hire("Kabir", "Analyst", "Business", ["search"], cap=0.00001, avatar="analyst-1")
            ishaan = await hire("Ishaan", "Researcher", "AI Lab", ["list_files", "search"], cap=1.0, avatar="analyst-2")
            say("upgraded to pro, gave Meera the gmail connector, hired Kabir (Business, $0.00001/day cap) "
                "and Ishaan (Researcher, AI Lab)")

            t1 = await call("POST", "/api/tasks", json={"title": "Build hello.py with an add function",
                                                        "description": "Write hello.py, then run the tests.",
                                                        "assignees": [priya["id"], arjun["id"]]})
            await wait_for(lambda e: e["type"] == "meeting.ended")
            say("kickoff meeting ended")
            ap = await wait_for(lambda e: e["type"] == "approval.requested" and e["agent_id"] == priya["id"])
            await asyncio.sleep(2.0)
            await call("POST", f"/api/approvals/{ap['data']['approval_id']}", json={"decision": "approve"})
            say("approved Priya's run_tests")
            await wait_for(lambda e: e["type"] in ("task.done", "task.failed") and e["data"]["task_id"] == t1["id"])

            t2 = await call("POST", "/api/tasks", json={"title": "Send the weekly status email",
                                                        "assignees": [meera["id"]]})
            ap2 = await wait_for(lambda e: e["type"] == "approval.requested" and e["agent_id"] == meera["id"])
            await asyncio.sleep(1.0)
            await call("POST", f"/api/approvals/{ap2['data']['approval_id']}", json={"decision": "deny"})
            say("denied Meera's send_email")
            await wait_for(lambda e: e["type"] in ("task.done", "task.failed") and e["data"]["task_id"] == t2["id"])

            t3 = await call("POST", "/api/tasks", json={"title": "Analyse this month's usage",
                                                        "assignees": [kabir["id"]]})
            await wait_for(lambda e: e["type"] == "task.failed" and e["data"]["task_id"] == t3["id"])
            say("Kabir's task was refused by the cost cap")

            mt = await call("POST", "/api/meetings", json={"topic": "Plan the research spike",
                                                           "attendees": [ishaan["id"], arjun["id"]],
                                                           "create_tasks": True})
            ended = await wait_for(lambda e: e["type"] == "meeting.ended" and e["data"]["meeting_id"] == mt["id"])
            follow_ups = []
            for item in ended["data"]["action_items"]:
                created = await wait_for(lambda e, a=item["agent_id"], since=ended["id"]: e["type"] == "task.created"
                                         and e["id"] > since and e["data"]["assignees"] == [a])
                follow_ups.append(created["data"]["task_id"])
            for tid in follow_ups:
                await wait_for(lambda e, t=tid: e["type"] in ("task.done", "task.failed") and e["data"]["task_id"] == t)
            say(f"planning meeting produced {len(follow_ups)} action items, each became a task and finished")

            await wait_for(lambda e: e["type"] == "agent.state" and e["data"]["to"] == "on_break", timeout=15)
            await wait_for(lambda e: e["type"] == "agent.state" and e["data"]["from"] == "on_break", timeout=15)
            say("someone took a coffee break")

            await call("POST", f"/api/agents/{meera['id']}/fire", json={"reason": "demo: role no longer needed"})
            say("fired Meera (gmail connector revoked)")
            events = (await call("GET", "/api/events", params={"limit": 1000}))["events"]
    Path(out).write_text(json.dumps(events, indent=2))
    missing = ALL_EVENT_TYPES - {e["type"] for e in events}
    say(f"wrote {len(events)} events to {out} in {time.monotonic() - t0:.1f}s"
        + (f"; MISSING types: {sorted(missing)}" if missing else "; all event types covered"))
    return events
