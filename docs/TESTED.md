# AgentRoom: what was tested (build sandbox, not on nova)

## v1.2 (2026-12-31): Missions, Gemini, more 3D

Tested on nova (Ubuntu, Docker) and the Mac: core pytest, gateway `go test -race`, web vitest and typecheck, and a full-stack mission on the mock provider. A real Gemini call is covered only by a unit test against a fake server until a key has been added.

## v1.1 (2026-12-25 16:47 UTC): Bhubesh's 3D frontend connected end to end
549 passed, 0 failed, 4 skipped (the skips are live checks that ran in another suite). Page: docs/test-report.html.

| Suite | Result |
|---|---|
| web (3D office frontend) vitest + Testing Library, plus 1 smoke test against a running core | 158 passed (134 new) |
| core (Python) on SQLite / on Postgres 16 + pgvector | 127 passed + 3 Postgres-only skipped / 130 passed (59 new) |
| MCP servers (notes tool server, AgentRoom MCP) over real stdio, against a real core | 42 passed (new) |
| gateway (Go) / relay (Rust) | 26 / 18 passed |
| full stack e2e (Postgres+pgvector, Go gateway, Rust relay, core serving the new web, a real MCP tool call by an agent, meetings with action items, invites and roles, workspace files) | 48/48 (19 new) |
| `npm run build`, `npm run typecheck` | pass |

Not tested in v1.1: a real browser (Chromium can't be downloaded here; the jsdom smoke stubs WebGL), real Ollama/OpenAI, the relay WebSocket from a real browser, a real Claude Code/Codex hookup to agentroom_mcp.py.

## v1.0

| Suite | Result |
|---|---|
| core (Python) `pytest` | 71 passed, including the 2 pgvector tests run against real Postgres 16 + pgvector 0.6 (HNSW index, `<=>` recall) |
| gateway (Go) `go vet`, `go test -race` | clean, 26 passed |
| relay (Rust) `cargo clippy -D warnings`, `cargo test` | clean, 18 passed (12 integration on real sockets, 2 on the real binary) |
| web (Next.js) `npm test`, `npm run build`, `tsc --noEmit` | 23 passed, static export OK |
| full stack `tests/e2e/e2e.py` | 29/29 checks: real Postgres + pgvector, Go gateway binary, Rust relay binary, core serving the web export |
| DevOps | compose config (all ports 127.0.0.1), helm lint --strict + 3 renders + kubeconform 50/50, terraform fmt + validate, promtool check + 4 alert tests, hadolint, actionlint |

The 29 end-to-end checks:
- All three services are healthy, and 4 web pages load.
- Signup works, and the Solo plan blocks a 4th agent (402).
- `run_tests` blocks the agent until it is approved; the task then finishes.
- The Go gateway refuses a call over the cost cap (429 → `llm.refused`).
- A kickoff meeting ends with a written summary.
- Calls are metered.
- pgvector recalls memory for the role.
- Idle agents take breaks.
- Firing revokes the agent's connector, and the token is never returned.
- Another org can't see the agents or events (404).
- The relay delivered every database event in order, with no duplicates, only to its own tenant.
- `/metrics` works on core, gateway and relay.
- No secret appears in any service log.

## Not tested yet
- Real Ollama or OpenAI answers (only the deterministic mock provider and fake servers were used).
- `docker build`, `docker compose up`, `helm install` and `terraform apply` (no Docker daemon or cluster here).
- A real browser. The demo screenshot was rendered with jsdom + WeasyPrint, so play/pause, the scrubber, console forms and keyboard use haven't been clicked by hand.
- Grafana drawing the dashboard, and the GitHub Actions runs themselves.
- Anything on nova.

## Known v1 limits
- One replica each for core, gateway and relay: the gateway's cost ledger and the relay's buffer are in memory, and core runs agent loops in-process.
- Tool sandboxing is path-level, and runs as the core's user. Docker + seccomp per agent is v2.
  - `AGENTROOM_ALLOW_MCP_STDIO` is off outside dev mode because of this.
- There is no login rate limit, logout or session revocation yet, and no real billing. The plan switch is a dev/admin endpoint (`AGENTROOM_ALLOW_PLAN_SWITCH=0` turns it off).
