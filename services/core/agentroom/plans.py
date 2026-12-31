"""Plans (CONTRACTS §5) and enforcement helpers. Quantity/feature limits -> 402, provider not allowed -> 403."""
from __future__ import annotations

from fastapi import HTTPException

PLANS: dict[str, dict] = {
    "solo": {"offices": 1, "agents": 3, "providers": ["ollama", "mock", "gemini"], "connectors": False,
             "byo_keys": False, "shared_catalogs": False, "audit_export": False, "sso": False},
    "pro": {"offices": 3, "agents": 15, "providers": ["ollama", "mock", "openai", "gemini"], "connectors": True,
            "byo_keys": True, "shared_catalogs": False, "audit_export": False, "sso": False},
    "team": {"offices": 10, "agents": 100, "providers": ["ollama", "mock", "openai", "gemini"], "connectors": True,
             "byo_keys": True, "shared_catalogs": True, "audit_export": True, "sso": "stub"},
}


def limits_for(plan: str) -> dict:
    return PLANS.get(plan, PLANS["solo"])


def _upgrade(msg: str) -> HTTPException:
    return HTTPException(status_code=402, detail=msg)


def enforce_agents(plan: str, active_agents: int) -> None:
    cap = limits_for(plan)["agents"]
    if active_agents >= cap:
        raise _upgrade(f"The {plan} plan allows {cap} agents (fired agents don't count). Fire one or upgrade.")


def enforce_offices(plan: str, offices: int) -> None:
    cap = limits_for(plan)["offices"]
    if offices >= cap:
        raise _upgrade(f"The {plan} plan allows {cap} office(s). Upgrade to add more.")


def provider_allowed(plan: str, provider: str) -> bool:
    return provider in limits_for(plan)["providers"]


def enforce_provider(plan: str, provider: str) -> None:
    if not provider_allowed(plan, provider):
        allowed = ", ".join(limits_for(plan)["providers"])
        raise HTTPException(status_code=403, detail=f"Provider '{provider}' is not allowed on the {plan} plan "
                                                    f"(allowed: {allowed}).")


def enforce_connectors(plan: str) -> None:
    if not limits_for(plan)["connectors"]:
        raise _upgrade(f"Connectors need the pro or team plan (current: {plan}).")


def enforce_byo_keys(plan: str) -> None:
    if not limits_for(plan)["byo_keys"]:
        raise _upgrade(f"Bring-your-own API keys need the pro or team plan (current: {plan}).")


def enforce_audit_export(plan: str) -> None:
    if not limits_for(plan)["audit_export"]:
        raise _upgrade(f"Audit export needs the team plan (current: {plan}).")
