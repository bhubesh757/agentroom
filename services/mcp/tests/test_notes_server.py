"""notes_server.py over a real stdio subprocess."""
import asyncio
import json
import sys

import pytest

from conftest import CORE_DIR, NOTES


@pytest.fixture
def notes(spawn, tmp_path):
    return spawn(NOTES, cwd=tmp_path)


def test_initialize_handshake(spawn, tmp_path):
    m = spawn(NOTES, cwd=tmp_path, init=False)
    r = m.initialize()
    assert r["protocolVersion"] == "2025-06-18"
    assert r["serverInfo"]["name"] == "agentroom-notes"
    assert "tools" in r["capabilities"]
    assert m.no_output()  # notifications/initialized gets no reply


@pytest.mark.parametrize("asked,expected", [("2025-03-26", "2025-03-26"), ("2024-11-05", "2024-11-05"),
                                            ("1999-01-01", "2025-06-18")])
def test_protocol_version_negotiation(spawn, tmp_path, asked, expected):
    m = spawn(NOTES, cwd=tmp_path, init=False)
    assert m.initialize(asked)["protocolVersion"] == expected


def test_tools_list_schemas(notes):
    tools = notes.request("tools/list")["result"]["tools"]
    assert [t["name"] for t in tools] == ["add_note", "list_notes", "search_notes"]
    for t in tools:
        assert t["inputSchema"]["type"] == "object"
        assert "required" not in t["inputSchema"]  # every argument is optional ({} must work)
        assert t["outputSchema"]["type"] == "object" and t["description"]
    add = tools[0]["inputSchema"]["properties"]
    assert add["text"]["type"] == "string"
    assert tools[2]["inputSchema"]["properties"]["query"]["type"] == "string"


def test_add_list_search_roundtrip(notes, tmp_path):
    r = notes.call("add_note", {"text": "Deploy the Relay on Friday"})
    assert r["isError"] is False
    assert r["structuredContent"]["note"]["id"] == 1 and r["structuredContent"]["count"] == 1
    notes.call("add_note", {"text": "buy milk"})
    r = notes.call("list_notes", {})
    assert r["isError"] is False and r["structuredContent"]["total"] == 2
    assert "#1" in notes.text(r) and "buy milk" in notes.text(r)
    r = notes.call("search_notes", {"query": "relay FRIDAY"})
    assert [n["text"] for n in r["structuredContent"]["notes"]] == ["Deploy the Relay on Friday"]
    r = notes.call("search_notes", {"query": "nothing-here"})
    assert r["isError"] is False and r["structuredContent"]["notes"] == [] and "0 note(s)" in notes.text(r)
    data = json.loads((tmp_path / "notes.json").read_text())
    assert [n["text"] for n in data["notes"]] == ["Deploy the Relay on Friday", "buy milk"]


def test_empty_and_missing_args_use_defaults(notes):
    r = notes.call("add_note", {})  # what the mock LLM sends
    assert r["isError"] is False and r["structuredContent"]["note"]["text"] == "note from agent"
    r = notes.call("add_note")  # no "arguments" key at all
    assert r["structuredContent"]["note"]["text"] == "note from agent"
    r = notes.call("add_note", {"text": "   "})
    assert r["structuredContent"]["note"]["text"] == "note from agent"
    assert notes.call("list_notes")["structuredContent"]["total"] == 3
    r = notes.call("search_notes", {})
    assert r["isError"] is False and len(r["structuredContent"]["notes"]) == 3
    assert "no query given" in notes.text(r)


def test_list_limit(notes):
    for i in range(5):
        notes.call("add_note", {"text": f"n{i}"})
    r = notes.call("list_notes", {"limit": 2})
    assert [n["text"] for n in r["structuredContent"]["notes"]] == ["n3", "n4"]
    assert "newest 2 of 5" in notes.text(r)
    for bad in (0, "3", True, 5000):
        assert notes.call("list_notes", {"limit": bad})["isError"] is True


def test_unknown_method_is_32601(notes):
    r = notes.request("resources/list")
    assert r["error"]["code"] == -32601
    assert notes.request("ping")["result"] == {}


@pytest.mark.parametrize("params", [{}, {"name": 5}, {"name": "add_note", "arguments": [1, 2]},
                                    {"name": "add_note", "arguments": "x"}])
def test_bad_params_is_32602(notes, params):
    assert notes.request("tools/call", params)["error"]["code"] == -32602


def test_params_not_object_is_32602(notes):
    assert notes.request("tools/list", [1])["error"]["code"] == -32602


def test_unknown_tool_and_bad_arg_types_are_tool_errors(notes):
    r = notes.call("delete_everything", {})
    assert r["isError"] is True and "unknown tool" in notes.text(r)
    r = notes.call("add_note", {"text": 5})
    assert r["isError"] is True and "'text' must be a string" in notes.text(r)
    r = notes.call("add_note", {"text": "x" * 10_001})
    assert r["isError"] is True and "too long" in notes.text(r)


def test_parse_error_and_batch_and_notifications(notes):
    notes.send_raw("this is not json")
    r = notes.recv()
    assert r["error"]["code"] == -32700 and r["id"] is None
    notes.send([{"jsonrpc": "2.0", "id": 99, "method": "ping"}])
    assert notes.recv()["error"]["code"] == -32600
    notes.send({"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": 1}})
    assert notes.no_output()
    notes.send({"jsonrpc": "1.0", "id": 7, "method": "ping"})
    assert notes.recv()["error"]["code"] == -32600
    assert notes.request("ping")["result"] == {}  # still alive


def test_persistence_across_restarts(spawn, tmp_path):
    a = spawn(NOTES, cwd=tmp_path)
    a.call("add_note", {"text": "survives restarts"})
    a.close()
    b = spawn(NOTES, cwd=tmp_path)
    r = b.call("search_notes", {"query": "survives"})
    assert len(r["structuredContent"]["notes"]) == 1
    r = b.call("add_note", {"text": "second"})
    assert r["structuredContent"]["note"]["id"] == 2


def test_notes_path_env(spawn, tmp_path):
    target = tmp_path / "elsewhere" / "my-notes.json"
    m = spawn(NOTES, env={"NOTES_PATH": str(target)}, cwd=tmp_path)
    m.call("add_note", {"text": "in custom file"})
    assert json.loads(target.read_text())["notes"][0]["text"] == "in custom file"
    assert not (tmp_path / "notes.json").exists()


def test_corrupt_file_is_not_overwritten(spawn, tmp_path):
    (tmp_path / "notes.json").write_text("{not json")
    m = spawn(NOTES, cwd=tmp_path)
    r = m.call("add_note", {"text": "x"})
    assert r["isError"] is True and "refusing to overwrite" in m.text(r)
    assert (tmp_path / "notes.json").read_text() == "{not json"
    assert m.call("list_notes")["isError"] is True


def test_stdout_is_protocol_only_and_logs_go_to_stderr(spawn, tmp_path):
    m = spawn(NOTES, cwd=tmp_path)
    m.call("add_note", {"text": "ünïcödé ✓"})
    r = m.call("list_notes")
    assert "ünïcödé ✓" in m.text(r)
    m.close()
    assert m.stdout_raw and all(json.loads(line)["jsonrpc"] == "2.0" for line in m.stdout_raw)
    assert any("ready" in line for line in m.stderr_raw)


def test_core_mcp_client_interop(tmp_path):
    """AgentRoom core's own MCP client (the one agents use) against notes_server."""
    sys.path.insert(0, str(CORE_DIR))
    try:
        from agentroom.runtime.mcp_client import McpStdioClient
    except ImportError as exc:
        pytest.skip(f"core not importable: {exc}")

    async def run():
        async with McpStdioClient([sys.executable, NOTES], cwd=tmp_path, timeout_s=10) as c:
            assert c.server_info["name"] == "agentroom-notes"
            assert [t["name"] for t in await c.list_tools()] == ["add_note", "list_notes", "search_notes"]
            ok, out = await c.call_tool("add_note", {})
            assert ok and "note from agent" in out
            ok, out = await c.call_tool("search_notes", {"query": "agent"})
            assert ok and "1 note(s)" in out
            ok, out = await c.call_tool("nope", {})
            assert not ok

    asyncio.run(run())
