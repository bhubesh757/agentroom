"""Client for the Go LLM gateway (CONTRACTS §3) and an in-process mock with identical behaviour,
used when GATEWAY_URL is unset (tests, the zero-setup demo)."""
from __future__ import annotations

import json
import math
import re
import time
from collections import defaultdict
from datetime import datetime, timezone

import httpx

EMBED_DIM = 768

# USD per 1M tokens (in, out). Mirrors services/gateway prices.json defaults.
DEFAULT_PRICES = {"ollama/*": (0.0, 0.0), "mock/*": (0.50, 1.50), "openai/gpt-4o-mini": (0.15, 0.60),
                  "gemini/gemini-3.8-flash": (1.50, 7.50), "gemini/gemini-helium": (1.50, 7.50),
                  "gemini/gemini-3.5-flash-lite": (0.30, 2.50), "gemini/*": (4.00, 20.00)}
FALLBACK_PRICE = (1.00, 3.00)

CANNED_ARGS = {
    "write_file": {"path": "hello.py", "content": "def add(a, b):\n    return a + b\n"},
    "read_file": {"path": "hello.py"},
    "list_files": {},
    "search": {"query": "add"},
    "run_tests": {},
    "send_email": {"to": "team@example.com", "subject": "Status", "body": "Task finished."},
}


MOCK_PLAN = ('{"steps":[{"title":"Design","description":"Write the design notes.","depends_on":[]},'
             '{"title":"Build","description":"Build it from the design.","depends_on":[1]},'
             '{"title":"Review","description":"Review the build.","depends_on":[2]}]}')


class GatewayError(Exception):
    def __init__(self, status: int, body: dict):
        super().__init__(f"gateway {status}: {body.get('error')}")
        self.status = status
        self.body = body

    @property
    def is_cost_cap(self) -> bool:
        return self.status == 429 and self.body.get("error") == "cost_cap"


def price_for(provider: str, model: str, prices: dict | None = None) -> tuple[float, float]:
    prices = prices or DEFAULT_PRICES
    return prices.get(f"{provider}/{model}") or prices.get(f"{provider}/*") or FALLBACK_PRICE


def tokens_of(chars: int) -> int:
    return max(1, math.ceil(chars / 4))


def _fnv1a64(b: bytes) -> int:
    h = 0xCBF29CE484222325
    for c in b:
        h ^= c
        h = (h * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    return h


def mock_embed(text: str) -> list[float]:
    """Deterministic 768-dim unit vector, bit-identical to the Go gateway's mock
    (services/gateway/README.md "Mock embedding"): tokens are runs of [a-z0-9] or bytes >= 0x80
    in the ASCII-lowercased UTF-8 text; features = unigrams then bigrams; FNV-1a 64;
    index = h % 768; sign = -1 if bit 63 else +1; L2-normalise; empty -> e0."""
    toks = re.findall(rb"[a-z0-9\x80-\xff]+", text.encode("utf-8").lower())
    feats = toks + [a + b" " + b for a, b in zip(toks, toks[1:])]
    v = [0.0] * EMBED_DIM
    for f in feats:
        h = _fnv1a64(f)
        v[h % EMBED_DIM] += -1.0 if h >> 63 else 1.0
    n = math.sqrt(sum(x * x for x in v))
    if n == 0:
        v[0] = 1.0
        return v
    return [x / n for x in v]


def mock_reply(messages: list[dict]) -> str:
    last_user = next((m["content"] for m in reversed(messages) if m.get("role") == "user"), "")
    if last_user.startswith("PLAN:"):
        return MOCK_PLAN
    if last_user.startswith("MEETING:"):
        return "I'll take my part and report back."
    if last_user.startswith("SUMMARIZE:"):
        return "Summary: " + last_user[len("SUMMARIZE:"):].strip()[:200]
    tools: list[str] = []
    systems = [m.get("content", "") for m in messages if m.get("role") == "system"]
    line = next((ln.strip() for c in systems for ln in c.splitlines() if ln.strip().startswith("TOOLS:")), None)
    if line is not None:
        tools = [t.strip() for t in line[len("TOOLS:"):].split(",") if t.strip()]
    k = sum(1 for m in messages if m.get("role") == "assistant")
    if k < len(tools):
        tool = tools[k]
        return _compact({"thought": f"step {k}", "tool": tool, "args": CANNED_ARGS.get(tool, {})})
    return _compact({"thought": "done", "final": "Finished: used " + ", ".join(tools)})


def _compact(obj) -> str:
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False)


def _today() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


class InProcessMockGateway:
    """Same request/response shapes and cost-cap rules as the Go gateway, answering every
    provider with the deterministic mock (no network). Costs use the requested provider's price."""

    def __init__(self, prices: dict | None = None):
        self.prices = prices or DEFAULT_PRICES
        # (tenant, agent, day) -> {spent_usd, tokens_in, tokens_out, calls}
        self.ledger: dict[tuple[str, str, str], dict] = defaultdict(
            lambda: {"spent_usd": 0.0, "tokens_in": 0, "tokens_out": 0, "calls": 0})

    async def chat(self, req: dict) -> dict:
        t0 = time.monotonic()
        messages = req.get("messages")
        provider, model = req.get("provider"), req.get("model") or ""
        if not isinstance(messages, list) or not messages or provider not in ("ollama", "openai", "gemini", "mock"):
            raise GatewayError(400, {"error": "bad_request", "detail": "messages and a known provider are required"})
        tenant, agent, day = req.get("tenant_id", ""), req.get("agent_id", ""), _today()
        key = (tenant, agent, day)
        spent = self.ledger[key]["spent_usd"] if key in self.ledger else 0.0
        p_in, p_out = price_for(provider, model, self.prices)
        prompt_chars = sum(len(m.get("content", "")) for m in messages)
        max_tokens = int(req.get("max_tokens") or 512)
        cap = req.get("cap_usd_per_day")
        if cap is None or float(cap) < 0:
            raise GatewayError(400, {"error": "bad_request", "detail": "cap_usd_per_day is required and >= 0"})
        estimate = math.ceil(prompt_chars / 4) * p_in / 1e6 + max_tokens * p_out / 1e6
        if spent + estimate > float(cap):
            raise GatewayError(429, {"error": "cost_cap", "spent_today_usd": round(spent, 10),
                                     "cap_usd": float(cap), "estimate_usd": round(estimate, 10)})
        content = mock_reply(messages)
        t_in, t_out = tokens_of(prompt_chars), tokens_of(len(content))
        cost = round(t_in * p_in / 1e6 + t_out * p_out / 1e6, 10)
        entry = self.ledger[key]
        entry["spent_usd"] += cost
        entry["tokens_in"] += t_in
        entry["tokens_out"] += t_out
        entry["calls"] += 1
        return {"content": content, "provider": provider, "model": model, "tokens_in": t_in, "tokens_out": t_out,
                "cost_usd": round(cost, 10), "latency_ms": int((time.monotonic() - t0) * 1000),
                "spent_today_usd": round(entry["spent_usd"], 10), "used_fallback": False}

    async def embed(self, inputs: list[str], provider: str = "mock", model: str = "nomic-embed-text") -> list[list[float]]:
        return [mock_embed(t) for t in inputs]

    async def usage(self, tenant_id: str) -> dict:
        day = _today()
        agents = [{"agent_id": a, **{k: (round(v, 10) if k == "spent_usd" else v) for k, v in e.items()}}
                  for (t, a, d), e in self.ledger.items() if t == tenant_id and d == day]
        return {"day": day, "agents": agents}

    async def healthy(self) -> bool:
        return True  # in-process: always reachable

    async def close(self) -> None:
        pass


class HttpGateway:
    """Talks to services/gateway over HTTP with the shared bearer secret."""

    def __init__(self, base_url: str, secret: str, http: httpx.AsyncClient | None = None):
        self.base_url = base_url.rstrip("/")
        self._headers = {"Authorization": f"Bearer {secret}"}
        self._http = http or httpx.AsyncClient(timeout=120.0)

    def __repr__(self) -> str:
        return f"HttpGateway({self.base_url})"

    async def _post(self, path: str, body: dict) -> dict:
        try:
            r = await self._http.post(self.base_url + path, json=body, headers=self._headers)
        except httpx.HTTPError as exc:
            raise GatewayError(502, {"error": "upstream", "detail": f"gateway unreachable: {type(exc).__name__}"})
        try:
            data = r.json()
        except ValueError:
            data = {"error": "upstream", "detail": f"non-JSON reply ({r.status_code})"}
        if r.status_code != 200:
            raise GatewayError(r.status_code, data if isinstance(data, dict) else {"error": "upstream"})
        return data

    async def chat(self, req: dict) -> dict:
        return await self._post("/v1/chat", req)

    async def embed(self, inputs: list[str], provider: str = "mock", model: str = "nomic-embed-text") -> list[list[float]]:
        data = await self._post("/v1/embed", {"provider": provider, "model": model, "input": inputs})
        return data["embeddings"]

    async def usage(self, tenant_id: str) -> dict:
        try:
            r = await self._http.get(self.base_url + "/v1/usage", params={"tenant_id": tenant_id},
                                     headers=self._headers)
            r.raise_for_status()
            return r.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise GatewayError(502, {"error": "upstream", "detail": type(exc).__name__})

    async def healthy(self, timeout: float = 1.0) -> bool:
        """GET /healthz (no auth needed, none sent)."""
        try:
            r = await self._http.get(self.base_url + "/healthz", timeout=timeout)
            return 200 <= r.status_code < 300
        except httpx.HTTPError:
            return False

    async def close(self) -> None:
        await self._http.aclose()
