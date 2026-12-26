"""Tiny in-process Prometheus counters (no client library needed)."""
from __future__ import annotations

from collections import Counter


class Metrics:
    def __init__(self) -> None:
        self.events_total: Counter[str] = Counter()
        self.llm_refusals_total = 0
        self.relay_publish_failures_total = 0

    def render(self, agents_by_status: dict[str, int], approvals_pending: int) -> str:
        lines = [
            "# HELP agentroom_core_events_total Events appended, by type.",
            "# TYPE agentroom_core_events_total counter",
        ]
        lines += [f'agentroom_core_events_total{{type="{t}"}} {n}' for t, n in sorted(self.events_total.items())]
        lines += ["# HELP agentroom_core_agents Agents by status.", "# TYPE agentroom_core_agents gauge"]
        lines += [f'agentroom_core_agents{{status="{s}"}} {n}' for s, n in sorted(agents_by_status.items())]
        lines += [
            "# HELP agentroom_core_approvals_pending Approvals waiting for a decision.",
            "# TYPE agentroom_core_approvals_pending gauge",
            f"agentroom_core_approvals_pending {approvals_pending}",
            "# HELP agentroom_core_llm_refusals_total LLM calls refused (cost cap, plan, upstream).",
            "# TYPE agentroom_core_llm_refusals_total counter",
            f"agentroom_core_llm_refusals_total {self.llm_refusals_total}",
            "# HELP agentroom_core_relay_publish_failures_total Failed publishes to the relay.",
            "# TYPE agentroom_core_relay_publish_failures_total counter",
            f"agentroom_core_relay_publish_failures_total {self.relay_publish_failures_total}",
        ]
        return "\n".join(lines) + "\n"
