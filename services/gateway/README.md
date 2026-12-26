# AgentRoom LLM gateway (Go)

One place that knows model prices, checks each agent's daily cost cap **before**
any upstream call, meters tokens per (tenant, agent, UTC day), and serves
embeddings. Spec: `docs/CONTRACTS.md` §3. Standard library only (Go 1.27),
module `agentroom/gateway`.

```
cmd/gateway/main.go          entry point, env, graceful shutdown
internal/api/                HTTP handlers, auth, validation, cap + fallback flow
internal/providers/          ollama, openai (OpenAI-compatible), mock, hash embedding
internal/ledger/             per (tenant, agent, day) spend, reservations, JSON snapshot
internal/prices/             prices.json (embedded) + PRICES_PATH override
internal/metrics/            hand-written Prometheus text output
```

## Run

```sh
cd services/gateway
go test ./... -race
GATEWAY_SECRET=dev-only-change-me go run ./cmd/gateway
# → {"msg":"gateway listening","addr":"127.0.0.1:8402"}
```

| Env | Default | Meaning |
|---|---|---|
| `GATEWAY_SECRET` | (required) | Bearer secret for `/v1/*`. Empty → refuses to start (exit 1). |
| `GATEWAY_ADDR` | `127.0.0.1:8402` | Listen address. Keep it on loopback. |
| `GATEWAY_LEDGER_PATH` | `gateway-ledger.json` (cwd) | Ledger snapshot (JSON, atomic temp+rename on every settled call, loaded at start, rows older than 35 days dropped). |
| `PRICES_PATH` | (embedded `internal/prices/prices.json`) | Replace the price table. A missing `"*"` entry gets 1.00/3.00. |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | Default Ollama base URL (`base_url` in a request overrides). |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | Default OpenAI-compatible base URL. |

Logs are JSON lines on stderr with tenant, agent, provider, model, status,
tokens, cost and latency only. The `api_key`, `GATEWAY_SECRET`, message
contents and upstream error text are never logged (a test captures the log
output and checks this). Upstream error detail returned in a 502 has the
api_key redacted and never contains the request URL.

Server limits: 1 MiB request body (413 above), ReadHeaderTimeout 10 s,
ReadTimeout 30 s, WriteTimeout 300 s (primary 120 s + fallback 120 s),
IdleTimeout 120 s. Upstream: chat 120 s, embed 60 s, redirects not followed,
only `http(s)` base URLs accepted.

## API (curl)

```sh
S=dev-only-change-me
curl -s 127.0.0.1:8402/healthz                       # {"ok":true}

curl -s -H "Authorization: Bearer $S" 127.0.0.1:8402/v1/chat -d '{
  "tenant_id":"org_1","agent_id":"ag_1","provider":"mock","model":"mock",
  "messages":[{"role":"system","content":"You are Coder.\nTOOLS: write_file, run_tests"},
              {"role":"user","content":"Write add(a, b)"}],
  "max_tokens":512,"cap_usd_per_day":1.0}'
# {"content":"{\"thought\":\"step 0\",\"tool\":\"write_file\",...}","provider":"mock","model":"mock",
#  "tokens_in":...,"tokens_out":...,"cost_usd":...,"latency_ms":0,"spent_today_usd":...,"used_fallback":false}

# Ollama with a mock fallback
curl -s -H "Authorization: Bearer $S" 127.0.0.1:8402/v1/chat -d '{
  "tenant_id":"org_1","agent_id":"ag_1","provider":"ollama","model":"qwen3.5:9b",
  "messages":[{"role":"user","content":"MEETING: who does what?"}],
  "max_tokens":256,"cap_usd_per_day":0,
  "fallback":{"provider":"mock","model":"mock"}}'

curl -s -H "Authorization: Bearer $S" 127.0.0.1:8402/v1/embed \
  -d '{"provider":"mock","model":"nomic-embed-text","input":["add two numbers","hello"]}'
# {"dim":768,"embeddings":[[...768...],[...768...]]}

curl -s -H "Authorization: Bearer $S" "127.0.0.1:8402/v1/usage?tenant_id=org_1"
# {"agents":[{"agent_id":"ag_1","spent_usd":...,"tokens_in":...,"tokens_out":...,"calls":1}],"day":"2026-12-25"}

curl -s 127.0.0.1:8402/metrics
```

Status codes: 200, 400 `{"error":"bad_request","detail"}`, 401
`{"error":"unauthorized"}`, 405, 413, 429
`{"error":"cost_cap","spent_today_usd","cap_usd","estimate_usd"}`, 502
`{"error":"upstream","detail"}`. `/healthz` and `/metrics` need no auth.

## Cost cap and metering (decisions)

* **Estimate** = `ceil(prompt_chars/4) * in_price + max_tokens * out_price`
  (USD per 1M tokens). `prompt_chars` counts Unicode code points (Python
  `len()`), summed over every message's content. `max_tokens` missing or 0 →
  512; allowed 1..131072.
* **Check**: refuse with 429 when `spent_today + estimate > cap`. So
  `cap_usd_per_day: 0` means "free models only" (ollama, price 0, passes;
  mock/openai are refused). `cap_usd_per_day` missing → 400 (no implicit
  "unlimited"); negative → 400.
* The cap is per **(tenant_id, agent_id, UTC day)**; core sends the agent's
  `limits.max_cost_usd_per_day`.
* **Reservations**: the estimate is reserved atomically with the check, so
  parallel calls for one agent cannot all slip under the cap. After the call
  the reservation is replaced by the actual cost; on failure it is released
  (failed calls cost nothing). `spent_today_usd` includes in-flight
  reservations of other calls.
* **Actual cost** uses the provider's token counts (`prompt_eval_count` /
  `eval_count` for Ollama, `usage.prompt_tokens` / `completion_tokens` for
  OpenAI) when > 0, else chars/4 rounded up (min 1). Costs are rounded to
  1e-10 USD. The actual can exceed the estimate if a provider's tokenizer is
  much denser than chars/4 (e.g. Tamil text); the next call then sees the
  higher spend.
* **Fallback** is tried only when the primary fails with a network error,
  timeout, 5xx, 429 or invalid JSON. A 4xx such as a wrong BYO key or unknown
  model returns 502 right away (fixing config beats silently paying another
  provider). The fallback is cap-checked with its own price. If it does not
  fit, the answer is **502** (the primary's failure is the real problem) with
  `detail` saying `fallback <provider> skipped: cost cap (...)`, and
  `agentroom_gateway_cap_refusals_total` is incremented. If the primary
  itself does not fit the cap → 429 immediately, the fallback is not tried.
* `latency_ms` in a 200 is the wall time of all upstream work for the request
  (including a failed primary). The histogram records each upstream call
  separately, labelled by provider.
* Embeddings are not capped or metered in the ledger (v1).

## Prices (`internal/prices/prices.json`)

Lookup order `provider/model` → `provider/*` → `*`. USD per 1M tokens:
`ollama/*` 0/0, `mock/*` 0.50/1.50, `openai/gpt-4o-mini` 0.15/0.60, `*`
1.00/3.00.

## Providers

* **ollama**: `POST {base}/api/chat` `{model, messages, stream:false,
  options:{num_predict:max_tokens}}`; a leading `<think>…</think>` block from
  reasoning models is stripped from `content`. Embed: `POST {base}/api/embed
  {model, input:[...]}`. The api_key, if given, is sent as Bearer (for
  proxies).
* **openai** (any OpenAI-compatible server): `POST {base}/chat/completions
  {model, messages, max_tokens}` and `POST {base}/embeddings {model, input}`
  with `Authorization: Bearer <api_key>` (header omitted if no key, for local
  servers). Embeddings are ordered by `index`.
* **mock**: no network, deterministic (below).

### Mock chat

Let `last` = content of the last message with role `user` (exact prefix
match, no trimming):

1. `last` starts with `MEETING:` → `I'll take my part and report back.`
2. starts with `SUMMARIZE:` → `"Summary: " + first 200 code points of
   strip(last[len("SUMMARIZE:"):])` (leading/trailing whitespace stripped).
3. otherwise `tools` = the first line, in any `system` message, that starts
   with `TOOLS:` after trimming, split on `,`, each trimmed, empties dropped.
   `k` = number of `assistant` messages. If `k < len(tools)` →
   `{"thought":"step k","tool":tools[k],"args":CANNED[tool] or {}}` else
   `{"thought":"done","final":"Finished: used " + ", ".join(tools)}`.
   Compact JSON, key order as shown, no HTML escaping. CANNED is exactly the
   table in CONTRACTS §3.
4. tokens_in = ceil(prompt code points / 4), tokens_out = ceil(reply code
   points / 4), each min 1. Priced at mock 0.50/1.50.

### Mock embedding (the Python in-process mock must match bit for bit)

1. `b = text.encode("utf-8")`, then lowercase ASCII `A-Z` only
   (Python `bytes.lower()`).
2. Tokens = maximal runs of bytes in `[a-z0-9]` or `>= 0x80`; every other byte
   is a separator (so Tamil and other non-ASCII scripts stay inside tokens).
   Python: `re.findall(rb"[a-z0-9\x80-\xff]+", b)`.
3. Features = all unigrams in order, then bigrams `tok[i] + b" " + tok[i+1]`.
4. For each feature: `h = FNV-1a 64` over its bytes (offset basis
   `0xcbf29ce484222325`, prime `0x100000001b3`, xor then multiply mod 2^64).
   `index = h % 768`; `sign = -1.0 if (h >> 63) & 1 else +1.0`;
   `v[index] += sign`.
5. `n = sqrt(sum(x*x))`; if `n == 0` (no tokens, or features cancelled out)
   return `e0 = [1.0, 0, 0, ...]`; else `v[i] / n`.

Reference Python (verified to give identical vectors):

```python
import math, re
def fnv1a64(b):
    h = 0xcbf29ce484222325
    for c in b:
        h ^= c; h = (h * 0x100000001b3) & 0xFFFFFFFFFFFFFFFF
    return h
def mock_embed(text, dim=768):
    toks = re.findall(rb"[a-z0-9\x80-\xff]+", text.encode("utf-8").lower())
    feats = toks + [a + b" " + b for a, b in zip(toks, toks[1:])]
    v = [0.0] * dim
    for f in feats:
        h = fnv1a64(f)
        v[h % dim] += -1.0 if h >> 63 else 1.0
    n = math.sqrt(sum(x * x for x in v))
    if n == 0:
        v[0] = 1.0
        return v
    return [x / n for x in v]
```

Test vectors (pinned in `TestHashEmbedPinned`). The vectors are sparse, so
the first 5 values are zero; the non-zero entries are what to compare:

| text | first 5 values | non-zero (index: value) |
|---|---|---|
| `"add two numbers"` | `[0, 0, 0, 0, 0]` | 340: -0.4472135954999579, 470: -0.4472135954999579, 521: 0.4472135954999579, 699: -0.4472135954999579, 713: -0.4472135954999579 |
| `"hello"` | `[0, 0, 0, 0, 0]` | 267: -1.0 |
| `""` | `[1, 0, 0, 0, 0]` | 0: 1.0 |
| `"தமிழ் hello"` | `[0, 0, 0, 0, 0]` | 267, 580, 748: -0.5773502691896258 each |

Feature hashes for checking step 4: `fnv1a64("hello") = 11831194018420276491`
(idx 267, sign -1); `"add"` = 16648614959733859924 (idx 340, -1); `"two"` =
6274872286310602505 (idx 521, +1); `"add two"` = 18239657827437502166 (idx
470, -1).

## Metrics

`agentroom_gateway_calls_total{provider,status="ok"|"error"}` (each upstream
chat call, fallback included), `agentroom_gateway_embed_calls_total{provider,status}`,
`agentroom_gateway_cost_usd_total{tenant}`, `agentroom_gateway_cap_refusals_total`,
`agentroom_gateway_latency_ms_bucket{provider,le}` / `_sum` / `_count`
(buckets 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, 60000, 120000 ms).

## Not tested yet

Real Ollama and real OpenAI (only httptest fakes), Ollama versions that put
reasoning in a separate `thinking` field, behaviour under real 120 s
timeouts, and the Docker image (DevOps owns the Dockerfile).
