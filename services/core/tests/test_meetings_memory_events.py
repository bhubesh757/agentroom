import os

import httpx
import pytest

from agentroom import db
from agentroom.runtime.gateway_client import InProcessMockGateway, mock_embed
from agentroom.runtime.memory import Memory, cosine
from conftest import PG_URL, pg_schema_url


async def test_meeting_produces_summary_and_memory(api):
    s = await api.signup()
    a = await api.hire(s["h"], "Priya", "Coder")
    b = await api.hire(s["h"], "Arjun", "Tester")
    r = await api.c.post("/api/meetings", json={"topic": "Sprint plan", "attendees": [a["id"], b["id"]]},
                         headers=s["h"])
    assert r.status_code == 201
    mid = r.json()["id"]
    ended = await api.wait(s["h"], lambda e: e["type"] == "meeting.ended")
    assert ended["data"]["meeting_id"] == mid and ended["data"]["summary"].startswith("Summary: ")
    evs = await api.events(s["h"])
    started = next(e for e in evs if e["type"] == "meeting.started")
    assert started["data"]["attendees"] == [a["id"], b["id"]] and started["data"]["topic"] == "Sprint plan"
    msgs = [e for e in evs if e["type"] == "meeting.message"]
    assert [m["agent_id"] for m in msgs] == [a["id"], b["id"]]
    assert msgs[0]["data"]["text"] == "I'll take my part and report back."
    states = [(e["agent_id"], e["data"]["to"]) for e in evs if e["type"] == "agent.state"]
    assert (a["id"], "in_meeting") in states and (b["id"], "in_meeting") in states
    meeting = (await api.c.get("/api/meetings", headers=s["h"])).json()["meetings"][0]
    assert meeting["status"] == "ended" and meeting["summary"] == ended["data"]["summary"]
    for role in ("Coder", "Tester"):
        m = (await api.c.get("/api/memory", params={"role": role, "q": "sprint"}, headers=s["h"])).json()
        assert m["matches"] and "Sprint plan" in m["matches"][0]["text"]
    r = await api.c.post("/api/meetings", json={"topic": "x", "attendees": [a["id"]]}, headers=s["h"])
    assert r.status_code == 422


async def test_two_assignees_kickoff_then_lead_works(api):
    s = await api.signup()
    a = await api.hire(s["h"], "Priya", "Coder", tools=["write_file"])
    b = await api.hire(s["h"], "Arjun", "Tester", tools=["read_file"])
    t = await api.task(s["h"], "Build it", [a["id"], b["id"]])
    done = await api.wait_task(s["h"], t["id"])
    evs = await api.events(s["h"])
    order = [e["type"] for e in evs]
    assert order.index("meeting.ended") < order.index("task.started")
    assert done["agent_id"] == a["id"] and done["type"] == "task.done"
    meeting = (await api.c.get("/api/meetings", headers=s["h"])).json()["meetings"][0]
    assert meeting["task_id"] == t["id"] and meeting["topic"] == "Kickoff: Build it"


async def test_memory_recall_after_rehire_same_role(api):
    s = await api.signup()
    a = await api.hire(s["h"], "Priya", "Coder", tools=["write_file"])
    t = await api.task(s["h"], "Build the invoice parser", [a["id"]])
    await api.wait_task(s["h"], t["id"])
    await api.c.post(f"/api/agents/{a['id']}/fire", headers=s["h"])
    b = await api.hire(s["h"], "Ravi", "  coder ", tools=["write_file"])
    assert b["role_key"] == "coder"

    seen = {}
    gw = api.core.gateway
    orig = gw.chat

    async def spy(req):
        seen.setdefault("system", req["messages"][0]["content"])
        return await orig(req)

    gw.chat = spy
    t2 = await api.task(s["h"], "Fix the invoice parser", [b["id"]])
    await api.wait_task(s["h"], t2["id"])
    assert "MEMORY: Task 'Build the invoice parser'" in seen["system"]
    assert seen["system"].index("TOOLS:") < seen["system"].index("MEMORY:")
    m = (await api.c.get("/api/memory", params={"role": "Coder", "q": "invoice parser"}, headers=s["h"])).json()
    assert len(m["matches"]) == 2 and all("invoice" in x["text"] for x in m["matches"])
    other = (await api.c.get("/api/memory", params={"role": "Tester", "q": "invoice"}, headers=s["h"])).json()
    assert other["matches"] == []


def test_mock_embed_matches_go_gateway_pinned_vectors():
    from agentroom.runtime.gateway_client import _fnv1a64
    pinned = {  # services/gateway/internal/providers TestHashEmbedPinned
        "add two numbers": {340: -0.4472135954999579, 470: -0.4472135954999579, 521: 0.4472135954999579,
                            699: -0.4472135954999579, 713: -0.4472135954999579},
        "hello": {267: -1.0},
        "": {0: 1.0},
        "\u0ba4\u0bae\u0bbf\u0bb4\u0bcd hello": {267: -0.5773502691896258, 580: -0.5773502691896258,
                                                        748: -0.5773502691896258},
    }
    for text, nz in pinned.items():
        v = mock_embed(text)
        assert {i: x for i, x in enumerate(v) if x != 0} == nz, text
    assert _fnv1a64(b"hello") == 11831194018420276491


def test_mock_embed_properties():
    v = mock_embed("fix the invoice parser")
    assert len(v) == 768 and abs(sum(x * x for x in v) - 1) < 1e-9
    assert v == mock_embed("Fix the INVOICE parser!")
    near = cosine(v, mock_embed("the invoice parser is broken"))
    far = cosine(v, mock_embed("plan the team offsite in goa"))
    assert near > far
    assert mock_embed("")[0] == 1.0


async def test_events_since_and_limit(api):
    s = await api.signup()
    for i in range(5):
        await api.hire(s["h"], f"A{i}", floor="Engineering" if i < 3 else "Business",
                       expect=201 if i < 3 else 402)
    evs = await api.events(s["h"])
    assert [e["type"] for e in evs] == ["agent.hired"] * 3
    ids = [e["id"] for e in evs]
    assert ids == sorted(ids)
    r = (await api.c.get("/api/events", params={"since": ids[0], "limit": 1}, headers=s["h"])).json()
    assert [e["id"] for e in r["events"]] == [ids[1]] and r["last_id"] == ids[1]
    r = (await api.c.get("/api/events", params={"since": ids[-1]}, headers=s["h"])).json()
    assert r["events"] == [] and r["last_id"] == ids[-1]
    e = evs[0]
    assert set(e) == {"id", "tenant_id", "office_id", "ts", "agent_id", "type", "data"}
    assert e["ts"].endswith("Z") and e["tenant_id"] == s["org"]["id"]


async def test_relay_publish_ordered_and_failures_counted(make_api):
    from agentroom.core import Core

    received, mode = [], {"fail": False}

    def handler(request: httpx.Request):
        assert request.headers["X-Relay-Secret"] == "pub-secret"
        if mode["fail"]:
            return httpx.Response(500)
        import json
        received.extend(json.loads(request.content)["events"])
        return httpx.Response(204)

    relay = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    api = await make_api(core=lambda s: Core(s, relay_http=relay), relay_url="http://relay.test",
                         relay_publish_secret="pub-secret")
    s = await api.signup()
    for i in range(3):
        await api.hire(s["h"], f"A{i}")
    await api.core.bus.flush()
    assert [e["id"] for e in received] == sorted(e["id"] for e in received) and len(received) == 3
    mode["fail"] = True
    await api.c.post(f"/api/agents/{received[0]['agent_id']}/fire", headers=s["h"])
    await api.core.bus.flush()
    assert api.core.metrics.relay_publish_failures_total >= 1
    assert "agentroom_core_relay_publish_failures_total" in (await api.c.get("/metrics")).text
    # the core keeps working with the relay down
    assert (await api.c.get("/api/agents", headers=s["h"])).status_code == 200


async def test_in_process_subscriber(api):
    q = api.core.bus.subscribe()
    s = await api.signup()
    await api.hire(s["h"])
    ev = q.get_nowait()
    assert ev["type"] == "agent.hired"
    api.core.bus.unsubscribe(q)


# ---------------------------------------------------------------- Postgres (+pgvector) only
pg = pytest.mark.skipif(not PG_URL, reason="DATABASE_URL_TEST (postgres) not set")


@pg
async def test_postgres_schema_and_vector_recall():
    from sqlalchemy import text
    eng = db.make_engine(pg_schema_url())
    db.init_db(eng)
    with eng.connect() as conn:
        assert conn.execute(text("SELECT 1 FROM pg_extension WHERE extname='vector'")).first()
        assert conn.execute(text("SELECT 1 FROM pg_indexes WHERE indexname='ix_agent_memory_embedding_hnsw'")).first()
    mem = Memory(eng, InProcessMockGateway())
    tenant = "org_pgtest_" + os.urandom(3).hex()
    await mem.save(tenant, "coder", None, "task", "Built the invoice parser")
    await mem.save(tenant, "coder", None, "task", "Planned the team offsite")
    got = await mem.recall(tenant, "coder", "invoice parser bug")
    assert got[0]["text"] == "Built the invoice parser" and got[0]["score"] > got[1]["score"]
    with eng.begin() as conn:
        conn.execute(text("DELETE FROM agent_memory WHERE tenant_id=:t"), {"t": tenant})


@pg
async def test_postgres_full_flow(make_api):
    api = await make_api(database_url=pg_schema_url())
    s = await api.signup()
    a = await api.hire(s["h"], tools=["write_file"])
    t = await api.task(s["h"], "pg task", [a["id"]])
    assert (await api.wait_task(s["h"], t["id"]))["type"] == "task.done"
    m = (await api.c.get("/api/memory", params={"role": "Coder", "q": "pg task"}, headers=s["h"])).json()
    assert m["matches"]
