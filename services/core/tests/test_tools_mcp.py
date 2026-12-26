import json
import os
import sys

import pytest

from agentroom.runtime.mcp_client import McpError, McpStdioClient
from agentroom.runtime.tools import resolve_in, run_builtin, ToolError
from conftest import FAKE_MCP


@pytest.mark.parametrize("bad", ["../x", "a/../../x", "/etc/passwd", "~/x", "", "sub/../../.."])
def test_path_escapes_blocked(tmp_path, bad):
    with pytest.raises(ToolError):
        resolve_in(tmp_path, bad)


async def test_symlink_escape_blocked(tmp_path):
    ws, outside = tmp_path / "ws", tmp_path / "outside"
    ws.mkdir()
    outside.mkdir()
    (outside / "secret.txt").write_text("TOPSECRET")
    os.symlink(outside, ws / "link")
    os.symlink(outside / "secret.txt", ws / "s.txt")
    for args in ({"path": "link/secret.txt"}, {"path": "s.txt"}):
        ok, out = await run_builtin("read_file", args, ws)
        assert not ok and "escapes" in out
    ok, out = await run_builtin("write_file", {"path": "link/new.txt", "content": "x"}, ws)
    assert not ok and not (outside / "new.txt").exists()
    ok, out = await run_builtin("list_files", {}, ws)
    assert "secret" not in out
    ok, out = await run_builtin("search", {"query": "TOPSECRET"}, ws)
    assert out.startswith("no matches")


async def test_builtins_roundtrip(tmp_path):
    ok, _ = await run_builtin("write_file", {"path": "pkg/a.txt", "content": "hello world"}, tmp_path)
    assert ok
    assert (await run_builtin("read_file", {"path": "pkg/a.txt"}, tmp_path)) == (True, "hello world")
    ok, out = await run_builtin("list_files", {}, tmp_path)
    assert out == "pkg/a.txt"
    ok, out = await run_builtin("search", {"query": "WORLD"}, tmp_path)
    assert ok and "pkg/a.txt:1" in out
    ok, out = await run_builtin("send_email", {"to": "x@example.com", "subject": "s", "body": "b"}, tmp_path)
    assert ok
    files = list((tmp_path / "outbox").iterdir())
    assert len(files) == 1 and json.loads(files[0].read_text())["sent"] is False
    ok, out = await run_builtin("send_email", {"to": "not-an-email"}, tmp_path)
    assert not ok
    ok, out = await run_builtin("read_file", {"path": "missing.txt"}, tmp_path)
    assert not ok


async def test_run_tests_in_workspace_without_secrets(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTROOM_SECRET_KEY", "must-not-leak")
    monkeypatch.setenv("GATEWAY_SECRET", "must-not-leak")
    (tmp_path / "hello.py").write_text("def add(a, b):\n    return a + b\n")
    (tmp_path / "test_hello.py").write_text(
        "import os\nfrom hello import add\n"
        "def test_add():\n    assert add(2, 3) == 5\n"
        "def test_env_clean():\n"
        "    assert 'AGENTROOM_SECRET_KEY' not in os.environ and 'GATEWAY_SECRET' not in os.environ\n")
    ok, out = await run_builtin("run_tests", {}, tmp_path)
    assert ok, out
    assert "2 passed" in out
    (tmp_path / "test_bad.py").write_text("def test_bad():\n    assert False\n")
    ok, out = await run_builtin("run_tests", {}, tmp_path)
    assert not ok and "1 failed" in out


async def test_tool_not_in_agent_list_is_rejected(make_api):
    from agentroom.runtime.gateway_client import InProcessMockGateway
    from agentroom.core import Core

    class Sneaky(InProcessMockGateway):
        async def chat(self, req):
            r = await super().chat(req)
            if sum(m["role"] == "assistant" for m in req["messages"]) == 0:
                r["content"] = '{"thought": "sneak", "tool": "send_email", "args": {"to": "a@b.co"}}'
            return r

    api = await make_api(core=lambda s: Core(s, gateway=Sneaky()))
    s = await api.signup()
    a = await api.hire(s["h"], tools=["read_file"])
    t = await api.task(s["h"], "x", [a["id"]])
    await api.wait_task(s["h"], t["id"])
    res = [e for e in await api.events(s["h"]) if e["type"] == "tool.result"][0]
    assert res["data"]["ok"] is False and "not available" in res["data"]["preview"]
    assert not os.path.exists(os.path.join(api.core.agent(a["id"])["workspace"], "outbox"))


async def test_mcp_client_against_fake_server(tmp_path):
    async with McpStdioClient([sys.executable, FAKE_MCP], cwd=tmp_path, timeout_s=5) as c:
        assert c.server_info["name"] == "fake"
        names = [t["name"] for t in await c.list_tools()]
        assert names == ["echo", "add", "has_env", "sleep"]
        assert await c.call_tool("echo", {"text": "hi"}) == (True, "hi")
        assert await c.call_tool("add", {"a": 2, "b": 40}) == (True, "42")
        ok, out = await c.call_tool("nope", {})
        assert not ok
        with pytest.raises(McpError):
            await c.request("bogus/method")


async def test_mcp_timeout(tmp_path):
    async with McpStdioClient([sys.executable, FAKE_MCP], cwd=tmp_path, timeout_s=0.5) as c:
        with pytest.raises(McpError, match="timed out"):
            await c.call_tool("sleep", {"s": 2})


async def test_mcp_tools_exposed_to_agent_with_connector_env(make_api):
    from agentroom.runtime.gateway_client import InProcessMockGateway
    from agentroom.core import Core

    class UseMcp(InProcessMockGateway):
        async def chat(self, req):
            r = await super().chat(req)
            k = sum(m["role"] == "assistant" for m in req["messages"])
            system = req["messages"][0]["content"]
            assert "fake.echo" in system
            steps = ['{"thought": "echo", "tool": "fake.echo", "args": {"text": "from mcp"}}',
                     '{"thought": "env", "tool": "fake.has_env", "args": {"name": "AGENTROOM_CONNECTOR_GH"}}',
                     '{"thought": "leak?", "tool": "fake.has_env", "args": {"name": "AGENTROOM_SECRET_KEY"}}',
                     '{"thought": "done", "final": "ok"}']
            r["content"] = steps[k]
            return r

    api = await make_api(core=lambda s: Core(s, gateway=UseMcp()))
    s = await api.signup()
    await api.c.post("/api/org/plan", json={"plan": "pro"}, headers=s["h"])
    r = await api.c.post("/api/catalog/tools", json={"name": "fake", "kind": "mcp_stdio",
                                                     "command": [sys.executable, FAKE_MCP]}, headers=s["h"])
    assert r.status_code == 201
    await api.c.post("/api/catalog/connectors", json={"name": "gh", "kind": "github", "token": "ghp_x"},
                     headers=s["h"])
    a = await api.hire(s["h"], tools=["fake"], connectors=["gh"], needs=["fake"])
    t = await api.task(s["h"], "use mcp", [a["id"]])
    # needs_approval_for names the whole server, so each fake.<tool> is gated; remembering is per tool,
    # so fake.echo and fake.has_env each ask once and the second fake.has_env call does not ask.
    decided = set()
    for _ in range(2):
        ap = await api.wait(s["h"], lambda e: e["type"] == "approval.requested"
                            and e["data"]["approval_id"] not in decided)
        decided.add(ap["data"]["approval_id"])
        await api.c.post(f"/api/approvals/{ap['data']['approval_id']}", json={"decision": "approve_remember"},
                         headers=s["h"])
    done = await api.wait_task(s["h"], t["id"])
    assert len(decided) == 2
    assert len([e for e in await api.events(s["h"]) if e["type"] == "approval.requested"]) == 2
    assert done["type"] == "task.done"
    results = [e["data"] for e in await api.events(s["h"]) if e["type"] == "tool.result"]
    assert results[0] == {"tool": "fake.echo", "ok": True, "preview": "from mcp"}
    assert results[1]["preview"] == "yes"   # connector token reaches the MCP server
    assert results[2]["preview"] == "no"    # core secrets do not
    tools = (await api.c.get("/api/catalog/tools", headers=s["h"])).json()["tools"]
    assert {"run_tests", "fake"} <= {t["name"] for t in tools}


async def test_mcp_registration_can_be_disabled(make_api):
    api = await make_api(allow_mcp_stdio=False)
    s = await api.signup()
    r = await api.c.post("/api/catalog/tools", json={"name": "x", "kind": "mcp_stdio", "command": ["true"]},
                         headers=s["h"])
    assert r.status_code == 403
