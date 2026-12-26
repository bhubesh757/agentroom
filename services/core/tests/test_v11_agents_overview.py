"""v1.1 (CONTRACTS §7): agent stats on GET /api/agents(/{id}) and GET /api/overview."""
from datetime import datetime

import httpx
import pytest
from sqlalchemy import event

from agentroom.core import Core
from agentroom.runtime.gateway_client import HttpGateway

STAT_KEYS = {"current_task", "spent_today_usd", "calls_today", "tokens_today", "pending_approval_id",
             "tasks_done", "tasks_failed"}


async def test_new_agent_has_zero_stats(api):
    s = await api.signup()
    a = await api.hire(s["h"], "Priya")
    listed = (await api.c.get("/api/agents", headers=s["h"])).json()["agents"][0]
    single = (await api.c.get(f"/api/agents/{a['id']}", headers=s["h"])).json()
    for out in (listed, single):
        assert STAT_KEYS <= set(out)
        assert {k: out[k] for k in STAT_KEYS} == {"current_task": None, "spent_today_usd": 0.0, "calls_today": 0,
                                                 "tokens_today": 0, "pending_approval_id": None,
                                                 "tasks_done": 0, "tasks_failed": 0}


async def test_stats_after_done_task_match_usage(api):
    s = await api.signup()
    a = await api.hire(s["h"], "Priya", tools=["write_file", "read_file"])
    b = await api.hire(s["h"], "Arjun", "Tester")
    t = await api.task(s["h"], "write hello", [a["id"]])
    await api.wait_task(s["h"], t["id"])
    got = {x["id"]: x for x in (await api.c.get("/api/agents", headers=s["h"])).json()["agents"]}
    usage = {u["agent_id"]: u for u in (await api.c.get("/api/usage", headers=s["h"])).json()["agents"]}
    pa = got[a["id"]]
    assert pa["tasks_done"] == 1 and pa["tasks_failed"] == 0 and pa["current_task"] is None
    assert pa["calls_today"] == 3 == usage[a["id"]]["calls"]  # write_file, read_file, final
    assert pa["tokens_today"] == usage[a["id"]]["tokens_in"] + usage[a["id"]]["tokens_out"] > 0
    assert pa["spent_today_usd"] == pytest.approx(usage[a["id"]]["spent_usd"]) and pa["spent_today_usd"] > 0
    assert got[b["id"]]["tasks_done"] == 0 and got[b["id"]]["calls_today"] == 0


async def test_stats_cost_cap_refusal_counts_as_failed_with_no_spend(api):
    s = await api.signup()
    a = await api.hire(s["h"], "Kabir", "Analyst", cap=0.00001)
    t = await api.task(s["h"], "too expensive", [a["id"]])
    assert (await api.wait_task(s["h"], t["id"]))["type"] == "task.failed"
    out = (await api.c.get(f"/api/agents/{a['id']}", headers=s["h"])).json()
    assert out["tasks_failed"] == 1 and out["tasks_done"] == 0
    assert out["spent_today_usd"] == 0 and out["calls_today"] == 0 and out["tokens_today"] == 0


async def test_stats_show_current_task_and_pending_approval(api):
    s = await api.signup()
    a = await api.hire(s["h"], "Priya", tools=["write_file"], needs=["write_file"])
    t = await api.task(s["h"], "needs a yes", [a["id"]])
    ap = await api.wait(s["h"], lambda e: e["type"] == "approval.requested")
    out = (await api.c.get(f"/api/agents/{a['id']}", headers=s["h"])).json()
    assert out["status"] == "blocked" and out["pending_approval_id"] == ap["data"]["approval_id"]
    ct = out["current_task"]
    assert ct["id"] == t["id"] and ct["title"] == "needs a yes" and ct["status"] == "running"
    assert ct["started_at"].endswith("Z")
    await api.c.post(f"/api/approvals/{ap['data']['approval_id']}", json={"decision": "approve"}, headers=s["h"])
    await api.wait_task(s["h"], t["id"])
    out = (await api.c.get(f"/api/agents/{a['id']}", headers=s["h"])).json()
    assert out["pending_approval_id"] is None and out["current_task"] is None and out["tasks_done"] == 1


async def test_agent_list_query_count_does_not_grow_with_agents(api):
    s = await api.signup()
    seen = []

    def count(*_):
        seen.append(1)

    event.listen(api.core.engine, "before_cursor_execute", count)
    try:
        counts = []
        for i in range(3):
            await api.hire(s["h"], f"A{i}")
            seen.clear()
            r = await api.c.get("/api/agents", headers=s["h"])
            assert len(r.json()["agents"]) == i + 1
            counts.append(len(seen))
    finally:
        event.remove(api.core.engine, "before_cursor_execute", count)
    assert counts[0] == counts[1] == counts[2] and counts[0] <= 8


async def test_agent_stats_tenant_isolation(api):
    a, b = await api.signup(org="A"), await api.signup(org="B")
    ag = await api.hire(a["h"], "Priya")
    t = await api.task(a["h"], "work", [ag["id"]])
    await api.wait_task(a["h"], t["id"])
    assert (await api.c.get(f"/api/agents/{ag['id']}", headers=b["h"])).status_code == 404
    mine = await api.hire(b["h"], "Bee")
    out = (await api.c.get("/api/agents", headers=b["h"])).json()["agents"]
    assert [x["id"] for x in out] == [mine["id"]] and out[0]["tasks_done"] == 0 and out[0]["calls_today"] == 0


OVERVIEW_KEYS = {"agents", "tasks", "done_by_hour", "spend_today_usd", "daily_limit_usd", "tokens_today",
                 "approvals_pending", "plan", "health"}


async def test_overview_fresh_org_shape(api):
    s = await api.signup()
    assert (await api.c.get("/api/overview")).status_code == 401
    o = (await api.c.get("/api/overview", headers=s["h"])).json()
    assert set(o) == OVERVIEW_KEYS
    assert o["agents"] == {"total": 0, "active": 0, "idle": 0, "away": 0, "blocked": 0, "in_meeting": 0}
    assert o["tasks"] == {"queued": 0, "running": 0, "done_today": 0, "failed_today": 0, "total": 0}
    assert o["done_by_hour"] == [0] * 24
    assert o["spend_today_usd"] == 0 and o["daily_limit_usd"] == 0 and o["tokens_today"] == 0
    assert o["approvals_pending"] == 0 and o["plan"] == "solo"
    assert o["health"] == {"core": True, "gateway": True, "relay": None}


async def test_overview_after_scripted_run(api):
    s = await api.signup()
    a = await api.hire(s["h"], "Priya", cap=1.0)
    b = await api.hire(s["h"], "Arjun", "Tester", cap=0.5)
    k = await api.hire(s["h"], "Kabir", "Analyst", cap=0.00001)
    ok = await api.task(s["h"], "good", [a["id"]])
    bad = await api.task(s["h"], "capped", [k["id"]])
    await api.wait_task(s["h"], ok["id"])
    await api.wait_task(s["h"], bad["id"])
    o = (await api.c.get("/api/overview", headers=s["h"])).json()
    usage = (await api.c.get("/api/usage", headers=s["h"])).json()
    tasks = {t["id"]: t for t in (await api.c.get("/api/tasks", headers=s["h"])).json()["tasks"]}
    hour = datetime.fromisoformat(tasks[ok["id"]]["updated_at"].replace("Z", "+00:00")).hour
    assert o["agents"]["total"] == 3 and o["agents"]["idle"] == 3 and o["agents"]["active"] == 0
    assert o["tasks"] == {"queued": 0, "running": 0, "done_today": 1, "failed_today": 1, "total": 2}
    assert o["done_by_hour"][hour] == 1 and sum(o["done_by_hour"]) == 1 and len(o["done_by_hour"]) == 24
    assert o["spend_today_usd"] == pytest.approx(usage["total_usd"]) and o["spend_today_usd"] > 0
    assert o["tokens_today"] == sum(u["tokens_in"] + u["tokens_out"] for u in usage["agents"])
    assert o["daily_limit_usd"] == pytest.approx(1.50001)
    await api.c.post(f"/api/agents/{b['id']}/fire", headers=s["h"])
    o = (await api.c.get("/api/overview", headers=s["h"])).json()
    assert o["agents"]["total"] == 2 and o["daily_limit_usd"] == pytest.approx(1.00001)


async def test_overview_counts_blocked_running_and_pending(api):
    s = await api.signup()
    a = await api.hire(s["h"], "Priya", tools=["write_file"], needs=["write_file"])
    await api.hire(s["h"], "Arjun", "Tester")
    await api.task(s["h"], "needs a yes", [a["id"]])
    await api.wait(s["h"], lambda e: e["type"] == "approval.requested")
    o = (await api.c.get("/api/overview", headers=s["h"])).json()
    assert o["agents"]["blocked"] == 1 and o["agents"]["idle"] == 1 and o["agents"]["total"] == 2
    assert o["approvals_pending"] == 1 and o["tasks"]["running"] == 1 and o["tasks"]["total"] == 1


async def test_overview_tenant_isolation(api):
    a, b = await api.signup(org="A"), await api.signup(org="B")
    ag = await api.hire(a["h"], "Priya")
    t = await api.task(a["h"], "work", [ag["id"]])
    await api.wait_task(a["h"], t["id"])
    o = (await api.c.get("/api/overview", headers=b["h"])).json()
    assert o["agents"]["total"] == 0 and o["tasks"]["total"] == 0 and o["spend_today_usd"] == 0
    assert o["tokens_today"] == 0 and sum(o["done_by_hour"]) == 0


def _gw_core(handler):
    def make(s):
        http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        return Core(s, gateway=HttpGateway("http://gw.test", "gw-secret", http=http))
    return make


def _down(request):
    raise httpx.ConnectError("refused", request=request)


@pytest.mark.parametrize("handler,expected", [
    (lambda req: httpx.Response(200, json={"ok": True}), True),
    (_down, False),
], ids=["up", "unreachable"])
async def test_overview_gateway_health(make_api, handler, expected):
    seen = []

    def h(req):
        seen.append((req.url.path, req.headers.get("authorization")))
        return handler(req)

    api = await make_api(core=_gw_core(h))
    s = await api.signup()
    o = (await api.c.get("/api/overview", headers=s["h"])).json()
    assert o["health"]["gateway"] is expected and o["health"]["core"] is True
    assert ("/healthz", None) in seen  # probe carries no gateway secret


@pytest.mark.parametrize("status,expected", [(200, True), (None, False)], ids=["up", "down"])
async def test_overview_relay_health(make_api, status, expected):
    def handler(req):
        if status is None:
            raise httpx.ConnectError("refused", request=req)
        return httpx.Response(status if req.url.path == "/healthz" else 204)

    relay = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    api = await make_api(core=lambda s: Core(s, relay_http=relay), relay_url="http://relay.test",
                         relay_publish_secret="pub-secret")
    s = await api.signup()
    o = (await api.c.get("/api/overview", headers=s["h"])).json()
    assert o["health"]["relay"] is expected
