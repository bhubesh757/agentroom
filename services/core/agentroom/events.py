"""Append-only event log. Every append writes a row (global monotonic id), then publishes to the
relay in order (one background publisher, never blocks or crashes the caller) and notifies
in-process subscribers."""
from __future__ import annotations

import asyncio
import logging

import httpx
from sqlalchemy import insert, select
from sqlalchemy.engine import Engine

from . import db
from .metrics import Metrics

log = logging.getLogger("agentroom.events")

PUBLISH_TIMEOUT_S = 2.0


def event_dict(row) -> dict:
    m = row._mapping
    return {"id": int(m["id"]), "tenant_id": m["tenant_id"], "office_id": m["office_id"], "ts": db.iso(m["ts"]),
            "agent_id": m["agent_id"], "type": m["type"], "data": m["data"]}


class EventBus:
    def __init__(self, engine: Engine, metrics: Metrics, relay_url: str | None = None,
                 relay_secret: str = "", http: httpx.AsyncClient | None = None):
        self.engine = engine
        self.metrics = metrics
        self.relay_url = relay_url.rstrip("/") if relay_url else None
        self._relay_secret = relay_secret
        self._http = http
        self._outbox: asyncio.Queue | None = None
        self._publisher: asyncio.Task | None = None
        self._subscribers: set[asyncio.Queue] = set()

    # ---- write
    def append(self, tenant_id: str, type: str, data: dict, agent_id: str | None = None,
               office_id: str | None = None) -> dict:
        ts = db.utcnow()
        with self.engine.begin() as conn:
            res = conn.execute(insert(db.events).values(
                tenant_id=tenant_id, office_id=office_id, agent_id=agent_id, ts=ts, type=type, data=data))
            eid = int(res.inserted_primary_key[0])
        ev = {"id": eid, "tenant_id": tenant_id, "office_id": office_id, "ts": db.iso(ts),
              "agent_id": agent_id, "type": type, "data": data}
        self.metrics.events_total[type] += 1
        for q in list(self._subscribers):
            q.put_nowait(ev)
        self._queue_publish(ev)
        return ev

    # ---- read
    def list(self, tenant_id: str, since: int = 0, limit: int = 500, agent_id: str | None = None,
             types: list[str] | None = None) -> list[dict]:
        q = (select(db.events).where(db.events.c.tenant_id == tenant_id, db.events.c.id > since)
             .order_by(db.events.c.id).limit(limit))
        if agent_id:
            q = q.where(db.events.c.agent_id == agent_id)
        if types:
            q = q.where(db.events.c.type.in_(types))
        with self.engine.connect() as conn:
            return [event_dict(r) for r in conn.execute(q)]

    async def relay_healthy(self, timeout: float = 1.0) -> bool | None:
        """None when no relay is configured; else whether GET {RELAY_URL}/healthz answers 2xx."""
        if not self.relay_url:
            return None
        client = self._http or httpx.AsyncClient(timeout=timeout)
        try:
            r = await client.get(f"{self.relay_url}/healthz", timeout=timeout)
            return 200 <= r.status_code < 300
        except Exception:
            return False
        finally:
            if self._http is None:
                await client.aclose()

    # ---- in-process subscribers
    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue()
        self._subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        self._subscribers.discard(q)

    # ---- relay publish (ordered, fire-and-forget)
    def _queue_publish(self, ev: dict) -> None:
        if not self.relay_url:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return  # no loop (e.g. CLI init); the relay catches up via /api/events
        if self._outbox is None:
            self._outbox = asyncio.Queue()
        if self._publisher is None or self._publisher.done():
            self._publisher = loop.create_task(self._publish_loop())
        self._outbox.put_nowait(ev)

    async def _publish_loop(self) -> None:
        assert self._outbox is not None
        client = self._http or httpx.AsyncClient(timeout=PUBLISH_TIMEOUT_S)
        try:
            while True:
                batch = [await self._outbox.get()]
                while not self._outbox.empty() and len(batch) < 100:
                    batch.append(self._outbox.get_nowait())
                try:
                    r = await client.post(f"{self.relay_url}/internal/publish", json={"events": batch},
                                          headers={"X-Relay-Secret": self._relay_secret},
                                          timeout=PUBLISH_TIMEOUT_S)
                    if r.status_code >= 300:
                        raise httpx.HTTPStatusError(f"relay returned {r.status_code}", request=r.request, response=r)
                except Exception as exc:  # never crash the runtime because the relay is down
                    self.metrics.relay_publish_failures_total += 1
                    log.warning("relay publish failed (%d events): %s", len(batch), type(exc).__name__)
        finally:
            if self._http is None:
                await client.aclose()

    async def flush(self, timeout: float = 3.0) -> None:
        """Wait until queued publishes have been attempted (used by tests and shutdown)."""
        if self._outbox is None:
            return
        deadline = asyncio.get_running_loop().time() + timeout
        while not self._outbox.empty() and asyncio.get_running_loop().time() < deadline:
            await asyncio.sleep(0.02)
        await asyncio.sleep(0.05)

    async def close(self) -> None:
        await self.flush(1.0)
        if self._publisher:
            self._publisher.cancel()
            try:
                await self._publisher
            except (asyncio.CancelledError, Exception):
                pass
