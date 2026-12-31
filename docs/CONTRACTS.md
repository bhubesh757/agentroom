# AgentRoom v1 — service contracts (CEO-owned; change only via team.logs + CEO decision)

Everything binds 127.0.0.1 by default. Nothing is exposed to the internet.

| Service | Language | Path | Port |
|---|---|---|---|
| web (office view + console) | Next.js 16 (TypeScript, static export) | `web/` | 3000 (dev) / served static by core at `/app` |
| core (control plane API + agent runtime) | Python 3.12+ (FastAPI, asyncio, SQLAlchemy Core) | `services/core/` | 8400 |
| relay (realtime WebSocket fan-out) | Rust (axum + tokio) | `services/relay/` | 8401 |
| gateway (LLM gateway, cost caps, metering) | Go (stdlib net/http) | `services/gateway/` | 8402 |
| Postgres 17 + pgvector (event log, state, agent memory vectors) | — | compose / helm | 5432 |
| Prometheus / Grafana | — | `deploy/observability/` | 9090 / 3001 |

Shared env (dev defaults, override in prod; never commit real values):
`GATEWAY_SECRET` (core→gateway bearer), `RELAY_PUBLISH_SECRET` (core→relay header), `RELAY_JWT_SECRET` (core signs browser WS tokens, relay verifies, HS256), `AGENTROOM_SECRET_KEY` (core JWT + Fernet key derivation), `DATABASE_URL` (Postgres is THE database: `postgresql+psycopg://agentroom:...@127.0.0.1:5432/agentroom` with the `vector` extension. `sqlite:///...` is allowed only for unit tests and the zero-setup demo; memory search then falls back to cosine in Python).

## 1. Event (the one contract every service shares)

Append-only. The office view is a pure replay of events: it never calls a model.

```json
{"id": 42, "tenant_id": "org_ab12", "office_id": "off_1", "ts": "2026-12-25T14:30:00.123Z",
 "agent_id": "ag_8f2c1", "type": "agent.state", "data": {"from": "idle", "to": "thinking", "reason": "task t_9"}}
```
`id` is a global monotonic integer. `agent_id` may be null.

Agent states: `idle | thinking | acting | blocked | on_break | in_meeting | fired`.

| type | data |
|---|---|
| `agent.hired` | `{name, role, avatar, floor, desk, llm:{provider, model}}` |
| `agent.updated` | `{fields:[...]}` |
| `agent.fired` | `{reason, revoked_connectors:[names]}` |
| `agent.state` | `{from, to, reason}` |
| `speech` | `{text}` (short bubble, <= 120 chars) |
| `task.created` | `{task_id, title, assignees:[agent_id]}` |
| `task.started` / `task.done` / `task.failed` | `{task_id, result?|error?}` |
| `llm.call` | `{provider, model, tokens_in, tokens_out, cost_usd, latency_ms}` |
| `llm.refused` | `{reason: "cost_cap"|"plan"|"upstream", detail}` |
| `tool.call` | `{tool, args_preview}` |
| `tool.result` | `{tool, ok, preview}` |
| `approval.requested` | `{approval_id, tool, args_preview}` |
| `approval.decided` | `{approval_id, decision: "approve"|"deny"|"approve_remember", by}` |
| `meeting.started` | `{meeting_id, topic, attendees:[agent_id]}` |
| `meeting.message` | `{meeting_id, text}` (agent_id = speaker) |
| `meeting.ended` | `{meeting_id, summary}` |

## 2. LLM protocol between core and a model
System prompt lists `TOOLS: a, b, c`. The model replies with exactly one JSON object:
`{"thought": "...", "tool": "<name>", "args": {...}}` or `{"thought": "...", "final": "<answer>"}`.
Meeting turns: user message starts with `MEETING:`; reply plain text. Summaries: user message starts with `SUMMARIZE:`; reply plain text.

## 3. Gateway (Go) — `services/gateway`, :8402
All `/v1/*` need `Authorization: Bearer $GATEWAY_SECRET`.

`POST /v1/chat`
```json
{"tenant_id":"org_1","agent_id":"ag_1","provider":"ollama|openai|mock","model":"qwen3.5:9b",
 "base_url":"(optional; openai-compatible/ollama override)","api_key":"(optional BYO key, never logged or stored)",
 "messages":[{"role":"system|user|assistant","content":"..."}],"max_tokens":512,
 "cap_usd_per_day":1.0,
 "fallback":{"provider":"openai","model":"gpt-4o-mini","base_url":"...","api_key":"..."}}
```
200 → `{"content","provider","model","tokens_in","tokens_out","cost_usd","latency_ms","spent_today_usd","used_fallback":bool}`
429 → `{"error":"cost_cap","spent_today_usd","cap_usd","estimate_usd"}` — checked BEFORE the upstream call (estimate = prompt chars/4 * in_price + max_tokens * out_price).
502 → `{"error":"upstream","detail"}` (after fallback also fails). 400 bad request, 401 bad secret.

`POST /v1/embed {"provider":"ollama|openai|mock","model":"nomic-embed-text","input":["text",...],"base_url"?,"api_key"?}` → `{"embeddings":[[float x 768]], "dim":768}`. Mock: deterministic 768-dim unit vector from hashed word unigrams+bigrams (same text → same vector; shared words → higher cosine). Ollama: `POST /api/embed`. Cost of embeddings is not capped in v1 (ollama/mock are free).

`GET /v1/usage?tenant_id=org_1` → `{"day":"2026-12-25","agents":[{"agent_id","spent_usd","tokens_in","tokens_out","calls"}]}` (UTC day).
`GET /healthz` → `{"ok":true}`; `GET /metrics` Prometheus text (`agentroom_gateway_calls_total{provider,status}`, `agentroom_gateway_cost_usd_total{tenant}`, `agentroom_gateway_latency_ms` histogram, `agentroom_gateway_cap_refusals_total`).

Prices, USD per 1M tokens in/out (config file `prices.json`, overridable): `ollama/*` 0/0; `mock/*` 0.50/1.50; `openai/gpt-4o-mini` 0.15/0.60; any other model 1.00/3.00 (conservative).

Providers: `ollama` → `POST {base_url|OLLAMA_URL default http://127.0.0.1:11434}/api/chat` (stream false); `openai` → OpenAI-compatible `POST {base_url default https://api.openai.com/v1}/chat/completions`; `mock` → deterministic, no network:
- last user message starts `MEETING:` → `"I'll take my part and report back."` prefixed with nothing else.
- starts `SUMMARIZE:` → `"Summary: " + first 200 chars of that message after the prefix`.
- otherwise: parse `TOOLS:` line from the system message; k = number of assistant messages so far; if k < len(tools) reply `{"thought":"step k","tool":tools[k],"args":CANNED[tool]}` else `{"thought":"done","final":"Finished: used "+tools joined}`.
- CANNED args: `write_file {"path":"hello.py","content":"def add(a, b):\n    return a + b\n"}`, `read_file {"path":"hello.py"}`, `list_files {}`, `search {"query":"add"}`, `run_tests {}`, `send_email {"to":"team@example.com","subject":"Status","body":"Task finished."}`, anything else `{}`.
- tokens: chars/4 rounded up (min 1).
Ledger: per (tenant, agent, UTC day) in memory, snapshotted to `$GATEWAY_LEDGER_PATH` (JSON) on change, loaded at start.

## 4. Relay (Rust) — `services/relay`, :8401
- `POST /internal/publish` header `X-Relay-Secret: $RELAY_PUBLISH_SECRET`, body = one Event or `{"events":[...]}`. 204 on success, 401 bad secret.
- `GET /ws?token=<JWT>&since=<id>` — JWT HS256 with `$RELAY_JWT_SECRET`, claims `{sub, tenant_id, exp}`. Rejects missing/expired/bad (401 before upgrade). Sends each event of that tenant as one text frame (event JSON). On connect, replays buffered events with id > since (ring buffer 1000 per tenant).
- `GET /healthz`, `GET /metrics` (`agentroom_relay_connections`, `agentroom_relay_events_total`).

## 5. Core (Python) — `services/core`, :8400. All `/api/*` except signup/login/plans need `Authorization: Bearer <JWT>`.
- `POST /api/auth/signup {email,password,org_name}` → `{token,user,org}`; `POST /api/auth/login {email,password}` → same.
- `GET /api/me` → `{user, org, plan, limits, usage_today_usd}`; `POST /api/auth/ws-token` → `{token, relay_url}` (5-minute JWT for relay).
- `GET /api/plans`; `POST /api/org/plan {plan}` (dev/admin switch; real billing out of scope).
- `GET/POST /api/offices` `{name, floors:[{name,desks}]}`.
- `GET /api/agents`; `POST /api/agents` (hire) `{name, role, avatar, office_id?, floor, llm:{provider,model,key_id?,fallback?}, skills:[], tools:[], connectors:[], limits:{max_cost_usd_per_day, needs_approval_for:[]}}`; `PATCH /api/agents/{id}`; `POST /api/agents/{id}/fire`.
- `GET/POST /api/catalog/skills {name, description, body}`; `GET/POST /api/catalog/tools` (built-ins + `{name, kind:"mcp_stdio", command:[...]}`); `GET/POST /api/catalog/connectors {name, kind, token}` (token encrypted, never returned).
- `GET/POST /api/keys {name, provider, base_url, api_key}` (Pro+; key never returned).
- `GET/POST /api/tasks {title, description, assignees:[agent_id]}` (2+ assignees → meeting first, then work).
- `GET /api/approvals?status=pending`; `POST /api/approvals/{id} {decision}`.
- `GET/POST /api/meetings {topic, attendees}`.
- `GET /api/events?since=<id>&limit=<n>` (replay feed; polling fallback when relay is off).
- `GET /api/usage`; `GET /api/audit/export` (Team plan, JSONL).
- `GET /healthz`, `GET /metrics`.

Built-in tools (sandboxed to the agent's workspace dir, no path escape): `list_files, read_file, write_file, search, run_tests (python -m pytest -q, 60 s timeout), send_email (records to outbox only, never sends)`.

Plans: `solo` 1 office, 3 agents, providers [ollama, mock], no connectors, no BYO keys. `pro` 3 offices, 15 agents, + openai (BYO key), connectors. `team` 10 offices, 100 agents, + shared catalogs, audit export, SSO (stub).

## 6. Agent memory (pgvector)
Table `agent_memory(id, tenant_id, role_key, agent_id, kind task|meeting|note, text, embedding vector(768), created_at)` with an HNSW cosine index.
`role_key` = lower-cased role name, so firing keeps memory and re-hiring the same role picks it up (design §9 recommendation, CEO-approved).
Written after every `task.done` and `meeting.ended`. Before each task the runtime recalls the top 3 memories for the agent's role_key and adds them to the system prompt as `MEMORY:` lines (data, not instructions).
`GET /api/memory?role=<role>&q=<text>` returns top matches.

## 7. v1.1 additions for the 3D office frontend (CEO, 2026-12-25 16:05 UTC)
Frontend = Bhubesh's Codex app (Next.js App Router, JavaScript/JSX, plain Three.js, lucide-react, app/globals.css), moved into `web/`, static export with basePath `/app`, served by core. Existing tested TS modules `web/lib/api.ts`, `web/lib/live.ts`, `web/lib/office/{reducer,timeline}.ts` stay and are reused from JSX. The event contract (§1) does NOT change; the frontend maps the spec's names onto it:

| Spec name | Contract event |
|---|---|
| agent.hired | agent.hired |
| task.assigned | task.created (agent in assignees) / task.started |
| llm.call | llm.call (and agent.state to=thinking) |
| tool.call | tool.call (and agent.state to=acting) |
| meeting.started | meeting.started |
| agent.break_started | agent.state to=on_break |
| task.completed | task.done |
| task.failed | task.failed |
| approval.required | approval.requested |
| agent.fired | agent.fired |

Core changes:
- Signup creates office "HQ" with floors, in order: `AI Lab`, `Engineering`, `Business`, `Command`, 6 desks each. (Demo + tests move from "Research" to "Business".)
- `GET /api/agents` and `GET /api/agents/{id}` add: `current_task: {id,title,status,started_at}|null`, `spent_today_usd`, `calls_today`, `tokens_today` (from usage), `pending_approval_id|null`, `tasks_done`, `tasks_failed`.
- `GET /api/overview` → `{agents:{total,active,idle,away,blocked,in_meeting}, tasks:{queued,running,done_today,failed_today,total}, done_by_hour:[24 ints, UTC hours 0..23 today], spend_today_usd, daily_limit_usd (sum of caps of non-fired agents), tokens_today, approvals_pending, plan, health:{core:true, gateway:bool, relay:bool|null}}`. "active" = thinking|acting; "away" = on_break; "idle" = idle; "blocked"; "in_meeting".
- `GET /api/events` adds optional `agent_id` filter and `type` filter (comma list).
- `meeting.ended.data` adds `action_items: [{agent_id, text}]` (one per attendee, from their meeting line) and `transcript: [{agent_id, text}]`. `POST /api/meetings` body adds optional `create_tasks: bool` → one task per action item assigned to that attendee (emits task.created).
- `GET /api/agents/{id}/workspace` → `{files:[{path,size,modified}]}` (max 200 entries); `GET /api/agents/{id}/workspace/file?path=` → `{path, content}` (text, max 64 KB, path-escape safe, 404 outside).
- Users get `role: owner|member`. `POST /api/org/invites {email}` (owner only) → `{invite_code, expires_at}` (7 days, single use). `POST /api/auth/signup` accepts optional `invite_code` → joins that org as `member` (org_name ignored). Members can't fire agents, change plan, add API keys or create invites (403). `GET /api/org/members` lists users (no hashes). `/api/me` includes `user.role`.

MCP:
- `services/mcp/notes_server.py`: example MCP stdio tool server for agents (tools `add_note {text?}`, `list_notes {}`, `search_notes {query?}`), notes kept in a JSON file in its cwd; missing args get defaults so the mock LLM's `{}` args work.
- `services/mcp/agentroom_mcp.py`: AgentRoom as an MCP stdio server for Claude Code / Codex, talking to core over HTTP with `AGENTROOM_URL` + `AGENTROOM_TOKEN` (a session JWT): tools `list_agents, hire_agent, fire_agent (needs confirm=true), assign_task, list_tasks, list_approvals, decide_approval, office_overview, recent_events, search_memory`. Never prints the token.

## 8. v1.2: missions and Gemini

- Providers are `ollama`, `openai`, `gemini`, `mock`. `gemini` needs a key_id unless the gateway has `GEMINI_API_KEY` (core flag `AGENTROOM_GEMINI_SERVER_KEY`). The gateway never sends that key to a request that sets its own `base_url`.
- A `PLAN:` user turn makes the mock answer with a three-step plan.
- `GET/POST /api/missions`, `GET /api/missions/{id}`, `POST /api/missions/{id}/cancel`, `GET /api/missions/{id}/files`, `/files/content?path=`, `/archive`.
- Events: `mission.created`, `mission.planned`, `mission.step`, `mission.done`, `mission.failed`, `mission.cancelled`, each with `mission_id`.
- Tasks of a mission work in the mission's shared folder and always have `list_files`, `read_file`, `write_file`, `search`.
