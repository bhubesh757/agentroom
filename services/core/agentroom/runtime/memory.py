"""Agent memory keyed by role (CONTRACTS §6). pgvector cosine search on Postgres,
cosine in Python on SQLite."""
from __future__ import annotations

import json
import math

from sqlalchemy import insert, select, text
from sqlalchemy.engine import Engine

from .. import db


def cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na, nb = math.sqrt(sum(x * x for x in a)), math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def role_key(role: str) -> str:
    return " ".join(role.lower().split())


class Memory:
    def __init__(self, engine: Engine, gateway, provider: str = "mock", model: str = "nomic-embed-text"):
        self.engine = engine
        self.gateway = gateway
        self.provider = provider
        self.model = model

    async def _embed(self, text_: str) -> list[float]:
        vecs = await self.gateway.embed([text_], provider=self.provider, model=self.model)
        return vecs[0]

    async def save(self, tenant_id: str, role_key_: str, agent_id: str | None, kind: str, text_: str) -> int:
        vec = await self._embed(text_)
        with self.engine.begin() as conn:
            res = conn.execute(insert(db.agent_memory).values(
                tenant_id=tenant_id, role_key=role_key_, agent_id=agent_id, kind=kind, text=text_[:4000],
                embedding=vec, created_at=db.utcnow()))
            return int(res.inserted_primary_key[0])

    async def recall(self, tenant_id: str, role_key_: str, query: str, k: int = 3) -> list[dict]:
        vec = await self._embed(query)
        if self.engine.dialect.name == "postgresql":
            sql = text(
                "SELECT id, agent_id, kind, text, created_at, 1 - (embedding <=> CAST(:q AS vector)) AS score "
                "FROM agent_memory WHERE tenant_id = :t AND role_key = :r "
                "ORDER BY embedding <=> CAST(:q AS vector) LIMIT :k")
            with self.engine.connect() as conn:
                rows = conn.execute(sql, {"q": json.dumps(vec), "t": tenant_id, "r": role_key_, "k": k}).all()
            return [{"id": r.id, "agent_id": r.agent_id, "kind": r.kind, "text": r.text,
                     "created_at": db.iso(r.created_at), "score": round(float(r.score), 4)} for r in rows]
        q = select(db.agent_memory).where(db.agent_memory.c.tenant_id == tenant_id,
                                          db.agent_memory.c.role_key == role_key_)
        with self.engine.connect() as conn:
            rows = conn.execute(q).all()
        scored = sorted(((cosine(vec, r.embedding), r) for r in rows), key=lambda t: (-t[0], -t[1].id))
        return [{"id": r.id, "agent_id": r.agent_id, "kind": r.kind, "text": r.text,
                 "created_at": db.iso(r.created_at), "score": round(s, 4)} for s, r in scored[:k]]
