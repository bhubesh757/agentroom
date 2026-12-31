"""Settings from environment variables. Secrets are never logged or printed."""
from __future__ import annotations

import logging
import os
import secrets
from dataclasses import dataclass, field, replace
from pathlib import Path

log = logging.getLogger("agentroom")

_DEFAULT_WEB_DIST = Path(__file__).resolve().parents[3] / "web" / "out"


def _bool(v: str | None) -> bool:
    return (v or "").strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    database_url: str = "sqlite:///./agentroom.db"
    gateway_url: str | None = None          # unset => in-process mock gateway
    gateway_secret: str = field(default="", repr=False)
    relay_url: str | None = None            # unset => no publish
    relay_publish_secret: str = field(default="", repr=False)
    relay_jwt_secret: str = field(default="", repr=False)
    relay_public_url: str | None = None
    secret_key: str = field(default="", repr=False)
    dev: bool = False
    workspace_root: str = "./workspaces"
    break_after_idle_s: float = 60.0
    break_length_s: float = 30.0
    host: str = "127.0.0.1"
    port: int = 8400
    web_dist: str = str(_DEFAULT_WEB_DIST)
    cors_origins: tuple[str, ...] = ("http://127.0.0.1:3000", "http://localhost:3000")
    allow_mcp_stdio: bool = False           # tenant-registered commands run on this host
    allow_plan_switch: bool = True          # POST /api/org/plan (dev/admin switch; no billing in v1)
    gemini_server_key: bool = False         # the gateway holds GEMINI_API_KEY, so agents need no key_id
    llm_retry_delays: tuple[float, ...] = (5.0, 20.0, 45.0)  # backoff on provider 429 / 503
    embed_provider: str = "mock"
    embed_model: str = "nomic-embed-text"
    approval_poll_s: float = 1.0

    @classmethod
    def from_env(cls, env: dict[str, str] | None = None) -> "Settings":
        e = os.environ if env is None else env
        dev = _bool(e.get("AGENTROOM_DEV"))
        secret_key = e.get("AGENTROOM_SECRET_KEY", "")
        if not secret_key:
            if not dev:
                raise RuntimeError(
                    "AGENTROOM_SECRET_KEY is required (set AGENTROOM_DEV=1 for a random per-process dev key)"
                )
            log.warning("AGENTROOM_DEV=1 and no AGENTROOM_SECRET_KEY: using a random per-process key; "
                        "sessions and encrypted secrets will not survive a restart")
            secret_key = secrets.token_urlsafe(48)
        relay_jwt = e.get("RELAY_JWT_SECRET", "")
        if not relay_jwt and dev:
            relay_jwt = secrets.token_urlsafe(32)
        cors = e.get("CORS_ORIGINS")
        return cls(
            database_url=e.get("DATABASE_URL", cls.database_url),
            gateway_url=e.get("GATEWAY_URL") or None,
            gateway_secret=e.get("GATEWAY_SECRET", ""),
            relay_url=e.get("RELAY_URL") or None,
            relay_publish_secret=e.get("RELAY_PUBLISH_SECRET", ""),
            relay_jwt_secret=relay_jwt,
            relay_public_url=e.get("RELAY_PUBLIC_URL") or None,
            secret_key=secret_key,
            dev=dev,
            workspace_root=e.get("WORKSPACE_ROOT", cls.workspace_root),
            break_after_idle_s=float(e.get("BREAK_AFTER_IDLE_S", cls.break_after_idle_s)),
            break_length_s=float(e.get("BREAK_LENGTH_S", cls.break_length_s)),
            host=e.get("HOST", cls.host),
            port=int(e.get("PORT", cls.port)),
            web_dist=e.get("WEB_DIST", cls.web_dist),
            cors_origins=tuple(o.strip() for o in cors.split(",") if o.strip()) if cors else cls.cors_origins,
            allow_mcp_stdio=_bool(e.get("AGENTROOM_ALLOW_MCP_STDIO")) or dev,
            allow_plan_switch=_bool(e.get("AGENTROOM_ALLOW_PLAN_SWITCH", "1")),
            gemini_server_key=_bool(e.get("AGENTROOM_GEMINI_SERVER_KEY")),
            embed_provider=e.get("EMBED_PROVIDER", cls.embed_provider),
            embed_model=e.get("EMBED_MODEL", cls.embed_model),
        )

    def with_(self, **kw) -> "Settings":
        return replace(self, **kw)
