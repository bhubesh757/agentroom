# AgentRoom MCP servers

Two MCP servers, Python 3.11+, **standard library only** (no `mcp` SDK, nothing to install).
Transport: MCP stdio, newline-delimited JSON-RPC 2.0, protocol `2025-06-18` (a client asking for
`2025-03-26` or `2024-11-05` gets that version echoed back). stdout carries protocol messages only;
logs go to stderr.

| File | What it is | Who runs it |
|---|---|---|
| `notes_server.py` | Example tool server for agents: `add_note`, `list_notes`, `search_notes` | AgentRoom core, for agents that have the `notes` tool |
| `agentroom_mcp.py` | AgentRoom itself as an MCP server: list/hire/fire agents, assign tasks, approvals, overview, events, memory | Claude Code, Codex or any MCP client |

## 1. `notes_server.py` (a tool server for agents)

| Tool | Arguments (all optional) | Result |
|---|---|---|
| `add_note` | `text` (default `"note from agent"`, max 10 000 chars) | the note `{id, text, created_at}` and the count |
| `list_notes` | `limit` (1-1000, default 50) | newest `limit` notes, oldest first |
| `search_notes` | `query` (every word must match, case-insensitive; empty = all) | matching notes |

Notes are kept in `$NOTES_PATH`, or `./notes.json` in the server's working directory. Core starts MCP
servers with the agent's workspace as cwd (and an allow-listed environment, so `NOTES_PATH` is not
passed through), so each agent gets `WORKSPACE_ROOT/<org>/<agent>/notes.json`. Writes are atomic
(temp file + rename) and locked (hidden `.notes.json.lock` sidecar); a file that isn't valid JSON is never overwritten (the tool returns
`isError: true` instead). Empty `{}` arguments work, which is what the mock LLM sends.

### Register it in AgentRoom

MCP stdio commands run on the core host, so registering one is off unless `AGENTROOM_DEV=1` or
`AGENTROOM_ALLOW_MCP_STDIO=1` (set that in prod only if you trust everyone in the org).

```sh
TOKEN=$(curl -s http://127.0.0.1:8400/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"..."}' | python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])')

curl -s http://127.0.0.1:8400/api/catalog/tools -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"notes","kind":"mcp_stdio","command":["python3","/abs/path/services/mcp/notes_server.py"],
       "description":"Agent notes"}'
# 201 {"id":"tl_...","name":"notes","kind":"mcp_stdio",...}
```

Then hire an agent with `"tools": ["notes"]` (all three tools, seen by the model as `notes.add_note`,
`notes.list_notes`, `notes.search_notes`) or `"tools": ["notes.add_note"]` (just that one).
`"needs_approval_for": ["notes"]` gates every notes tool; `["notes.add_note"]` gates one.
Events show `tool.call` / `tool.result` with `"tool": "notes.add_note"`.

## 2. `agentroom_mcp.py` (AgentRoom for Claude Code / Codex)

Environment:

- `AGENTROOM_URL` — core base URL, default `http://127.0.0.1:8400`.
- `AGENTROOM_TOKEN` — a **session JWT** from `POST /api/auth/login` (or signup).

About the token: it is the same token the web console uses. It lasts **12 hours**, carries **all the
rights of that user** (v1 has no scoped or read-only API tokens), and can't be revoked one by one
(rotating `AGENTROOM_SECRET_KEY` ends every session). So treat it like a password: put it in the
MCP client's env config, not in a shared file, and log in again when tools start returning HTTP 401.
The server sends it only in the `Authorization` header to `AGENTROOM_URL`, never prints or logs it,
scrubs it from any text it returns, does not follow redirects (so the header can't be forwarded to
another host) and does not use a proxy for 127.0.0.1/localhost.

| Tool | Arguments | Calls |
|---|---|---|
| `list_agents` | `status?`, `include_fired?` | `GET /api/agents` |
| `hire_agent` | `name`, `role`, `floor?`, `provider="ollama"`, `model?` (default `qwen3.5:9b` for ollama), `tools[]`, `needs_approval_for[]`, `max_cost_usd_per_day=1.0`, `skills[]`, `connectors[]`, `avatar?`, `office_id?` | `POST /api/agents` |
| `fire_agent` | `agent_id`, `confirm` (must be boolean `true`), `reason?` | `GET /api/agents/{id}`, then `POST /api/agents/{id}/fire` |
| `assign_task` | `title`, `description?`, `assignees[]` (ids or unique agent names) | `POST /api/tasks` |
| `list_tasks` | `status?`, `limit=50` | `GET /api/tasks` |
| `list_approvals` | `status="pending"` (`approved`, `denied`, `all`) | `GET /api/approvals` |
| `decide_approval` | `approval_id`, `decision`: `approve` / `deny` / `approve_remember` | `POST /api/approvals/{id}` |
| `office_overview` | – | `GET /api/overview`; on 404 (older core) a summary built from agents, tasks, approvals, me |
| `recent_events` | `limit<=200` (default 50), `since?`, `agent_id?`, `types[]?` | `GET /api/events` |
| `search_memory` | `role`, `query?` | `GET /api/memory` |

`fire_agent` without `confirm: true` fires nothing: it returns `isError: true` with what it *would* do
(stop the agent and its current task, free its desk, revoke its connectors, keep its role memory) so
the client asks the user first. Firing can't be undone: a re-hire is a new agent with a new id.
Its tool annotation is `destructiveHint: true`, so clients that honour hints ask before calling.

HTTP errors become tool results with `isError: true` and the core's own detail, e.g.
`AgentRoom returned HTTP 404: floor 'Basement' not found in office HQ`. Timeouts are 20 s.

### Claude Code

```sh
claude mcp add agentroom \
  --env AGENTROOM_URL=http://127.0.0.1:8400 \
  --env AGENTROOM_TOKEN="$TOKEN" \
  -- python3 /abs/path/services/mcp/agentroom_mcp.py
claude mcp list          # agentroom: ... - ✓ Connected
```

Then ask: "Use agentroom to show the office overview" or "hire a Coder on Engineering with write_file
and read_file, and give it the task 'write hello.py'".

### Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.agentroom]
command = "python3"
args = ["/abs/path/services/mcp/agentroom_mcp.py"]
env = { AGENTROOM_URL = "http://127.0.0.1:8400", AGENTROOM_TOKEN = "<session token>" }
```

## Example transcript (stdio, one JSON object per line; `>` = client, `<` = server)

```text
> {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"demo","version":"1"}}}
< {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{"listChanged":false}},"serverInfo":{"name":"agentroom-notes","title":"AgentRoom notes","version":"1.0.0"},"instructions":"..."}}
> {"jsonrpc":"2.0","method":"notifications/initialized"}
> {"jsonrpc":"2.0","id":2,"method":"tools/list"}
< {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"add_note","inputSchema":{"type":"object","properties":{"text":{"type":"string",...}}},...},...]}}
> {"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"add_note","arguments":{}}}
< {"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"added note #1 [2026-12-25T16:40:00Z] note from agent (1 total)"}],"isError":false,"structuredContent":{"note":{"id":1,"text":"note from agent","created_at":"2026-12-25T16:40:00Z"},"count":1}}}
> {"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"nope","arguments":{}}}
< {"jsonrpc":"2.0","id":4,"result":{"content":[{"type":"text","text":"unknown tool 'nope'. Available: add_note, list_notes, search_notes"}],"isError":true}}
> {"jsonrpc":"2.0","id":5,"method":"resources/list"}
< {"jsonrpc":"2.0","id":5,"error":{"code":-32601,"message":"method not found: resources/list"}}
> {"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"add_note","arguments":[1]}}
< {"jsonrpc":"2.0","id":6,"error":{"code":-32602,"message":"tools/call params.arguments must be an object"}}
```

Try it by hand: `printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | python3 notes_server.py`.

Errors: `-32700` parse error, `-32600` invalid request (also JSON-RPC batches, which MCP 2025-06-18
dropped), `-32601` unknown method, `-32602` bad params (no tool name, arguments not an object),
`-32603` internal. An unknown tool or a bad argument value is a tool result with `isError: true`, so
the model can read the message and correct itself.

## Tests

```sh
cd services/mcp
pip install pytest -r ../core/requirements.txt   # core deps are only needed for the core-backed tests
python -m pytest -q
```

`tests/test_notes_server.py` drives `notes_server.py` over a real stdio subprocess (and through
core's own `McpStdioClient`). `tests/test_agentroom_mcp.py` starts a **real core** as a subprocess
(`AGENTROOM_DEV=1`, SQLite in a temp dir, in-process mock gateway, no relay) on a free 127.0.0.1 port,
signs up a fresh org per test and calls every tool over stdio, including a pending approval decided
through `decide_approval`, and an end-to-end run where core registers `notes_server.py` as a catalog
MCP server, an agent uses `notes.*` and the note lands in its workspace. Core is looked up at
`../core` (override with `AGENTROOM_CORE_DIR`); without its dependencies those tests skip.
No test calls a real LLM.
