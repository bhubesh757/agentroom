# AgentRoom v1

A SaaS "office" for AI agents. You hire agents onto desks, give each one skills, MCP tools,
connectors and an LLM (Ollama by default), and watch them work, take coffee breaks and hold
meetings that end in a written summary. Built from Bhubesh's AgentLoom Office design.

![architecture](docs/architecture.png)

## What's in it

| Part | Language | Folder | Port (127.0.0.1) |
|---|---|---|---|
| 3D office + command center (Bhubesh's Codex UI, connected) | Next.js 16 / JSX + Three.js | `web/` | served by core at `/app` (dev: 3000) |
| MCP servers (notes tool for agents; AgentRoom for Claude Code/Codex) | Python (stdlib) | `services/mcp/` | stdio |
| Control plane API + agent runtime | Python 3.12 (FastAPI, asyncio) | `services/core/` | 8400 |
| LLM gateway (cost caps, metering, embeddings) | Go (stdlib only) | `services/gateway/` | 8402 |
| Live WebSocket relay | Rust (axum, tokio) | `services/relay/` | 8401 |
| Event log, state, agent memory | Postgres 17 + pgvector | `deploy/` | 5432 |
| Docker, compose, Helm, Terraform, CI, Prometheus, Grafana | | `deploy/`, `.github/` | 9090 / 3001 |

The rules that matter:
- **The office is a replay of one append-only event log.** Walking, breaks and meetings cost nothing. Only a "thinking" step calls a model.
- **Approvals are enforced by the runtime.** A tool on an agent's `needs_approval_for` list blocks the agent until you press Approve, Deny or Approve and remember.
- **Daily cost caps are checked by the gateway before the call goes out.** When the cap is hit, the call is refused with 429.
- **Fire is a soft delete.** The agent's connector tokens are revoked at once, the desk is freed and the log is kept.
- **Memory is keyed by role** (pgvector, HNSW cosine), so re-hiring a "Coder" picks up what the last one learned.
- **Plans:** Solo (free: 3 agents, Ollama or mock only), Pro (15 agents, your own API keys, connectors), Team (100 agents, audit export).
- **Defaults:** everything binds 127.0.0.1, and secrets are never printed or logged (a test checks the logs).

Open `demo/office3d.html` for the 3D office replaying a real runtime log (no backend needed). Test results for every suite: [docs/test-report.html](docs/test-report.html) (`make test-report` rebuilds it).

Contracts between the services are in [docs/CONTRACTS.md](docs/CONTRACTS.md). The team's discussion is in [team.logs](team.logs). What was and wasn't tested is in [docs/TESTED.md](docs/TESTED.md).

## New in 1.2

- **Missions.** Give one big goal to a team. The lead plans it into steps, each agent builds its part in a shared folder, and you can run, read and download what they made.
- **Gemini.** A `gemini` provider through Google's OpenAI-compatible API. Add your key under **Settings → API keys** (Pro or Team plan), or set `GEMINI_API_KEY` in `.env` to share one with every agent.
- **More 3D.** A live mission board (steps as crystals, work flowing between them, a tower that grows as steps finish), plus a skyline, a meeting-table hologram and data motes in the office.

**Start a mission:** Settings → Plan: Pro → API keys: paste your Gemini key → Missions → *Hire a Gemini build team* → write a goal (or use the example) → *Launch mission*. Free Gemini tiers are rate limited; the core waits and retries.

## Install and run (numbered, on your Mac or nova)

Pick **A** to see it in two minutes, **B** to run the real stack without Docker, **C** for Docker Compose.
Anything that installs packages or changes nova is yours to run; nothing here does it for you.

### A. Zero-setup demo (no Postgres, no Ollama, no Docker)

1. Unzip and enter the folder:
   ```sh
   unzip agentroom-v1.zip && cd agentroom
   ```
2. Install the core's Python packages (a venv keeps your system clean):
   ```sh
   python3 -m venv .venv && . .venv/bin/activate
   pip install -r services/core/requirements-dev.txt
   ```
   Expected: `Successfully installed fastapi ... sqlalchemy ...`
3. Record a scripted day in the office and build the offline page:
   ```sh
   make demo
   ```
   Expected: `[demo] wrote 87 events to .../demo/events.json in ~4s; all event types covered`, then
   `build_demo: wrote demo/index.html (87 events, 57 KB, no external requests)`.
4. Open `demo/index.html` in a browser and press Play. You should see a kickoff meeting, Priya
   blocked on `run_tests` until approved, Meera's `send_email` denied, Kabir refused by his cost cap,
   coffee breaks, and Meera fired at the end.

### B. Real stack without Docker (Postgres + pgvector, Go gateway, Rust relay, Python core)

Needs Go 1.27, Rust (cargo), Node 22, Python 3.12, and Postgres 16+ with pgvector
(`postgresql-16-pgvector` on Ubuntu, `brew install pgvector` on a Mac).

1. Create a database and a user (any names; keep the password URL-safe):
   ```sh
   sudo -u postgres psql -c "CREATE ROLE agentroom LOGIN PASSWORD 'pick-a-url-safe-password'" \
                         -c "CREATE DATABASE agentroom OWNER agentroom"
   sudo -u postgres psql -d agentroom -c "CREATE EXTENSION IF NOT EXISTS vector"
   ```
   Expected: `CREATE ROLE`, `CREATE DATABASE`, `CREATE EXTENSION`.
2. Make four secrets for this shell (they are not printed):
   ```sh
   export GATEWAY_SECRET=$(openssl rand -hex 32) RELAY_PUBLISH_SECRET=$(openssl rand -hex 32) \
          RELAY_JWT_SECRET=$(openssl rand -hex 32) AGENTROOM_SECRET_KEY=$(openssl rand -hex 32)
   ```
3. Start the Go gateway (terminal 1):
   ```sh
   cd services/gateway && go run ./cmd/gateway
   ```
   Expected: a JSON line `"msg":"gateway listening","addr":"127.0.0.1:8402"`. It talks to Ollama at
   `http://127.0.0.1:11434` (`OLLAMA_URL` to change).
4. Start the Rust relay (terminal 2, same exports):
   ```sh
   cd services/relay && cargo run --release
   ```
   Expected: `agentroom-relay listening addr=127.0.0.1:8401`.
5. Build the web app once:
   ```sh
   cd web && npm ci && npm run build
   ```
   Expected: the build finishes and `web/out/` holds `office/`, `console/`, `login/` and `signup/`.
6. Start the core (terminal 3, same exports):
   ```sh
   cd services/core && pip install -r requirements.txt
   export DATABASE_URL=postgresql+psycopg://agentroom:pick-a-url-safe-password@127.0.0.1:5432/agentroom
   export GATEWAY_URL=http://127.0.0.1:8402 RELAY_URL=http://127.0.0.1:8401 RELAY_PUBLIC_URL=ws://127.0.0.1:8401/ws
   python -m agentroom init-db && python -m agentroom serve
   ```
   Expected: `database initialised`, then `Uvicorn running on http://127.0.0.1:8400`.
7. Open http://127.0.0.1:8400/app/signup/, create your org, then go to **AI Employees → Hire** (or click an empty desk in the 3D office).
   Pick provider `ollama` and a model you've pulled (for example `qwen3.5:9b`), or `mock` to try it
   without a model. Then use **Assign a task** and watch the **Virtual Office**. To let agents use the example MCP tool, set `AGENTROOM_ALLOW_MCP_STDIO=1` before `serve` and register `services/mcp/notes_server.py` under **MCP Tools** (see services/mcp/README.md).
   - On nova, reach it from the Mac with an SSH tunnel instead of opening ports:
     `ssh -L 8400:127.0.0.1:8400 -L 8401:127.0.0.1:8401 <user>@<server-address>`
8. Check health any time:
   ```sh
   curl -s 127.0.0.1:8400/healthz; curl -s 127.0.0.1:8402/healthz; curl -s 127.0.0.1:8401/healthz
   ```
   Expected: `{"ok":true}` three times.

### C. Docker Compose (Postgres with pgvector in a container)

See [deploy/README.md](deploy/README.md), section 1. In short: `make env`, replace every `change-me`
in `.env`, then `make up` (or `make up-obs` for Prometheus + Grafana). Every port is published on
127.0.0.1 only. On nova, read "Ollama from compose" first: a container can't reach an Ollama bound
to 127.0.0.1 on Linux.

Kubernetes (Helm), Terraform and CI/CD are in [deploy/README.md](deploy/README.md), sections 3-5.

## Test

```sh
make test                                   # core pytest, gateway go test -race, relay cargo test, web vitest
AGENTROOM_E2E_DB=postgresql+psycopg://user:pass@127.0.0.1:5432/agentroom_e2e make e2e   # full stack, empty db
```
