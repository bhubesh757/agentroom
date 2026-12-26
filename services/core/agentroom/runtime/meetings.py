"""Meetings: every attendee goes in_meeting, speaks once (MEETING: turn), then one SUMMARIZE:
call writes the summary, which is saved as an event and as memory for each attendee's role."""
from __future__ import annotations

import logging
import re
import time
from contextlib import AsyncExitStack

from .. import db

log = logging.getLogger("agentroom.meetings")


def _system(agent: dict) -> str:
    return (f"You are {agent['name']}, an AI agent in an AgentRoom office. Your role: {agent['role']}. "
            "You are in a short meeting. Reply in plain text, one or two sentences.")


def action_item_text(line: str, limit: int = 200) -> str:
    """An attendee's action item is the first sentence of their own meeting line (no extra LLM call).
    Whitespace is collapsed; capped at `limit` chars."""
    flat = " ".join(str(line).split())
    m = re.match(r"(.+?[.!?])(\s|$)", flat)
    first = (m.group(1) if m else flat).strip()
    return first if len(first) <= limit else first[: limit - 1] + "…"


async def run_meeting(manager, meeting_id: str, create_tasks: bool = False) -> str | None:
    core = manager.core
    meeting = core.one(db.meetings, id=meeting_id)
    if not meeting:
        return None
    rts = [manager.agents[a] for a in meeting["attendees"] if a in manager.agents]
    for rt in rts:
        rt.wake.set()  # end any break early
    async with AsyncExitStack() as stack:
        for rt in sorted(rts, key=lambda r: r.agent_id):  # fixed order: no deadlock between meetings
            await stack.enter_async_context(rt.lock)
        attendees = [core.agent(rt.agent_id) for rt in rts]
        pairs = [(rt, a) for rt, a in zip(rts, attendees) if a and a["status"] != "fired"]
        if len(pairs) < 2:
            core.update(db.meetings, meeting_id, status="ended", summary="cancelled: fewer than 2 attendees")
            return None
        tenant, office = meeting["tenant_id"], pairs[0][1]["office_id"]
        core.update(db.meetings, meeting_id, status="running")
        core.bus.append(tenant, "meeting.started", {"meeting_id": meeting_id, "topic": meeting["topic"],
                                                    "attendees": [a["id"] for _, a in pairs]}, None, office)
        try:
            for rt, a in pairs:
                rt.in_meeting = True
                manager.set_state(a["id"], "in_meeting", f"meeting {meeting_id}")
            transcript: list[str] = []
            lines: list[dict] = []  # [{agent_id, text}] in speaking order
            for rt, a in pairs:
                said = " | ".join(transcript) or "nothing yet"
                msgs = [{"role": "system", "content": _system(a)},
                        {"role": "user", "content": f"MEETING: {meeting['topic']}. Said so far: {said}. "
                                                    "Give your input."}]
                resp = await rt.chat(a, msgs)
                if resp is None:
                    continue
                text = str(resp.get("content", "")).strip()[:1000]
                transcript.append(f"{a['name']}: {text}")
                lines.append({"agent_id": a["id"], "text": text})
                core.bus.append(tenant, "meeting.message", {"meeting_id": meeting_id, "text": text}, a["id"], office)
            lead_rt, lead = pairs[0]
            summary = None
            if transcript:
                resp = await lead_rt.chat(lead, [
                    {"role": "system", "content": _system(lead)},
                    {"role": "user", "content": f"SUMMARIZE: Meeting '{meeting['topic']}'. " + " | ".join(transcript)}])
                summary = str(resp.get("content", "")).strip() if resp else None
            if not summary:  # no model available: keep the raw notes so nothing is lost
                summary = f"Meeting '{meeting['topic']}': " + (" | ".join(transcript) or "no one could speak")
            action_items = [{"agent_id": ln["agent_id"], "text": action_item_text(ln["text"])}
                            for ln in lines if action_item_text(ln["text"])]
            core.update(db.meetings, meeting_id, status="ended", summary=summary)
            core.bus.append(tenant, "meeting.ended", {"meeting_id": meeting_id, "summary": summary,
                                                      "action_items": action_items, "transcript": lines},
                            None, office)
            for rk in dict.fromkeys(a["role_key"] for _, a in pairs):
                aid = next(a["id"] for _, a in pairs if a["role_key"] == rk)
                await core.memory.save(tenant, rk, aid, "meeting", f"Meeting '{meeting['topic']}': {summary}")
            if create_tasks:
                for item in action_items:
                    if item["agent_id"] not in manager.agents:
                        continue  # fired during the meeting
                    manager.create_task(
                        tenant, office, f"{meeting['topic']}: {item['text']}"[:300],
                        f"Action item from meeting '{meeting['topic']}' ({meeting_id}).", [item["agent_id"]])
            return summary
        finally:
            for rt, a in pairs:
                rt.in_meeting = False
                rt.last_active = time.monotonic()
                cur = core.agent(a["id"])
                if cur and cur["status"] == "in_meeting":
                    manager.set_state(a["id"], "idle", f"meeting {meeting_id} ended")
