"""Full-stack check: Postgres+pgvector, Go gateway, Rust relay, Python core (serving the Next.js export)."""
import asyncio, json, os, secrets, subprocess, sys, time, httpx, websockets
import pathlib, tempfile
ROOT = os.environ.get("AGENTROOM_ROOT", str(pathlib.Path(__file__).resolve().parents[2]))
BIN = os.environ["AGENTROOM_BIN"]  # folder holding the built `gateway` and `agentroom-relay` binaries
TMP = tempfile.mkdtemp(prefix="agentroom-e2e-")
GS, RP, RJ, SK = (secrets.token_hex(16) for _ in range(4))
DB = os.environ["AGENTROOM_E2E_DB"]  # an EMPTY Postgres database with pgvector available, e.g. postgresql+psycopg://u:p@127.0.0.1:5432/agentroom_e2e
CORE = "http://127.0.0.1:8400"
results = []
def check(name, ok, detail=""):
    results.append((name, bool(ok))); print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""), flush=True)

def start(cmd, env, log, cwd=None):
    return subprocess.Popen(cmd, env={**os.environ, **env}, stdout=open(log, "w"), stderr=subprocess.STDOUT, cwd=cwd)

async def wait_http(url, t=30):
    async with httpx.AsyncClient() as c:
        for _ in range(t * 5):
            try:
                if (await c.get(url)).status_code == 200: return True
            except Exception: pass
            await asyncio.sleep(0.2)
    return False

async def main():
    procs = [start([f"{BIN}/gateway"], {"GATEWAY_SECRET": GS, "GATEWAY_LEDGER_PATH": f"{TMP}/ledger.json"}, f"{TMP}/gw.log"),
             start([f"{BIN}/agentroom-relay"], {"RELAY_PUBLISH_SECRET": RP, "RELAY_JWT_SECRET": RJ}, f"{TMP}/relay.log")]
    cenv = {"DATABASE_URL": DB, "AGENTROOM_SECRET_KEY": SK, "GATEWAY_URL": "http://127.0.0.1:8402", "GATEWAY_SECRET": GS,
            "RELAY_URL": "http://127.0.0.1:8401", "RELAY_PUBLISH_SECRET": RP, "RELAY_JWT_SECRET": RJ,
            "RELAY_PUBLIC_URL": "ws://127.0.0.1:8401/ws", "WEB_DIST": f"{ROOT}/web/out", "WORKSPACE_ROOT": f"{TMP}/ws",
            "BREAK_AFTER_IDLE_S": "3", "BREAK_LENGTH_S": "2", "AGENTROOM_ALLOW_MCP_STDIO": "1"}
    core_dir = f"{ROOT}/services/core"
    subprocess.run([sys.executable, "-m", "agentroom", "init-db"], env={**os.environ, **cenv}, cwd=core_dir, check=True)
    procs.append(start([sys.executable, "-m", "agentroom", "serve"], cenv, f"{TMP}/core.log", cwd=core_dir))
    try:
        check("gateway healthz", await wait_http("http://127.0.0.1:8402/healthz"))
        check("relay healthz", await wait_http("http://127.0.0.1:8401/healthz"))
        check("core healthz", await wait_http(f"{CORE}/healthz"))
        async with httpx.AsyncClient(base_url=CORE, timeout=30) as c:
            for p in ["/app/", "/app/office/", "/app/console/", "/app/login/"]:
                check(f"web page {p}", (await c.get(p)).status_code == 200)
            r = await c.post("/api/auth/signup", json={"email": "e2e@example.com", "password": "e2e-password-1", "org_name": "E2E Co"})
            h = {"Authorization": f"Bearer {r.json()['token']}"}
            check("signup", r.status_code in (200, 201))
            wt = (await c.post("/api/auth/ws-token", headers=h)).json()
            ws_events = []
            async def listen():
                async with websockets.connect(f"{wt['relay_url']}?token={wt['token']}&since=0") as ws:
                    async for m in ws: ws_events.append(json.loads(m))
            lt = asyncio.create_task(listen()); await asyncio.sleep(0.5)
            async def hire(name, role, floor, tools, needs=(), cap=1.0):
                r = await c.post("/api/agents", headers=h, json={"name": name, "role": role, "avatar": "dev-1", "floor": floor,
                    "llm": {"provider": "mock", "model": "mock-1"}, "tools": tools,
                    "limits": {"max_cost_usd_per_day": cap, "needs_approval_for": list(needs)}})
                assert r.status_code == 201, r.text; return r.json()
            coder = await hire("Priya", "Coder", "Engineering", ["write_file", "read_file", "run_tests"], ["run_tests"])
            tester = await hire("Arjun", "Tester", "Engineering", ["read_file", "list_files"])
            cheap = await hire("Kabir", "Analyst", "Business", ["search"], cap=0.00001)
            r = await c.post("/api/agents", headers=h, json={"name": "X", "role": "Y", "avatar": "dev-1", "floor": "Business",
                    "llm": {"provider": "mock", "model": "m"}, "tools": [], "limits": {"max_cost_usd_per_day": 1, "needs_approval_for": []}})
            check("solo plan blocks a 4th agent (402)", r.status_code == 402, r.status_code)
            r = await c.post("/api/tasks", headers=h, json={"title": "Write add() and test it", "description": "hello.py", "assignees": [coder["id"], tester["id"]]})
            task = r.json()
            ap = None
            for _ in range(150):
                aps = (await c.get("/api/approvals?status=pending", headers=h)).json()
                aps = aps.get("approvals", aps) if isinstance(aps, dict) else aps
                if aps: ap = aps[0]; break
                await asyncio.sleep(0.2)
            check("run_tests blocked for approval", ap is not None and ap["tool"] == "run_tests")
            st = (await c.get(f"/api/agents/{coder['id']}", headers=h)).json()
            check("coder state is blocked", st.get("status") == "blocked", st.get("status"))
            await c.post(f"/api/approvals/{ap['id']}", headers=h, json={"decision": "approve"})
            done = None
            for _ in range(200):
                t = (await c.get(f"/api/tasks/{task['id']}", headers=h)).json()
                if t.get("status") in ("done", "failed"): done = t; break
                await asyncio.sleep(0.2)
            check("task done after approval", done and done["status"] == "done", done and done.get("status"))
            r = await c.post("/api/tasks", headers=h, json={"title": "Research", "description": "x", "assignees": [cheap["id"]]})
            await asyncio.sleep(3)
            evs = (await c.get("/api/events?since=0&limit=1000", headers=h)).json()["events"]
            types = {e["type"] for e in evs}
            check("cost cap refusal from Go gateway", any(e["type"] == "llm.refused" and e["data"].get("reason") == "cost_cap" for e in evs))
            check("meeting with written summary", "meeting.ended" in types and any(e["type"] == "meeting.ended" and e["data"].get("summary") for e in evs))
            check("llm.call metered by gateway", any(e["type"] == "llm.call" and e["data"].get("cost_usd", 0) > 0 for e in evs))
            mem = (await c.get("/api/memory?role=Coder&q=add numbers", headers=h)).json()
            mem = mem.get("memories", mem) if isinstance(mem, dict) else mem
            check("pgvector memory recall for role Coder", len(mem) > 0, f"{len(mem)} hits")
            await asyncio.sleep(5)  # breaks
            evs = (await c.get("/api/events?since=0&limit=1000", headers=h)).json()["events"]
            check("idle agent took a break", any(e["type"] == "agent.state" and e["data"].get("to") == "on_break" for e in evs))
            # fire with a connector: needs pro
            await c.post("/api/org/plan", headers=h, json={"plan": "pro"})
            r = await c.post("/api/catalog/connectors", headers=h, json={"name": "github", "kind": "github", "token": "ghp_FAKE_TOKEN_FOR_TEST"})
            check("connector stored (pro)", r.status_code == 201, r.status_code)
            r = await c.patch(f"/api/agents/{tester['id']}", headers=h, json={"connectors": ["github"]})
            r = await c.post(f"/api/agents/{tester['id']}/fire", headers=h, json={"reason": "e2e"})
            check("fire", r.status_code == 200, r.status_code)
            raw = json.dumps((await c.get("/api/catalog/connectors", headers=h)).json())
            check("connector token never returned", "ghp_FAKE" not in raw)
            await asyncio.sleep(2)
            evs = (await c.get("/api/events?since=0&limit=1000", headers=h)).json()["events"]
            fe = [e for e in evs if e["type"] == "agent.fired"]
            check("agent.fired lists revoked connector", fe and "github" in fe[0]["data"].get("revoked_connectors", []))
            # tenant isolation
            r2 = await c.post("/api/auth/signup", json={"email": "other@example.com", "password": "other-password-1", "org_name": "Other"})
            h2 = {"Authorization": f"Bearer {r2.json()['token']}"}
            check("other org can't read agent (404)", (await c.get(f"/api/agents/{coder['id']}", headers=h2)).status_code == 404)
            check("other org sees no events of E2E Co", all(e["tenant_id"] != evs[0]["tenant_id"] for e in (await c.get("/api/events?since=0", headers=h2)).json()["events"]))
            # ---- v1.1: 3D frontend, overview, stats, filters, MCP, meetings, invites, workspace
            html = (await c.get("/app/")).text
            check("new 3D frontend served at /app/", "AgentRoom" in html and "/app/_next/" in html)
            ov = (await c.get("/api/overview", headers=h)).json()
            agents_now = (await c.get("/api/agents", headers=h)).json()
            agents_now = agents_now.get("agents", agents_now) if isinstance(agents_now, dict) else agents_now
            live = [a for a in agents_now if a["status"] != "fired"]
            check("overview counts match agents", ov["agents"]["total"] == len(live), f'{ov["agents"]["total"]} vs {len(live)}')
            check("overview health sees gateway and relay", ov["health"]["gateway"] is True and ov["health"]["relay"] is True, ov["health"])
            check("overview spend and done today > 0", ov["spend_today_usd"] > 0 and ov["tasks"]["done_today"] >= 1 and sum(ov["done_by_hour"]) >= 1)
            cs = next(a for a in agents_now if a["id"] == coder["id"])
            check("agent stats from gateway usage", cs["tasks_done"] >= 1 and cs["calls_today"] > 0 and cs["spent_today_usd"] > 0, {k: cs[k] for k in ("tasks_done", "calls_today", "spent_today_usd")})
            fe2 = (await c.get(f"/api/events?since=0&limit=1000&agent_id={coder['id']}", headers=h)).json()["events"]
            check("events filter by agent", fe2 and all(e["agent_id"] == coder["id"] for e in fe2))
            ws = (await c.get(f"/api/agents/{coder['id']}/workspace", headers=h)).json()
            check("workspace lists hello.py", any(f["path"] == "hello.py" for f in ws["files"]))
            fc = (await c.get(f"/api/agents/{coder['id']}/workspace/file?path=hello.py", headers=h)).json()
            check("workspace file readable", "def add" in fc.get("content", ""))
            check("workspace path escape blocked", (await c.get(f"/api/agents/{coder['id']}/workspace/file?path=../../etc/passwd", headers=h)).status_code == 404)
            notes_cmd = [sys.executable, f"{ROOT}/services/mcp/notes_server.py"]
            r = await c.post("/api/catalog/tools", headers=h, json={"name": "notes", "kind": "mcp_stdio", "command": notes_cmd})
            check("register notes MCP server", r.status_code == 201, r.status_code)
            scribe = await hire("Tara", "Scribe", "AI Lab", ["notes"])
            r = await c.post("/api/tasks", headers=h, json={"title": "Write a note", "description": "x", "assignees": [scribe["id"]]})
            st2 = None
            for _ in range(150):
                st2 = (await c.get(f"/api/tasks/{r.json()['id']}", headers=h)).json()
                if st2.get("status") in ("done", "failed"): break
                await asyncio.sleep(0.2)
            check("agent task using MCP tool finishes", st2 and st2.get("status") == "done", st2 and st2.get("status"))
            evs3 = (await c.get(f"/api/events?since=0&limit=1000&agent_id={scribe['id']}", headers=h)).json()["events"]
            check("real MCP tool call via stdio (notes.*) ok", any(e["type"] == "tool.result" and str(e["data"].get("tool", "")).startswith("notes.") and e["data"].get("ok") for e in evs3))
            r = await c.post("/api/meetings", headers=h, json={"topic": "Plan the week", "attendees": [coder["id"], scribe["id"]], "create_tasks": True})
            check("start meeting with create_tasks", r.status_code == 201, r.status_code)
            me_ev = None
            for _ in range(150):
                evs4 = (await c.get("/api/events?since=0&limit=2000&type=meeting.ended", headers=h)).json()["events"]
                me_ev = next((e for e in evs4 if e["data"].get("action_items") and len(e["data"]["action_items"]) == 2), None)
                if me_ev: break
                await asyncio.sleep(0.2)
            check("meeting summary + 2 action items + transcript", me_ev is not None and me_ev["data"].get("summary") and len(me_ev["data"].get("transcript", [])) == 2)
            await asyncio.sleep(1)
            tl = (await c.get("/api/tasks", headers=h)).json(); tl = tl.get("tasks", tl) if isinstance(tl, dict) else tl
            check("action items became tasks", sum(1 for t in tl if t["title"].startswith("Plan the week:")) == 2)
            inv = (await c.post("/api/org/invites", headers=h, json={"email": "mate@example.com"})).json()
            r3 = await c.post("/api/auth/signup", json={"email": "mate@example.com", "password": "mate-password-1", "org_name": "ignored", "invite_code": inv["invite_code"]})
            hm = {"Authorization": f"Bearer {r3.json()['token']}"}
            me3 = (await c.get("/api/me", headers=hm)).json()
            check("invite joins org as member", me3["user"]["role"] == "member" and me3["org"]["id"] == ov_org if (ov_org := (await c.get("/api/me", headers=h)).json()["org"]["id"]) else False)
            check("member can't fire (403)", (await c.post(f"/api/agents/{scribe['id']}/fire", headers=hm, json={"reason": "x"})).status_code == 403)
            check("member sees same agents", len(((await c.get("/api/agents", headers=hm)).json())) > 0)
            check("invite code single use", (await c.post("/api/auth/signup", json={"email": "mate@example.com", "password": "mate-password-1", "org_name": "x", "invite_code": inv["invite_code"]})).status_code in (400, 409))
            evs = (await c.get("/api/events?since=0&limit=5000", headers=h)).json()["events"]
            await asyncio.sleep(1.5)
            lt.cancel()
            db_ids = [e["id"] for e in evs]; ws_ids = [e["id"] for e in ws_events if "id" in e]
            missing = sorted(set(db_ids) - set(ws_ids))
            check("relay WS delivered every DB event, in order, no dupes", not missing and ws_ids == sorted(ws_ids) and len(ws_ids) == len(set(ws_ids)),
                  f"db {len(db_ids)} ws {len(ws_ids)} missing {missing[:5]}")
            check("relay only sent own tenant", all(e.get("tenant_id") == evs[0]["tenant_id"] for e in ws_events if "id" in e))
            m = (await c.get("/metrics")).text
            check("core metrics", "agentroom_core_events_total" in m)
            async with httpx.AsyncClient() as g:
                check("gateway metrics", "agentroom_gateway_calls_total" in (await g.get("http://127.0.0.1:8402/metrics")).text)
                check("relay metrics", "agentroom_relay_events_total" in (await g.get("http://127.0.0.1:8401/metrics")).text)
            json.dump(evs, open(f"{TMP}/events-e2e.json", "w"))
            logs = "".join(open(f).read() for f in [f"{TMP}/gw.log", f"{TMP}/relay.log", f"{TMP}/core.log"])
            check("no secrets in any service log", not any(s in logs for s in (GS, RP, RJ, SK, "ghp_FAKE", "e2e-password-1")))
    finally:
        for p in procs: p.terminate()
        for p in procs: p.wait(10)
    print(f"\n{sum(o for _, o in results)}/{len(results)} checks passed")
    if os.environ.get("E2E_RESULTS"): json.dump([{"name": n, "ok": o} for n, o in results], open(os.environ["E2E_RESULTS"], "w"))
    if not all(o for _, o in results): sys.exit(1)

asyncio.run(main())
