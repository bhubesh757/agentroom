import io
import zipfile

from agentroom.runtime.agent import max_tokens_for
from agentroom.runtime.gateway_client import GatewayError, InProcessMockGateway
from agentroom.runtime.missions import parse_plan

GOAL = "Build a tiny add() library with notes and a review."


async def team(api, h):
    a = await api.hire(h, name="Asha", role="Architect", tools=[])
    b = await api.hire(h, name="Bala", role="Builder", tools=[])
    return [a["id"], b["id"]]


async def finished(api, h, mid):
    await api.wait(h, lambda e: e["type"] in ("mission.done", "mission.failed", "mission.cancelled")
                   and e["data"]["mission_id"] == mid, timeout=30)
    return (await api.c.get(f"/api/missions/{mid}", headers=h)).json()


async def test_mission_plans_builds_and_shares_files(api):
    s = await api.signup()
    ids = await team(api, s["h"])
    r = await api.c.post("/api/missions", json={"goal": GOAL, "agent_ids": ids}, headers=s["h"])
    assert r.status_code == 201, r.text
    m = await finished(api, s["h"], r.json()["id"])
    assert m["status"] == "done", m
    assert [x["title"] for x in m["steps"]] == ["Design", "Build", "Review"]
    assert [x["status"] for x in m["steps"]] == ["done"] * 3
    assert [x["agent_id"] for x in m["steps"]] == [ids[0], ids[1], ids[0]]

    files = (await api.c.get(f"/api/missions/{m['id']}/files", headers=s["h"])).json()["files"]
    assert "hello.py" in [f["path"] for f in files]
    body = (await api.c.get(f"/api/missions/{m['id']}/files/content", params={"path": "hello.py"},
                            headers=s["h"])).json()
    assert "def add" in body["content"]
    z = await api.c.get(f"/api/missions/{m['id']}/archive", headers=s["h"])
    assert "hello.py" in zipfile.ZipFile(io.BytesIO(z.content)).namelist()


async def test_mission_is_tenant_scoped_and_paths_are_sandboxed(api):
    s, other = await api.signup(), await api.signup()
    ids = await team(api, s["h"])
    m = (await api.c.post("/api/missions", json={"goal": GOAL, "agent_ids": ids}, headers=s["h"])).json()
    for path in ("", "/files", "/archive"):
        assert (await api.c.get(f"/api/missions/{m['id']}{path}", headers=other["h"])).status_code == 404
    r = await api.c.post("/api/missions", json={"goal": GOAL, "agent_ids": ids}, headers=other["h"])
    assert r.status_code == 404
    await finished(api, s["h"], m["id"])
    r = await api.c.get(f"/api/missions/{m['id']}/files/content", params={"path": "../../x"}, headers=s["h"])
    assert r.status_code == 404


async def test_cancel_stops_a_mission(api):
    s = await api.signup()
    ids = await team(api, s["h"])
    m = (await api.c.post("/api/missions", json={"goal": GOAL, "agent_ids": ids}, headers=s["h"])).json()
    r = await api.c.post(f"/api/missions/{m['id']}/cancel", headers=s["h"])
    assert r.json()["status"] == "cancelled"


class RateLimitedOnce(InProcessMockGateway):
    def __init__(self):
        super().__init__()
        self.limited = 0

    async def chat(self, req):
        if not self.limited:
            self.limited += 1
            raise GatewayError(502, {"error": "upstream", "detail": "primary gemini: upstream HTTP 429: slow down"})
        return await super().chat(req)


async def test_rate_limit_is_retried(make_api):
    from agentroom.core import Core

    gw = RateLimitedOnce()
    api = await make_api(core=lambda s: Core(s, gateway=gw), llm_retry_delays=(0.05,))
    s = await api.signup()
    a = await api.hire(s["h"])
    t = await api.task(s["h"], "hi", [a["id"]])
    assert (await api.wait_task(s["h"], t["id"]))["type"] == "task.done"
    assert gw.limited == 1


async def test_gemini_needs_a_key_unless_the_server_has_one(api, make_api):
    s = await api.signup()
    await api.hire(s["h"], provider="gemini", expect=400)
    keyed = await make_api(gemini_server_key=True)
    s2 = await keyed.signup()
    await keyed.hire(s2["h"], provider="gemini")
    assert (await keyed.c.get("/api/me", headers=s2["h"])).json()["server_keys"] == ["gemini"]


def test_parse_plan_is_strict():
    names = {"a": "Asha", "b": "Bala"}
    ok = parse_plan('```json\n{"steps":[{"title":"A","agent":"bala"},{"title":"B","depends_on":[1,2,9]}]}\n```',
                    ["a", "b"], names)
    assert [(x["agent_id"], x["depends_on"]) for x in ok] == [("b", []), ("b", [0])]
    for bad in ("no json", '{"steps":[]}', '{"steps":[{"description":"no title"}]}', None):
        assert parse_plan(bad, ["a"], names) is None


def test_hosted_models_get_room_to_write():
    assert max_tokens_for("mock") == 512
    assert max_tokens_for("ollama", mission=True) == 2048
    assert max_tokens_for("gemini") >= 8192
