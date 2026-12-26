import asyncio

from agentroom import db
from agentroom.runtime.gateway_client import GatewayError, InProcessMockGateway


async def test_task_happy_path_writes_file(api):
    s = await api.signup()
    a = await api.hire(s["h"], tools=["write_file", "read_file"])
    t = await api.task(s["h"], "Write hello", [a["id"]])
    done = await api.wait_task(s["h"], t["id"])
    assert done["type"] == "task.done" and "write_file" in done["data"]["result"]
    ws = api.core.agent(a["id"])["workspace"]
    assert open(f"{ws}/hello.py").read().startswith("def add")
    types = [e["type"] for e in await api.events(s["h"]) if e["agent_id"] == a["id"]]
    for needed in ("task.started", "llm.call", "tool.call", "tool.result", "speech", "agent.state", "task.done"):
        assert needed in types
    task = (await api.c.get(f"/api/tasks/{t['id']}", headers=s["h"])).json()
    assert task["status"] == "done"
    assert api.core.agent(a["id"])["status"] == "idle"


async def test_approval_blocks_until_approved(api):
    s = await api.signup()
    a = await api.hire(s["h"], tools=["write_file", "run_tests"], needs=["run_tests"])
    t = await api.task(s["h"], "Code + test", [a["id"]])
    ap = await api.wait(s["h"], lambda e: e["type"] == "approval.requested")
    await asyncio.sleep(0.4)
    assert api.core.agent(a["id"])["status"] == "blocked"
    assert not [e for e in await api.events(s["h"]) if e["type"] == "task.done"]
    pend = (await api.c.get("/api/approvals", params={"status": "pending"}, headers=s["h"])).json()["approvals"]
    assert [p["id"] for p in pend] == [ap["data"]["approval_id"]]
    assert "agentroom_core_approvals_pending 1" in (await api.c.get("/metrics")).text
    r = await api.c.post(f"/api/approvals/{ap['data']['approval_id']}", json={"decision": "approve"}, headers=s["h"])
    assert r.status_code == 200 and r.json()["status"] == "approved"
    done = await api.wait_task(s["h"], t["id"])
    assert done["type"] == "task.done"
    res = [e for e in await api.events(s["h"]) if e["type"] == "tool.result" and e["data"]["tool"] == "run_tests"]
    assert res and res[0]["data"]["ok"] is True
    again = await api.c.post(f"/api/approvals/{ap['data']['approval_id']}", json={"decision": "deny"}, headers=s["h"])
    assert again.status_code == 409
    bad = await api.c.post(f"/api/approvals/{ap['data']['approval_id']}", json={"decision": "maybe"}, headers=s["h"])
    assert bad.status_code == 400


async def test_deny_path_tells_model(api):
    s = await api.signup()
    a = await api.hire(s["h"], "Meera", "Writer", tools=["search", "send_email"], needs=["send_email"])
    t = await api.task(s["h"], "Email", [a["id"]])
    ap = await api.wait(s["h"], lambda e: e["type"] == "approval.requested")
    await api.c.post(f"/api/approvals/{ap['data']['approval_id']}", json={"decision": "deny"}, headers=s["h"])
    done = await api.wait_task(s["h"], t["id"])
    assert done["type"] == "task.done"  # mock finishes after being told
    res = [e for e in await api.events(s["h"]) if e["type"] == "tool.result" and e["data"]["tool"] == "send_email"]
    assert res[0]["data"]["ok"] is False and res[0]["data"]["preview"].startswith("denied by user")
    import os
    ws = api.core.agent(a["id"])["workspace"]
    assert not os.path.exists(f"{ws}/outbox")  # nothing queued
    dec = [e for e in await api.events(s["h"]) if e["type"] == "approval.decided"][0]
    assert dec["data"]["decision"] == "deny" and dec["data"]["by"] == s["user"]["email"]


async def test_approve_remember_skips_next_time(api):
    s = await api.signup()
    a = await api.hire(s["h"], tools=["run_tests"], needs=["run_tests"])
    t = await api.task(s["h"], "first", [a["id"]])
    ap = await api.wait(s["h"], lambda e: e["type"] == "approval.requested")
    await api.c.post(f"/api/approvals/{ap['data']['approval_id']}", json={"decision": "approve_remember"},
                     headers=s["h"])
    await api.wait_task(s["h"], t["id"])
    assert api.core.agent(a["id"])["remembered_approvals"] == ["run_tests"]
    t2 = await api.task(s["h"], "second", [a["id"]])
    done = await api.wait_task(s["h"], t2["id"])
    assert done["type"] == "task.done"
    assert len([e for e in await api.events(s["h"]) if e["type"] == "approval.requested"]) == 1


async def test_cost_cap_refusal_from_gateway(api):
    s = await api.signup()
    a = await api.hire(s["h"], "Kabir", "Analyst", tools=["search"], cap=0.00001)
    t = await api.task(s["h"], "Analyse", [a["id"]])
    failed = await api.wait_task(s["h"], t["id"])
    assert failed["type"] == "task.failed" and "cost cap" in failed["data"]["error"]
    ref = [e for e in await api.events(s["h"]) if e["type"] == "llm.refused"]
    assert ref[0]["data"]["reason"] == "cost_cap" and "would cost" in ref[0]["data"]["detail"]
    assert not [e for e in await api.events(s["h"]) if e["type"] == "llm.call"]
    await asyncio.sleep(0.1)
    assert api.core.agent(a["id"])["status"] == "idle" and api.core.runtime.is_running(a["id"])
    assert "agentroom_core_llm_refusals_total 1" in (await api.c.get("/metrics")).text


async def test_local_precheck_refuses_when_already_over_cap(api):
    s = await api.signup()
    a = await api.hire(s["h"], tools=["search"], cap=0.5)
    api.core.runtime.guard.note_spend(a["id"], 0.75)  # as if the gateway reported this spend earlier today
    t = await api.task(s["h"], "x", [a["id"]])
    failed = await api.wait_task(s["h"], t["id"])
    ref = [e for e in await api.events(s["h"]) if e["type"] == "llm.refused"][0]
    assert failed["type"] == "task.failed" and ref["data"]["detail"].startswith("local pre-check")


async def test_plan_downgrade_refuses_provider(api):
    s = await api.signup()
    await api.c.post("/api/org/plan", json={"plan": "pro"}, headers=s["h"])
    k = (await api.c.post("/api/keys", json={"name": "k", "provider": "openai", "api_key": "sk-1"},
                          headers=s["h"])).json()
    a = await api.hire(s["h"], llm={"provider": "openai", "model": "gpt-4o-mini", "key_id": k["id"]})
    await api.c.post("/api/org/plan", json={"plan": "solo"}, headers=s["h"])
    t = await api.task(s["h"], "x", [a["id"]])
    failed = await api.wait_task(s["h"], t["id"])
    ref = [e for e in await api.events(s["h"]) if e["type"] == "llm.refused"][0]
    assert failed["type"] == "task.failed" and ref["data"]["reason"] == "plan"


class FlakyGateway(InProcessMockGateway):
    """Returns non-JSON on the first call, or always (bad=True), or 502."""

    def __init__(self, mode):
        super().__init__()
        self.mode, self.calls = mode, 0

    async def chat(self, req):
        self.calls += 1
        if self.mode == "upstream":
            raise GatewayError(502, {"error": "upstream", "detail": "ollama down"})
        resp = await super().chat(req)
        if self.mode == "always_bad" or (self.mode == "bad_once" and self.calls == 1):
            resp["content"] = "I think I should write a file, sorry no JSON"
        elif self.mode == "fenced":
            resp["content"] = "Sure!\n```json\n" + resp["content"] + "\n```\nHope that helps."
        return resp


def _core_with(gw):
    from agentroom.core import Core

    return lambda s: Core(s, gateway=gw)


async def test_parse_failure_retry_then_fail(make_api):
    api = await make_api(core=_core_with(FlakyGateway("always_bad")))
    s = await api.signup()
    a = await api.hire(s["h"], tools=["read_file"])
    t = await api.task(s["h"], "x", [a["id"]])
    failed = await api.wait_task(s["h"], t["id"])
    assert failed["type"] == "task.failed" and "JSON" in failed["data"]["error"]
    assert api.core.gateway.calls == 2


async def test_parse_failure_once_recovers_and_fences_tolerated(make_api):
    for mode in ("bad_once", "fenced"):
        api = await make_api(core=_core_with(FlakyGateway(mode)))
        s = await api.signup()
        a = await api.hire(s["h"], tools=["write_file"])
        t = await api.task(s["h"], "x", [a["id"]])
        assert (await api.wait_task(s["h"], t["id"]))["type"] == "task.done", mode


async def test_upstream_error_fails_task(make_api):
    api = await make_api(core=_core_with(FlakyGateway("upstream")))
    s = await api.signup()
    a = await api.hire(s["h"])
    t = await api.task(s["h"], "x", [a["id"]])
    failed = await api.wait_task(s["h"], t["id"])
    assert failed["type"] == "task.failed"
    ref = [e for e in await api.events(s["h"]) if e["type"] == "llm.refused"][0]
    assert ref["data"]["reason"] == "upstream"


async def test_step_limit(make_api):
    from agentroom.runtime import agent as agent_mod

    class Looper(InProcessMockGateway):
        async def chat(self, req):
            resp = await super().chat(req)
            resp["content"] = '{"thought": "again", "tool": "list_files", "args": {}}'
            return resp

    api = await make_api(core=_core_with(Looper()))
    s = await api.signup()
    a = await api.hire(s["h"], tools=["list_files"])
    t = await api.task(s["h"], "x", [a["id"]])
    failed = await api.wait_task(s["h"], t["id"])
    assert failed["data"]["error"] == f"step limit ({agent_mod.MAX_STEPS}) reached"
    assert len([e for e in await api.events(s["h"]) if e["type"] == "llm.call"]) == agent_mod.MAX_STEPS


async def test_breaks_happen_without_model_calls(make_api):
    api = await make_api(break_after_idle_s=0.3, break_length_s=0.3)
    s = await api.signup()
    a = await api.hire(s["h"])
    on = await api.wait(s["h"], lambda e: e["type"] == "agent.state" and e["data"]["to"] == "on_break")
    off = await api.wait(s["h"], lambda e: e["type"] == "agent.state" and e["data"]["from"] == "on_break")
    assert on["agent_id"] == a["id"] and off["data"]["to"] == "idle" and off["data"]["reason"] == "break over"
    assert not [e for e in await api.events(s["h"]) if e["type"] == "llm.call"]


async def test_restart_recovers(tmp_path):
    """Pending approval + running task from a previous process: task failed, approval denied."""
    import httpx
    from agentroom.api import create_app
    from conftest import Api, make_settings

    st = make_settings(tmp_path)
    app = create_app(st)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://c") as c:
            api = Api(c, app)
            s = await api.signup(email="r@example.com")
            a = await api.hire(s["h"], tools=["run_tests"], needs=["run_tests"])
            t = await api.task(s["h"], "x", [a["id"]])
            await api.wait(s["h"], lambda e: e["type"] == "approval.requested")
    app2 = create_app(st)
    async with app2.router.lifespan_context(app2):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app2), base_url="http://c") as c:
            api = Api(c, app2)
            h = {"Authorization": (await c.post("/api/auth/login", json={
                "email": "r@example.com", "password": "correct-horse-1"})).json()["token"].join(["Bearer ", ""])}
            failed = await api.wait_task(h, t["id"])
            assert "restarted" in failed["data"]["error"]
            assert api.core.one(db.approvals, agent_id=a["id"])["status"] == "denied"
            assert api.core.runtime.is_running(a["id"])
            assert api.core.agent(a["id"])["status"] == "idle"
