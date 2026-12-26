# agentroom-relay

Realtime WebSocket fan-out for AgentRoom v1 (Rust, axum 0.8 + tokio). Spec: `docs/CONTRACTS.md` section 4.

The core (Python) commits each event to Postgres, then POSTs it here. The relay keeps the last
1000 events per tenant in memory and pushes each event to that tenant's browsers only. It never
reads the database: Postgres stays the source of truth and the core's `GET /api/events` is the
recovery path, so the relay can restart or scale on its own.

## Run

```bash
export RELAY_PUBLISH_SECRET=dev-publish-secret   # required, non-empty (core -> relay)
export RELAY_JWT_SECRET=dev-jwt-secret           # required, non-empty (core signs, relay verifies)
export RELAY_ADDR=127.0.0.1:8401                 # optional, this is the default
cargo run --release
```

| Env | Default | Notes |
|---|---|---|
| `RELAY_ADDR` | `127.0.0.1:8401` | Loopback by default. Never bind 0.0.0.0 outside a container network. |
| `RELAY_PUBLISH_SECRET` | none | Required. Missing or blank: exits with code 2. |
| `RELAY_JWT_SECRET` | none | Required. Missing or blank: exits with code 2. |
| `RUST_LOG` | `info` | `debug` adds per-publish counts. |

SIGTERM or Ctrl-C: stops accepting, sends every open socket a close frame (1001 "relay shutting down"),
waits up to 5 s for them, exits 0.

Logs carry connection ids, tenant ids and counts only. Secrets, tokens, URLs with tokens and event
payloads are never logged.

## API

### `POST /internal/publish` (core only)
Header `X-Relay-Secret: $RELAY_PUBLISH_SECRET` (constant-time compare). Body: one Event, or
`{"events":[Event, ...]}` (events may belong to different tenants). Max body 1 MiB.

| Status | When |
|---|---|
| 204 | accepted |
| 400 | bad JSON, or any event lacks a non-empty string `tenant_id` or an integer `id` (whole batch rejected, nothing published) |
| 401 | missing or wrong secret |
| 413 | body over 1 MiB |

Publishing is idempotent: an event whose `id` is still in its tenant's buffer is dropped, so the core
may retry a failed publish safely. The event JSON is passed to browsers as-is (re-serialised compactly).

### `GET /ws?token=<JWT>&since=<id>` (browser)
- The token is checked before the upgrade. Missing, malformed, wrong key, non-HS256, expired
  (5 s leeway), no `exp`, or no/empty `tenant_id`: HTTP 401, no WebSocket.
- `since` (integer): first replays buffered events of that tenant with `id > since`, oldest first, then
  streams live ones. Without `since`: live only (load history from the core's `/api/events` first, then
  connect with `since=<last id you have>`).
- The handoff is gap-free and duplicate-free: subscribe and snapshot happen under the same lock that
  publish uses, and live ids at or below the last replayed id are skipped.
- Each event is one text frame (the event JSON). The relay sends a Ping every 25 s. Anything the client
  sends is ignored (inbound frames capped at 64 KiB).
- Slow consumer: if the client falls more than 1024 events behind the live stream, it receives
  `{"type":"relay.resync","data":{"reason":"lagged"}}` and the socket closes with code 4000 "resync".
  The client should reload from `GET /api/events?since=<last id>` and reconnect. A single write that
  takes over 10 s also closes the socket.
- If `since` is older than the buffer holds (more than 1000 newer events), the replay starts at the
  oldest buffered event; clients that care should page `/api/events` first, as above.

### `GET /healthz` -> `{"ok":true}`

### `GET /metrics` (Prometheus text)
`agentroom_relay_connections` (gauge), `agentroom_relay_events_total` (counter, accepted events),
`agentroom_relay_auth_failures_total` (counter, bad publish secrets + rejected WS tokens), plus
`agentroom_relay_duplicate_events_total`, `agentroom_relay_resyncs_total`, `agentroom_relay_tenants` (gauge).

## Example

```bash
# publish one event
curl -i -X POST http://127.0.0.1:8401/internal/publish \
  -H "X-Relay-Secret: $RELAY_PUBLISH_SECRET" -H 'content-type: application/json' \
  -d '{"id":42,"tenant_id":"org_ab12","office_id":"off_1","ts":"2026-12-25T14:30:00.123Z","agent_id":"ag_8f2c1","type":"agent.state","data":{"from":"idle","to":"thinking","reason":"task t_9"}}'

# get a token the way the core does (dev only; PyJWT)
TOKEN=$(python3 -c 'import jwt,time,os; print(jwt.encode({"sub":"user_1","tenant_id":"org_ab12","exp":int(time.time())+300}, os.environ["RELAY_JWT_SECRET"], algorithm="HS256"))')

# watch the tenant's events (replays id > 0 first)
websocat "ws://127.0.0.1:8401/ws?token=$TOKEN&since=0"
```

## How the core signs tokens

`POST /api/auth/ws-token` on the core returns `{token, relay_url}`. The token is a JWT, HS256, signed
with `RELAY_JWT_SECRET`, claims:

```json
{"sub": "<user id>", "tenant_id": "<org id, same value as Event.tenant_id>", "exp": <unix seconds, now + 300>}
```

`exp` and `tenant_id` are required; `sub` is informational. Do not set `aud` (the relay does not
configure an audience, so a token carrying one is rejected). The tenant comes only from the signed
token, never from the query string, so a browser can only ever see its own tenant's events. A token is
checked once, at connect; an open socket outlives its 5-minute token, and the client fetches a new
token only to reconnect.

## Develop

```bash
cargo clippy --all-targets -- -D warnings
cargo test        # unit tests + integration tests on ephemeral 127.0.0.1 ports + binary tests
```

Memory: about tenants x 1000 x average event size (a few hundred bytes), plus 1024 slots per tenant channel.
