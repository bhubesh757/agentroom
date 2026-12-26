# AgentRoom core (Python)

Control-plane API + agent runtime for AgentRoom v1.1. Contract: `docs/CONTRACTS.md` §1, §2, §5, §6, §7.
FastAPI + asyncio + SQLAlchemy Core. Postgres 17 + pgvector in production; SQLite only for tests and the demo.

```
agentroom/
  config.py            env settings (binds 127.0.0.1:8400 by default)
  db.py                tables, init_db (pgvector extension + HNSW cosine index on Postgres; upgrades v1.0 DBs in place)
  events.py            append-only event log, ordered relay publish, in-process subscribers
  security.py          scrypt passwords, session JWT (12 h), relay WS tokens (5 min), Fernet for stored secrets
  plans.py             solo / pro / team limits and enforce_* helpers (402 / 403)
  api.py               every /api/* endpoint, tenant-scoped (foreign ids are 404), /healthz, /metrics, /app
  core.py              service container
  demo.py              scripted zero-setup demo (python -m agentroom demo)
  runtime/
    manager.py         one asyncio task per non-fired agent, queues, breaks, restart recovery
    agent.py           idle -> thinking -> acting -> idle state machine, prompt, reply parsing (max 8 steps)
    guard.py           approval gate, plan/provider check, local cost-cap pre-check
    tools.py           built-in tools sandboxed to WORKSPACE_ROOT/<tenant>/<agent>
    mcp_client.py      MCP stdio client (JSON-RPC 2.0, newline-delimited)
    meetings.py        MEETING: turns + one SUMMARIZE: call -> meeting.ended (+ action_items, transcript) + memory
    memory.py          role-keyed memory, pgvector <=> on Postgres, Python cosine on SQLite
    gateway_client.py  HTTP client for services/gateway + in-process mock with the same behaviour
schema.sql             Postgres DDL, reference only (init-db creates it); v1.0 -> v1.1 ALTERs listed at the end
```

## Run

```sh
cd services/core
pip install -r requirements-dev.txt

# zero setup: SQLite, in-process mock gateway, no relay (events via GET /api/events)
AGENTROOM_DEV=1 python -m agentroom serve            # http://127.0.0.1:8400

# with Postgres + gateway + relay
export DATABASE_URL=postgresql+psycopg://agentroom:...@127.0.0.1:5432/agentroom
export AGENTROOM_SECRET_KEY=...   GATEWAY_URL=http://127.0.0.1:8402  GATEWAY_SECRET=...
export RELAY_URL=http://127.0.0.1:8401  RELAY_PUBLISH_SECRET=...  RELAY_JWT_SECRET=...
export RELAY_PUBLIC_URL=ws://127.0.0.1:8401/ws
python -m agentroom init-db
python -m agentroom serve

# the published office demo: writes every event of the "Demo Co" org as a JSON list (~5 s)
python -m agentroom demo --out events.json
```

Env: `DATABASE_URL` (default `sqlite:///./agentroom.db`), `GATEWAY_URL` (unset = in-process mock gateway),
`GATEWAY_SECRET`, `RELAY_URL` (unset = no publish), `RELAY_PUBLISH_SECRET`, `RELAY_JWT_SECRET`, `RELAY_PUBLIC_URL`,
`AGENTROOM_SECRET_KEY` (required unless `AGENTROOM_DEV=1`), `WORKSPACE_ROOT` (`./workspaces`),
`BREAK_AFTER_IDLE_S` (60), `BREAK_LENGTH_S` (30), `HOST` (127.0.0.1), `PORT` (8400), `WEB_DIST` (`../../web/out`),
`CORS_ORIGINS`, `EMBED_PROVIDER` (mock) / `EMBED_MODEL` (nomic-embed-text),
`AGENTROOM_ALLOW_MCP_STDIO` (off unless dev: tenant MCP commands run on the core host),
`AGENTROOM_ALLOW_PLAN_SWITCH` (on; `POST /api/org/plan` is a dev/admin switch, no billing in v1).

## v1.1 additions (CONTRACTS §7)

| Endpoint | Notes |
|---|---|
| `POST /api/auth/signup` | new org: office `HQ` with floors `AI Lab`, `Engineering`, `Business`, `Command` (6 desks each, that order; hire without `floor` = `AI Lab`). Optional `invite_code` joins the inviting org as `member` (`org_name` ignored, email must match the invite case-insensitively). |
| `GET /api/agents`, `GET /api/agents/{id}` | + `current_task {id,title,status,started_at}\|null`, `spent_today_usd`, `calls_today`, `tokens_today`, `pending_approval_id\|null`, `tasks_done`, `tasks_failed` |
| `GET /api/overview` | agents by state, tasks, `done_by_hour[24]` (UTC), spend/tokens today, `daily_limit_usd`, approvals pending, plan, health |
| `GET /api/events?agent_id=&type=a,b` | optional filters, still tenant-scoped, still `{events, last_id}` |
| `POST /api/meetings {.., create_tasks}` | `meeting.ended.data` has `action_items` + `transcript`; `create_tasks: true` queues one task per action item |
| `GET /api/agents/{id}/workspace` | `{files:[{path,size,modified}]}`, max 200, outbox included |
| `GET /api/agents/{id}/workspace/file?path=` | `{path, content}`; >64 KB 413, binary 415, outside / missing / not a regular file 404 |
| `POST /api/org/invites {email}` | owner only -> `{invite_code, email, expires_at}` (7 days, single use) |
| `GET /api/org/members` | `{members:[{id,email,role,created_at}]}` |

How the numbers are made:
- Agent stats: one usage lookup (gateway `/v1/usage`, or today's `llm.call` events if the gateway is down) plus three
  grouped queries per request (running tasks, pending approvals grouped by agent, `task.done`/`task.failed` events
  grouped by agent over index `ix_events_tenant_type_agent`). No per-agent queries. A task counts for its lead
  (first assignee), the agent that runs it. `current_task.started_at` = when the task went `running`.
- Overview: `active` = thinking + acting, `away` = on_break; `daily_limit_usd` = sum of `max_cost_usd_per_day` of
  non-fired agents; `done_today` / `failed_today` / `done_by_hour` use the task's last update time (UTC day).
  `health.gateway` = `GET {GATEWAY_URL}/healthz` answers 2xx within 1 s (always `true` for the in-process mock);
  `health.relay` = `null` when `RELAY_URL` is unset, else `GET {RELAY_URL}/healthz` answers 2xx within 1 s.
- Action items: no extra LLM call. Each attendee's action item is the first sentence of their own meeting line
  (whitespace collapsed, max 200 chars). `create_tasks` tasks are titled `<topic>: <action item>`, assigned to that
  attendee, created right after `meeting.ended` (normal `task.created` events) and queued behind the meeting.

Roles: signup without an invite = `owner`. Members get 403 on fire agent, `POST /api/org/plan`, `POST /api/keys`,
`POST /api/org/invites` and `GET /api/audit/export`; everything else (hire, tasks, meetings, approvals) is allowed.
Invite codes are 192-bit random tokens shown once; only their SHA-256 is stored; a conditional `UPDATE ... WHERE
used_at IS NULL` in the signup transaction makes them single use even under races.

Upgrading a v1.0 database: `python -m agentroom init-db` (also run at startup) adds `users.role` (existing users
become `owner`), `floors.position` (0, so old floors keep name order), the `invites` table and the events index.
Existing offices keep their floors; only new signups get the four default floors.

## Test

```sh
python -m pytest -q                                   # SQLite
DATABASE_URL_TEST=postgresql+psycopg://...  python -m pytest -q   # also runs the pgvector tests
# the WHOLE suite on Postgres: every app gets a throwaway schema (search_path=<schema>,public), dropped at the end.
# Needs an empty database with pgvector available (public must not hold AgentRoom tables).
AGENTROOM_TEST_BACKEND=postgres DATABASE_URL_TEST=postgresql+psycopg://...  python -m pytest -q
```

## Security notes

- Passwords: scrypt (n=2^14, r=8, p=1, random salt). Sessions: HS256 JWT, key derived from `AGENTROOM_SECRET_KEY` (HKDF).
- Connector tokens and BYO API keys are Fernet-encrypted at rest and never returned by any endpoint.
- Approvals and cost caps are enforced by the runtime and the gateway, not the prompt.
- The read-only workspace endpoints use the same resolver as the tools, never open anything but a regular file
  (a FIFO would block), read at most 64 KB + 1 byte, and answer 404 for every escape so nothing outside is revealed.
- Members can't fire, change plan, add keys, invite or export audit (403); invite codes are stored hashed only.
- Built-in tools cannot leave the agent's workspace (`..`, absolute paths and symlinks out are refused);
  `run_tests` and MCP servers get an allow-listed environment with no core secrets.
- v1 sandbox is process/path level only. Run the core container non-root, read-only except `WORKSPACE_ROOT`,
  with default-deny egress.
