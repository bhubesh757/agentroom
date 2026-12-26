"""v1.1 (CONTRACTS §7): meeting action items + transcript, create_tasks, event filters."""
import asyncio

import pytest

from agentroom.runtime.meetings import action_item_text

MOCK_LINE = "I'll take my part and report back."


async def _meeting(api, h, attendees, topic="Sprint plan", **extra):
    r = await api.c.post("/api/meetings", json={"topic": topic, "attendees": attendees, **extra}, headers=h)
    assert r.status_code == 201, r.text
    mid = r.json()["id"]
    return mid, await api.wait(h, lambda e: e["type"] == "meeting.ended" and e["data"]["meeting_id"] == mid)


async def test_meeting_ended_has_action_items_and_transcript(api):
    s = await api.signup()
    a, b = await api.hire(s["h"], "Priya"), await api.hire(s["h"], "Arjun", "Tester")
    mid, ended = await _meeting(api, s["h"], [b["id"], a["id"]])
    d = ended["data"]
    msgs = [e for e in await api.events(s["h"]) if e["type"] == "meeting.message"]
    assert d["transcript"] == [{"agent_id": m["agent_id"], "text": m["data"]["text"]} for m in msgs]
    assert [x["agent_id"] for x in d["transcript"]] == [b["id"], a["id"]]
    assert d["action_items"] == [{"agent_id": b["id"], "text": MOCK_LINE}, {"agent_id": a["id"], "text": MOCK_LINE}]
    assert d["summary"].startswith("Summary: ")
    await api.c.get("/api/meetings", headers=s["h"])
    assert [e for e in await api.events(s["h"]) if e["type"] == "task.created"] == []  # create_tasks defaults off


async def test_meeting_create_tasks_assigns_one_task_per_attendee(api):
    s = await api.signup()
    ids = [(await api.hire(s["h"], n, r))["id"] for n, r in (("Priya", "Coder"), ("Arjun", "Tester"),
                                                              ("Meera", "Writer"))]
    mid, ended = await _meeting(api, s["h"], ids, topic="Release prep", create_tasks=True)
    for _ in range(200):  # tasks are created right after meeting.ended
        created = [e for e in await api.events(s["h"], since=ended["id"]) if e["type"] == "task.created"]
        if len(created) >= 3:
            break
        await asyncio.sleep(0.05)
    assert [e["data"]["assignees"] for e in created] == [[i] for i in ids]
    assert [e["agent_id"] for e in created] == ids
    assert all(e["data"]["title"] == f"Release prep: {MOCK_LINE}" for e in created)
    for e in created:
        assert (await api.wait_task(s["h"], e["data"]["task_id"]))["type"] == "task.done"
    tasks = (await api.c.get("/api/tasks", headers=s["h"])).json()["tasks"]
    assert len(tasks) == 3 and all(mid in t["description"] for t in tasks)


async def test_kickoff_meeting_has_action_items_but_no_extra_tasks(api):
    s = await api.signup()
    a, b = await api.hire(s["h"], "Priya"), await api.hire(s["h"], "Arjun", "Tester")
    t = await api.task(s["h"], "pair work", [a["id"], b["id"]])
    await api.wait_task(s["h"], t["id"])
    ended = next(e for e in await api.events(s["h"]) if e["type"] == "meeting.ended")
    assert [x["agent_id"] for x in ended["data"]["action_items"]] == [a["id"], b["id"]]
    assert len((await api.c.get("/api/tasks", headers=s["h"])).json()["tasks"]) == 1


@pytest.mark.parametrize("line,expected", [
    ("Ship the parser. Then lunch.", "Ship the parser."),
    ("  Fix   the\nbuild!  Afterwards docs.", "Fix the build!"),
    ("v1.2 is out? yes", "v1.2 is out?"),
    ("x" * 500, "x" * 199 + "…"),
])
def test_action_item_text(line, expected):
    assert action_item_text(line) == expected


async def test_meeting_with_foreign_or_fired_attendee_creates_nothing(api):
    a, b = await api.signup(org="A"), await api.signup(org="B")
    x, y = await api.hire(a["h"], "Priya"), await api.hire(a["h"], "Arjun", "Tester")
    mine = await api.hire(b["h"], "Bee")
    r = await api.c.post("/api/meetings", json={"topic": "steal", "attendees": [mine["id"], x["id"]],
                                                "create_tasks": True}, headers=b["h"])
    assert r.status_code == 404
    await api.c.post(f"/api/agents/{y['id']}/fire", headers=a["h"])
    r = await api.c.post("/api/meetings", json={"topic": "late", "attendees": [x["id"], y["id"]],
                                                "create_tasks": True}, headers=a["h"])
    assert r.status_code == 409
    for h in (a["h"], b["h"]):
        assert (await api.c.get("/api/tasks", headers=h)).json()["tasks"] == []
        assert (await api.c.get("/api/meetings", headers=h)).json()["meetings"] == []


async def _two_agents_with_work(api, h):
    a, b = await api.hire(h, "Priya"), await api.hire(h, "Arjun", "Tester", tools=["list_files"])
    for ag in (a, b):
        t = await api.task(h, f"work {ag['name']}", [ag["id"]])
        await api.wait_task(h, t["id"])
    return a, b


async def test_events_filter_by_agent(api):
    s = await api.signup()
    a, b = await _two_agents_with_work(api, s["h"])
    r = (await api.c.get("/api/events", params={"agent_id": a["id"]}, headers=s["h"])).json()
    assert r["events"] and {e["agent_id"] for e in r["events"]} == {a["id"]}
    assert r["last_id"] == r["events"][-1]["id"]
    all_a = [e for e in await api.events(s["h"]) if e["agent_id"] == a["id"]]
    assert [e["id"] for e in r["events"]] == [e["id"] for e in all_a]


async def test_events_filter_by_type_list(api):
    s = await api.signup()
    a, b = await _two_agents_with_work(api, s["h"])
    r = (await api.c.get("/api/events", params={"type": "agent.hired, task.done"}, headers=s["h"])).json()
    assert [e["type"] for e in r["events"]] == ["agent.hired", "agent.hired", "task.done", "task.done"]
    r = (await api.c.get("/api/events", params={"type": "task.done", "agent_id": b["id"]}, headers=s["h"])).json()
    assert len(r["events"]) == 1 and r["events"][0]["agent_id"] == b["id"]
    r = (await api.c.get("/api/events", params={"type": "no.such"}, headers=s["h"])).json()
    assert r == {"events": [], "last_id": 0}
    llm = [e for e in await api.events(s["h"]) if e["type"] == "llm.call" and e["agent_id"] == a["id"]]
    assert len(llm) >= 3
    r = (await api.c.get("/api/events", params={"type": "llm.call", "agent_id": a["id"], "since": llm[0]["id"],
                                                "limit": 1}, headers=s["h"])).json()
    assert [e["id"] for e in r["events"]] == [llm[1]["id"]] and r["last_id"] == llm[1]["id"]


async def test_event_filters_stay_tenant_scoped(api):
    a, b = await api.signup(org="A"), await api.signup(org="B")
    ag, _ = await _two_agents_with_work(api, a["h"])
    for params in ({"agent_id": ag["id"]}, {"type": "agent.hired,task.done"},
                   {"agent_id": ag["id"], "type": "task.done"}):
        r = (await api.c.get("/api/events", params=params, headers=b["h"])).json()
        assert r["events"] == []
    assert (await api.c.get("/api/events", params={"agent_id": ag["id"]})).status_code == 401
