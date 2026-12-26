"""The Core service container: settings, DB, event bus, crypto, gateway, memory and runtime."""
from __future__ import annotations

import logging

import httpx
from sqlalchemy import select, update

from . import db
from .config import Settings
from .events import EventBus
from .metrics import Metrics
from .runtime.gateway_client import HttpGateway, InProcessMockGateway
from .runtime.memory import Memory
from .security import Crypto

log = logging.getLogger("agentroom")


class Core:
    def __init__(self, settings: Settings, gateway=None, relay_http: httpx.AsyncClient | None = None):
        from .runtime.manager import RuntimeManager  # avoid import cycle

        self.settings = settings
        self.engine = db.make_engine(settings.database_url)
        db.init_db(self.engine)
        self.metrics = Metrics()
        self.bus = EventBus(self.engine, self.metrics, settings.relay_url, settings.relay_publish_secret, relay_http)
        self.crypto = Crypto(settings.secret_key, settings.relay_jwt_secret)
        if gateway is None:
            gateway = (HttpGateway(settings.gateway_url, settings.gateway_secret) if settings.gateway_url
                       else InProcessMockGateway())
        self.gateway = gateway
        self.memory = Memory(self.engine, gateway, settings.embed_provider, settings.embed_model)
        self.runtime = RuntimeManager(self)

    async def start(self) -> None:
        if isinstance(self.gateway, InProcessMockGateway):
            log.info("GATEWAY_URL not set: using the in-process mock gateway (no real LLM calls)")
        await self.runtime.start_all()

    async def stop(self) -> None:
        await self.runtime.stop_all()
        await self.bus.close()
        await self.gateway.close()
        self.engine.dispose()

    # ---- small DB helpers used by the runtime and the API
    def one(self, table, **where) -> dict | None:
        q = select(table)
        for k, v in where.items():
            q = q.where(table.c[k] == v)
        with self.engine.connect() as conn:
            return db.row_dict(conn.execute(q).first())

    def update(self, table, row_id: str, **values) -> None:
        with self.engine.begin() as conn:
            conn.execute(update(table).where(table.c.id == row_id).values(**values))

    def plan_of(self, tenant_id: str) -> str:
        org = self.one(db.orgs, id=tenant_id)
        return org["plan"] if org else "solo"

    def agent(self, agent_id: str) -> dict | None:
        return self.one(db.agents, id=agent_id)

    def decrypt_key(self, tenant_id: str, key_id: str | None) -> dict | None:
        if not key_id:
            return None
        row = self.one(db.api_keys, id=key_id, tenant_id=tenant_id)
        if not row:
            return None
        return {"base_url": row["base_url"], "api_key": self.crypto.decrypt(row["key_enc"])}

    def connector_tokens(self, agent_id: str) -> dict[str, str]:
        """Active (non-revoked) connector tokens granted to this agent, by connector name."""
        q = (select(db.connectors.c.name, db.connectors.c.token_enc)
             .join(db.agent_connectors, db.agent_connectors.c.connector_id == db.connectors.c.id)
             .where(db.agent_connectors.c.agent_id == agent_id, db.agent_connectors.c.revoked.is_(False),
                    db.connectors.c.revoked.is_(False)))
        with self.engine.connect() as conn:
            rows = conn.execute(q).all()
        out = {}
        for name, enc in rows:
            tok = self.crypto.decrypt(enc)
            if tok is not None:
                out[name] = tok
        return out
