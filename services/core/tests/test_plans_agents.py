from agentroom import db


async def test_fourth_agent_on_solo_is_402(api):
    s = await api.signup()
    await api.hire(s["h"], "A1")
    await api.hire(s["h"], "A2")
    await api.hire(s["h"], "A3", floor="Business")
    r = await api.c.post("/api/agents", json={"name": "A4", "role": "x", "floor": "Business",
                                              "llm": {"provider": "mock"}}, headers=s["h"])
    assert r.status_code == 402 and "3 agents" in r.json()["detail"]


async def test_fired_agents_do_not_count(api):
    s = await api.signup()
    ids = [(await api.hire(s["h"], f"A{i}", floor="Business" if i == 2 else "Engineering"))["id"] for i in range(3)]
    await api.c.post(f"/api/agents/{ids[0]}/fire", headers=s["h"])
    await api.hire(s["h"], "A4")


async def test_provider_and_feature_gates(api):
    s = await api.signup()
    await api.hire(s["h"], provider="openai", expect=403)
    await api.hire(s["h"], provider="nonsense", expect=400)
    r = await api.c.post("/api/catalog/connectors", json={"name": "gh", "kind": "github", "token": "t"},
                         headers=s["h"])
    assert r.status_code == 402
    r = await api.c.post("/api/keys", json={"name": "k", "provider": "openai", "api_key": "sk-x"}, headers=s["h"])
    assert r.status_code == 402
    assert (await api.c.get("/api/audit/export", headers=s["h"])).status_code == 402
    r = await api.c.post("/api/offices", json={"name": "Second", "floors": [{"name": "F", "desks": 2}]},
                         headers=s["h"])
    assert r.status_code == 402


async def test_pro_openai_needs_key_and_team_audit_export(api):
    s = await api.signup()
    await api.c.post("/api/org/plan", json={"plan": "pro"}, headers=s["h"])
    await api.hire(s["h"], provider="openai", expect=400)  # BYO key required
    k = (await api.c.post("/api/keys", json={"name": "mine", "provider": "openai", "api_key": "sk-secret-123"},
                          headers=s["h"])).json()
    r = await api.c.post("/api/agents", json={"name": "O", "role": "Coder", "llm": {"provider": "openai",
                         "model": "gpt-4o-mini", "key_id": k["id"]}}, headers=s["h"])
    assert r.status_code == 201
    r = await api.c.post("/api/offices", json={"name": "Second", "floors": [{"name": "F", "desks": 2}]},
                         headers=s["h"])
    assert r.status_code == 201
    assert (await api.c.get("/api/audit/export", headers=s["h"])).status_code == 402
    await api.c.post("/api/org/plan", json={"plan": "team"}, headers=s["h"])
    r = await api.c.get("/api/audit/export", headers=s["h"])
    assert r.status_code == 200
    lines = [ln for ln in r.text.splitlines() if ln]
    assert lines and all(ln.startswith("{") for ln in lines)


async def test_hire_assigns_desks_and_full_floor_409(api):
    s = await api.signup()
    await api.c.post("/api/org/plan", json={"plan": "pro"}, headers=s["h"])
    desks = [(await api.hire(s["h"], f"E{i}"))["desk"] for i in range(6)]
    assert desks == [1, 2, 3, 4, 5, 6]
    r = await api.c.post("/api/agents", json={"name": "E7", "role": "x", "floor": "Engineering",
                                              "llm": {"provider": "mock"}}, headers=s["h"])
    assert r.status_code == 409 and "full" in r.json()["detail"]
    r = await api.c.post("/api/agents", json={"name": "Z", "role": "x", "floor": "Nope",
                                              "llm": {"provider": "mock"}}, headers=s["h"])
    assert r.status_code == 404
    hired = (await api.events(s["h"]))[0]
    assert hired["type"] == "agent.hired" and hired["data"]["desk"] == 1 and hired["data"]["floor"] == "Engineering"
    assert hired["data"]["llm"] == {"provider": "mock", "model": "m"}


async def test_unknown_tools_and_skills_rejected(api):
    s = await api.signup()
    await api.hire(s["h"], tools=["rm_rf"], expect=400)
    await api.hire(s["h"], skills=["nope"], expect=400)
    await api.c.post("/api/catalog/skills", json={"name": "python-tdd", "body": "test first"}, headers=s["h"])
    await api.hire(s["h"], skills=["python-tdd"])


async def test_fire_revokes_connectors_stops_runtime_keeps_events(api):
    s = await api.signup()
    await api.c.post("/api/org/plan", json={"plan": "pro"}, headers=s["h"])
    for n in ("gmail", "github"):
        r = await api.c.post("/api/catalog/connectors", json={"name": n, "kind": n, "token": f"tok-{n}"},
                             headers=s["h"])
        assert r.status_code == 201
    a = await api.hire(s["h"], connectors=["gmail", "github"])
    other = await api.hire(s["h"], "Other", connectors=["gmail"])
    assert api.core.runtime.is_running(a["id"])
    assert set(api.core.connector_tokens(a["id"])) == {"gmail", "github"}
    t = await api.task(s["h"], "work", [a["id"]])
    await api.wait_task(s["h"], t["id"])
    before = len(await api.events(s["h"]))

    r = await api.c.post(f"/api/agents/{a['id']}/fire", json={"reason": "budget"}, headers=s["h"])
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "fired" and body["desk"] is None and body["connectors"] == [] and not body["running"]
    assert not api.core.runtime.is_running(a["id"])
    assert api.core.connector_tokens(a["id"]) == {}
    assert set(api.core.connector_tokens(other["id"])) == {"gmail"}  # other agents keep their grants
    evs = await api.events(s["h"])
    assert len(evs) == before + 2
    fired = evs[-1]
    assert fired["type"] == "agent.fired" and fired["data"]["revoked_connectors"] == ["github", "gmail"]
    assert evs[-2]["data"]["to"] == "fired"
    assert (await api.c.post(f"/api/agents/{a['id']}/fire", headers=s["h"])).status_code == 409
    assert (await api.c.patch(f"/api/agents/{a['id']}", json={"name": "z"}, headers=s["h"])).status_code == 409
    conns = (await api.c.get("/api/catalog/connectors", headers=s["h"])).json()["connectors"]
    gmail = next(c for c in conns if c["name"] == "gmail")
    assert gmail["agents"] == [other["id"]]
    # desk freed: a new hire takes desk 1 again
    assert (await api.hire(s["h"], "New"))["desk"] == a["desk"]


async def test_fire_while_blocked_fails_task_and_denies_approval(api):
    s = await api.signup()
    a = await api.hire(s["h"], tools=["run_tests"], needs=["run_tests"])
    t = await api.task(s["h"], "t", [a["id"]])
    await api.wait(s["h"], lambda e: e["type"] == "approval.requested")
    await api.c.post(f"/api/agents/{a['id']}/fire", headers=s["h"])
    failed = await api.wait_task(s["h"], t["id"])
    assert failed["type"] == "task.failed" and failed["data"]["error"] == "agent fired"
    approvals = (await api.c.get("/api/approvals", headers=s["h"])).json()["approvals"]
    assert approvals[0]["status"] == "denied" and approvals[0]["decided_by"] == "system"


async def test_patch_updates_and_emits(api):
    s = await api.signup()
    a = await api.hire(s["h"], tools=["read_file"])
    r = await api.c.patch(f"/api/agents/{a['id']}", json={"tools": ["read_file", "list_files"],
                                                         "limits": {"max_cost_usd_per_day": 2,
                                                                    "needs_approval_for": ["list_files"]}},
                          headers=s["h"])
    assert r.status_code == 200 and r.json()["tools"] == ["read_file", "list_files"]
    ev = (await api.events(s["h"]))[-1]
    assert ev["type"] == "agent.updated" and set(ev["data"]["fields"]) == {"tools", "limits"}
    # takes effect on the next thinking step: list_files now needs approval
    t = await api.task(s["h"], "t", [a["id"]])
    ap = await api.wait(s["h"], lambda e: e["type"] == "approval.requested")
    assert ap["data"]["tool"] == "list_files"
    await api.c.post(f"/api/approvals/{ap['data']['approval_id']}", json={"decision": "approve"}, headers=s["h"])
    assert (await api.wait_task(s["h"], t["id"]))["type"] == "task.done"
    assert api.core.agent(a["id"])["limits"]["max_cost_usd_per_day"] == 2


async def test_secrets_never_returned(api):
    s = await api.signup()
    await api.c.post("/api/org/plan", json={"plan": "pro"}, headers=s["h"])
    await api.c.post("/api/catalog/connectors", json={"name": "gh", "kind": "github", "token": "ghp_TOPSECRET"},
                     headers=s["h"])
    k = (await api.c.post("/api/keys", json={"name": "k", "provider": "openai", "base_url": "https://x.test/v1",
                                             "api_key": "sk-TOPSECRET"}, headers=s["h"])).json()
    a = await api.hire(s["h"], connectors=["gh"], llm={"provider": "openai", "model": "gpt-4o-mini",
                                                       "key_id": k["id"]})
    for path in ("/api/keys", "/api/catalog/connectors", "/api/agents", f"/api/agents/{a['id']}", "/api/events",
                 "/api/me"):
        body = (await api.c.get(path, headers=s["h"])).text
        assert "TOPSECRET" not in body, path
        assert "token_enc" not in body and "key_enc" not in body, path
    # stored encrypted, and decryptable only with the core key
    assert "TOPSECRET" not in api.core.one(db.connectors, name="gh")["token_enc"]
    assert "TOPSECRET" not in api.core.one(db.api_keys, id=k["id"])["key_enc"]
    assert api.core.decrypt_key(s["org"]["id"], k["id"])["api_key"] == "sk-TOPSECRET"


async def test_metrics_and_healthz(api):
    s = await api.signup()
    await api.hire(s["h"])
    assert (await api.c.get("/healthz")).json() == {"ok": True}
    m = (await api.c.get("/metrics")).text
    assert 'agentroom_core_events_total{type="agent.hired"} 1' in m
    assert 'agentroom_core_agents{status="idle"} 1' in m
    assert "agentroom_core_approvals_pending 0" in m
    assert "agentroom_core_llm_refusals_total 0" in m
    assert "agentroom_core_relay_publish_failures_total 0" in m
