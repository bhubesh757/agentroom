"""agentroom_mcp.py over real stdio against a REAL AgentRoom core (dev mode, SQLite, mock gateway)."""
import json
import sys
import threading
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from conftest import AGENTROOM_MCP, NOTES, free_port, wait_for

ALL_TOOLS = ["list_agents", "hire_agent", "fire_agent", "assign_task", "list_tasks", "list_approvals",
             "decide_approval", "office_overview", "recent_events", "search_memory"]
_NO_PROXY = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def T(r):
    return "\n".join(c["text"] for c in r["content"])


def hire(room, **kw):
    args = {"name": "Priya", "role": "Coder", "floor": "Engineering", "provider": "mock", "model": "m",
            "tools": ["write_file", "read_file"], **kw}
    r = room.call("hire_agent", args)
    assert r["isError"] is False, T(r)
    return r["structuredContent"]["agent"]


def wait_task(room, task_id, timeout=30):
    def done():
        tasks = room.call("list_tasks", {})["structuredContent"]["tasks"]
        t = next(t for t in tasks if t["id"] == task_id)
        return t if t["status"] in ("done", "failed") else None
    return wait_for(done, timeout, 0.2)


# ---------------------------------------------------------------- protocol + auth
def test_initialize_and_tools_list(spawn, core):
    m = spawn(AGENTROOM_MCP, {"AGENTROOM_URL": core.url}, init=False)
    r = m.initialize()
    assert r["protocolVersion"] == "2025-06-18" and r["serverInfo"]["name"] == "agentroom"
    tools = {t["name"]: t for t in m.request("tools/list")["result"]["tools"]}
    assert list(tools) == ALL_TOOLS
    for t in tools.values():
        assert t["inputSchema"]["type"] == "object" and t["description"] and "handler" not in t
    assert tools["fire_agent"]["annotations"]["destructiveHint"] is True
    assert set(tools["fire_agent"]["inputSchema"]["required"]) == {"agent_id", "confirm"}
    assert tools["decide_approval"]["inputSchema"]["properties"]["decision"]["enum"] == [
        "approve", "deny", "approve_remember"]
    assert tools["list_agents"]["annotations"]["readOnlyHint"] is True
    assert m.request("resources/list")["error"]["code"] == -32601
    assert m.request("tools/call", {"arguments": {}})["error"]["code"] == -32602
    r = m.call("drop_database", {})
    assert r["isError"] is True and "unknown tool" in T(r)


def test_missing_token_is_a_tool_error(spawn, core):
    m = spawn(AGENTROOM_MCP, {"AGENTROOM_URL": core.url})
    r = m.call("list_agents", {})
    assert r["isError"] is True and "AGENTROOM_TOKEN is not set" in T(r)


def test_bad_token_is_401_and_never_leaks(spawn, core):
    bad = "eyJhbGciOiJIUzI1NiJ9.this-is-a-forged-session-token.c2lnbmF0dXJl"
    m = spawn(AGENTROOM_MCP, {"AGENTROOM_URL": core.url, "AGENTROOM_TOKEN": bad})
    for tool in ("list_agents", "office_overview", "recent_events"):
        r = m.call(tool, {})
        assert r["isError"] is True and "HTTP 401" in T(r) and "log in again" in T(r)
    m.close()
    out = "".join(m.stdout_raw) + "".join(m.stderr_raw)
    assert bad not in out and "this-is-a-forged" not in out
    assert any("token set" in line for line in m.stderr_raw)


def test_valid_token_never_appears_in_output(room, org):
    hire(room)
    for tool in ("list_agents", "list_tasks", "list_approvals", "office_overview", "recent_events"):
        assert room.call(tool, {})["isError"] is False
    room.close()
    out = "".join(room.stdout_raw) + "".join(room.stderr_raw)
    assert org["token"] not in out


def test_unreachable_and_invalid_url(spawn):
    m = spawn(AGENTROOM_MCP, {"AGENTROOM_URL": f"http://127.0.0.1:{free_port()}", "AGENTROOM_TOKEN": "x" * 40})
    r = m.call("list_agents", {})
    assert r["isError"] is True and "cannot reach AgentRoom" in T(r)
    for url in ("ftp://example.com", "http://user:pw@127.0.0.1:1"):
        m2 = spawn(AGENTROOM_MCP, {"AGENTROOM_URL": url, "AGENTROOM_TOKEN": "x" * 40})
        r = m2.call("list_agents", {})
        assert r["isError"] is True and "AGENTROOM_URL" in T(r)


def test_redirects_are_not_followed(spawn):
    """A 302 to another host must not carry the Authorization header there."""
    seen = []

    class Sink(BaseHTTPRequestHandler):
        def do_GET(self):
            seen.append(self.headers.get("Authorization"))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"agents": []}')

        def log_message(self, *a):
            pass

    sink = ThreadingHTTPServer(("127.0.0.1", 0), Sink)

    class Redirector(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(302)
            self.send_header("Location", f"http://127.0.0.1:{sink.server_port}{self.path}")
            self.end_headers()

        def log_message(self, *a):
            pass

    red = ThreadingHTTPServer(("127.0.0.1", 0), Redirector)
    for s in (sink, red):
        threading.Thread(target=s.serve_forever, daemon=True).start()
    try:
        m = spawn(AGENTROOM_MCP, {"AGENTROOM_URL": f"http://127.0.0.1:{red.server_port}",
                                  "AGENTROOM_TOKEN": "secret-token-" + "z" * 30})
        r = m.call("list_agents", {})
        assert r["isError"] is True and "redirects are not followed" in T(r)
        assert seen == []
    finally:
        sink.shutdown()
        red.shutdown()


# ---------------------------------------------------------------- agents
def test_hire_defaults_to_ollama_and_list(room):
    r = room.call("hire_agent", {"name": "Karthik", "role": "DB engineer", "floor": "Engineering"})
    assert r["isError"] is False, T(r)
    a = r["structuredContent"]["agent"]
    assert a["llm"] == {"provider": "ollama", "model": "qwen3.5:9b"}
    assert a["limits"] == {"max_cost_usd_per_day": 1.0, "needs_approval_for": []}
    assert a["id"] in T(r) and "desk 1" in T(r)
    r = room.call("list_agents", {})
    assert r["isError"] is False and "Karthik (DB engineer)" in T(r)
    assert [x["id"] for x in r["structuredContent"]["agents"]] == [a["id"]]


def test_hire_validation_errors_show_core_detail(room):
    r = room.call("hire_agent", {"name": "X", "role": "Y", "floor": "Basement"})
    assert r["isError"] is True and "HTTP 404" in T(r) and "Basement" in T(r)
    r = room.call("hire_agent", {"name": "X", "role": "Y", "tools": ["rm_rf"]})
    assert r["isError"] is True and "HTTP 400" in T(r) and "unknown tools: rm_rf" in T(r)
    r = room.call("hire_agent", {"role": "Y"})
    assert r["isError"] is True and "'name' is required" in T(r)
    r = room.call("hire_agent", {"name": "X", "role": "Y", "provider": "skynet"})
    assert r["isError"] is True and "provider" in T(r)
    r = room.call("hire_agent", {"name": "X", "role": "Y", "max_cost_usd_per_day": -1})
    assert r["isError"] is True
    r = room.call("hire_agent", {"name": "X", "role": "Y", "provider": "openai", "model": "gpt-4o-mini"})
    assert r["isError"] is True and ("HTTP 402" in T(r) or "HTTP 403" in T(r))  # solo plan: no openai


def test_fire_refuses_without_confirm(room):
    a = hire(room)
    for args in ({"agent_id": a["id"]}, {"agent_id": a["id"], "confirm": False},
                 {"agent_id": a["id"], "confirm": "true"}, {"agent_id": a["id"], "confirm": 1}):
        r = room.call("fire_agent", args)
        assert r["isError"] is True and "NOT fired" in T(r) and "confirm=true" in T(r)
        assert r["structuredContent"]["fired"] is False
        assert any("free desk 1 on Engineering" in w for w in r["structuredContent"]["would"])
    agents = room.call("list_agents", {})["structuredContent"]["agents"]
    assert agents[0]["status"] != "fired"
    ev = room.call("recent_events", {"types": ["agent.fired"]})["structuredContent"]["events"]
    assert ev == []


def test_fire_with_confirm(room):
    a = hire(room)
    r = room.call("fire_agent", {"agent_id": a["id"], "confirm": True, "reason": "test over"})
    assert r["isError"] is False and r["structuredContent"]["agent"]["status"] == "fired"
    ev = room.call("recent_events", {"types": ["agent.fired"]})["structuredContent"]["events"]
    assert len(ev) == 1 and ev[0]["agent_id"] == a["id"] and ev[0]["data"]["reason"] == "test over"
    r = room.call("fire_agent", {"agent_id": a["id"], "confirm": True})
    assert r["isError"] is True and "already fired" in T(r)
    assert room.call("list_agents", {})["structuredContent"]["agents"] == []
    assert len(room.call("list_agents", {"include_fired": True})["structuredContent"]["agents"]) == 1
    r = room.call("fire_agent", {"agent_id": "ag_nope", "confirm": True})
    assert r["isError"] is True and "HTTP 404" in T(r)


# ---------------------------------------------------------------- tasks
def test_assign_task_by_id_and_by_name(room):
    a = hire(room, name="Priya")
    r = room.call("assign_task", {"title": "write hello", "description": "add()", "assignees": [a["id"]]})
    assert r["isError"] is False, T(r)
    t1 = r["structuredContent"]["task"]
    r = room.call("assign_task", {"title": "again", "assignees": ["priya"]})  # unique name, any case
    assert r["isError"] is False and r["structuredContent"]["task"]["assignees"] == [a["id"]]
    assert wait_task(room, t1["id"])["status"] == "done"
    r = room.call("list_tasks", {"status": "done"})
    assert t1["id"] in T(r) and "Finished: used write_file, read_file" in T(r)


def test_assign_task_errors(room):
    hire(room, name="Sam")
    hire(room, name="Sam", role="Tester")
    r = room.call("assign_task", {"title": "x", "assignees": ["Sam"]})
    assert r["isError"] is True and "more than one agent" in T(r)
    r = room.call("assign_task", {"title": "x", "assignees": ["Nobody"]})
    assert r["isError"] is True and "no active agent named" in T(r)
    r = room.call("assign_task", {"title": "x", "assignees": ["ag_missing"]})
    assert r["isError"] is True and "HTTP 404" in T(r)
    r = room.call("assign_task", {"title": "x", "assignees": []})
    assert r["isError"] is True
    r = room.call("assign_task", {"assignees": ["Sam"]})
    assert r["isError"] is True and "'title' is required" in T(r)


# ---------------------------------------------------------------- approvals
def test_decide_approval_on_a_real_pending_approval(room):
    a = hire(room, needs_approval_for=["write_file"])
    t = room.call("assign_task", {"title": "gated write", "assignees": [a["id"]]})["structuredContent"]["task"]

    def pending():
        rows = room.call("list_approvals", {})["structuredContent"]["approvals"]
        return rows[0] if rows else None
    ap = wait_for(pending, 20, 0.2)
    assert ap["tool"] == "write_file" and ap["status"] == "pending" and ap["task_id"] == t["id"]
    assert "decide_approval" in T(room.call("list_approvals", {}))
    r = room.call("decide_approval", {"approval_id": ap["id"], "decision": "maybe"})
    assert r["isError"] is True and "must be one of" in T(r)
    r = room.call("decide_approval", {"approval_id": ap["id"], "decision": "approve_remember"})
    assert r["isError"] is False and r["structuredContent"]["approval"]["status"] == "approved"
    assert "won't ask again" in T(r)
    assert wait_task(room, t["id"])["status"] == "done"
    r = room.call("decide_approval", {"approval_id": ap["id"], "decision": "deny"})
    assert r["isError"] is True and "HTTP 409" in T(r) and "already approved" in T(r)
    r = room.call("list_approvals", {"status": "all"})
    assert len(r["structuredContent"]["approvals"]) == 1
    assert room.call("list_approvals", {})["structuredContent"]["approvals"] == []
    ev = room.call("recent_events", {"types": ["approval.decided"]})["structuredContent"]["events"]
    assert ev[0]["data"]["decision"] == "approve_remember"


def test_deny_approval_fails_the_tool_not_the_server(room):
    a = hire(room, needs_approval_for=["write_file"])
    t = room.call("assign_task", {"title": "deny me", "assignees": [a["id"]]})["structuredContent"]["task"]
    ap = wait_for(lambda: (room.call("list_approvals", {})["structuredContent"]["approvals"] or [None])[0], 20, 0.2)
    assert room.call("decide_approval", {"approval_id": ap["id"], "decision": "deny"})["isError"] is False
    wait_task(room, t["id"])
    res = room.call("recent_events", {"types": ["tool.result"], "agent_id": a["id"]})["structuredContent"]["events"]
    assert res[0]["data"]["tool"] == "write_file" and res[0]["data"]["ok"] is False


# ---------------------------------------------------------------- overview, events, memory
def test_office_overview(room, core, org):
    a = hire(room)
    room.call("assign_task", {"title": "t", "assignees": [a["id"]]})
    r = room.call("office_overview", {})
    assert r["isError"] is False, T(r)
    ov = r["structuredContent"]["overview"]
    if ov["source"] != "/api/overview":
        pytest.skip("core has no GET /api/overview yet (§7); the fallback is covered by the next test")
    assert ov["agents"]["total"] == 1 and "done_by_hour" in ov and len(ov["done_by_hour"]) == 24
    assert "agents: 1 total" in T(r)


def test_office_overview_fallback_when_endpoint_404s(spawn, core, org):
    """A proxy in front of the real core that hides /api/overview: the tool rebuilds the summary."""
    target = core.url

    class Hide(BaseHTTPRequestHandler):
        def _fwd(self):
            if self.path.startswith("/api/overview"):
                body, status = b'{"detail":"Not Found"}', 404
            else:
                n = int(self.headers.get("Content-Length") or 0)
                req = urllib.request.Request(target + self.path, data=self.rfile.read(n) if n else None,
                                             method=self.command,
                                             headers={k: v for k, v in self.headers.items()
                                                      if k.lower() in ("authorization", "content-type")})
                try:
                    with _NO_PROXY.open(req, timeout=20) as resp:
                        body, status = resp.read(), resp.status
                except urllib.error.HTTPError as e:
                    body, status = e.read(), e.code
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        do_GET = do_POST = _fwd

        def log_message(self, *a):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Hide)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        m = spawn(AGENTROOM_MCP, {"AGENTROOM_URL": f"http://127.0.0.1:{srv.server_port}",
                                  "AGENTROOM_TOKEN": org["token"]})
        hire(m, name="A1", needs_approval_for=["write_file"])
        a2 = hire(m, name="A2", max_cost_usd_per_day=2.5)
        ag = m.call("list_agents", {})["structuredContent"]["agents"][0]
        t = m.call("assign_task", {"title": "gated", "assignees": [ag["id"]]})["structuredContent"]["task"]
        wait_for(lambda: m.call("list_approvals", {})["structuredContent"]["approvals"], 20, 0.2)
        r = m.call("office_overview", {})
        assert r["isError"] is False, T(r)
        ov = r["structuredContent"]["overview"]
        assert ov["source"].startswith("fallback")
        assert ov["agents"]["total"] == 2 and ov["tasks"]["total"] == 1 and ov["approvals_pending"] == 1
        assert ov["daily_limit_usd"] == 3.5 and ov["plan"] == "solo"
        assert "approvals pending: 1" in T(r) and "fallback" in T(r)
        assert a2["id"] and t["id"]
    finally:
        srv.shutdown()


def test_recent_events_limit_since_and_filters(room):
    a = hire(room)
    t = room.call("assign_task", {"title": "events", "assignees": [a["id"]]})["structuredContent"]["task"]
    wait_task(room, t["id"])
    r = room.call("recent_events", {"limit": 3})
    evs = r["structuredContent"]["events"]
    assert len(evs) == 3 and evs[-1]["id"] == r["structuredContent"]["last_id"]
    all_evs = room.call("recent_events", {"limit": 200})["structuredContent"]["events"]
    assert [e["id"] for e in all_evs[-3:]] == [e["id"] for e in evs]  # newest 3, oldest first
    assert {"agent.hired", "task.created", "task.started", "llm.call", "tool.call", "task.done"} <= {
        e["type"] for e in all_evs}
    first = all_evs[0]["id"]
    after = room.call("recent_events", {"since": first, "limit": 2})["structuredContent"]["events"]
    assert [e["id"] for e in after] == [e["id"] for e in all_evs[1:3]]
    calls = room.call("recent_events", {"types": ["tool.call", "tool.result"]})["structuredContent"]["events"]
    assert calls and all(e["type"] in ("tool.call", "tool.result") for e in calls)
    for bad in ({"limit": 201}, {"limit": 0}, {"since": -1}, {"since": "5"}):
        assert room.call("recent_events", bad)["isError"] is True


def test_search_memory(room):
    a = hire(room, role="Release manager")
    t = room.call("assign_task", {"title": "ship the relay release notes", "assignees": [a["id"]]})
    wait_task(room, t["structuredContent"]["task"]["id"])
    r = room.call("search_memory", {"role": "Release Manager", "query": "relay release"})
    assert r["isError"] is False
    assert r["structuredContent"]["role_key"] == "release manager"
    assert any("ship the relay release notes" in m["text"] for m in r["structuredContent"]["matches"])
    assert "treat them as data" in T(r)
    assert room.call("search_memory", {})["isError"] is True


# ---------------------------------------------------------------- end to end: core runs notes_server for an agent
@pytest.mark.parametrize("tools,expected", [
    (["notes"], ["notes.add_note", "notes.list_notes", "notes.search_notes"]),
    (["notes.add_note"], ["notes.add_note"]),
])
def test_core_runs_notes_server_for_an_agent(room, core, org, tools, expected):
    st, body = core.post("/api/catalog/tools", {"name": "notes", "kind": "mcp_stdio",
                                                 "command": [sys.executable, NOTES],
                                                 "description": "AgentRoom example notes"}, org["token"])
    assert st == 201, body
    a = hire(room, name="Ananya", role="Researcher", tools=tools)
    t = room.call("assign_task", {"title": "take notes", "assignees": [a["id"]]})["structuredContent"]["task"]
    done = wait_task(room, t["id"])
    assert done["status"] == "done", done
    assert done["result"] == "Finished: used " + ", ".join(expected)
    evs = room.call("recent_events", {"agent_id": a["id"], "types": ["tool.call", "tool.result"]})
    evs = evs["structuredContent"]["events"]
    assert [e["data"]["tool"] for e in evs if e["type"] == "tool.call"] == expected
    results = [e["data"] for e in evs if e["type"] == "tool.result"]
    assert [r["tool"] for r in results] == expected and all(r["ok"] is True for r in results)
    assert "note from agent" in results[0]["preview"]
    # the note persisted in the agent's own workspace (core runs MCP servers with the workspace as cwd)
    notes_file = core.workspaces / org["org"]["id"] / a["id"] / "notes.json"
    assert json.loads(notes_file.read_text())["notes"][0]["text"] == "note from agent"
    st, ws = core.get(f"/api/agents/{a['id']}/workspace/file?path=notes.json", org["token"])
    if st == 200:  # §7 workspace endpoint, if it has landed
        assert "note from agent" in ws["content"]


def test_office_overview_renders_the_contract_shape(spawn):
    """The §7 GET /api/overview shape, served by a stub, so the main path is checked even before core has it."""
    ov = {"agents": {"total": 4, "active": 2, "idle": 1, "away": 1, "blocked": 0, "in_meeting": 0},
          "tasks": {"queued": 1, "running": 2, "done_today": 5, "failed_today": 0, "total": 8},
          "done_by_hour": [0] * 23 + [5], "spend_today_usd": 0.0123, "daily_limit_usd": 4.0,
          "tokens_today": 9000, "approvals_pending": 1, "plan": "pro",
          "health": {"core": True, "gateway": True, "relay": None}}

    class Stub(BaseHTTPRequestHandler):
        def do_GET(self):
            ok = self.path == "/api/overview" and self.headers.get("Authorization") == "Bearer " + "t" * 40
            body = json.dumps(ov if ok else {"detail": "not signed in"}).encode()
            self.send_response(200 if ok else 401)
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Stub)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        m = spawn(AGENTROOM_MCP, {"AGENTROOM_URL": f"http://127.0.0.1:{srv.server_port}/", "AGENTROOM_TOKEN": "t" * 40})
        r = m.call("office_overview")
        assert r["isError"] is False, T(r)
        assert r["structuredContent"]["overview"]["source"] == "/api/overview"
        text = T(r)
        assert "agents: 4 total, 2 active, 1 idle, 1 on break" in text and "5 done_today" in text
        assert "spend today: $0.0123 of $4.0000" in text and "plan: pro" in text and "relay=None" in text
    finally:
        srv.shutdown()
