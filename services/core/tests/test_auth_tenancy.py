import jwt


async def test_signup_login_me(api):
    s = await api.signup(email="Ana@Example.com", org="Acme")
    assert s["org"]["plan"] == "solo" and s["user"]["email"] == "ana@example.com"
    r = await api.c.post("/api/auth/login", json={"email": "ana@example.com", "password": "correct-horse-1"})
    assert r.status_code == 200
    me = (await api.c.get("/api/me", headers={"Authorization": f"Bearer {r.json()['token']}"})).json()
    assert me["org"]["name"] == "Acme" and me["plan"] == "solo" and me["limits"]["agents"] == 3
    assert me["usage_today_usd"] == 0
    assert "password_hash" not in str(me)


async def test_bad_login_duplicate_and_missing_token(api):
    await api.signup(email="b@example.com")
    r = await api.c.post("/api/auth/login", json={"email": "b@example.com", "password": "wrong-password"})
    assert r.status_code == 401
    r = await api.c.post("/api/auth/signup", json={"email": "b@example.com", "password": "another-pass-1",
                                                   "org_name": "X"})
    assert r.status_code == 409
    assert (await api.c.get("/api/me")).status_code == 401
    assert (await api.c.get("/api/me", headers={"Authorization": "Bearer junk"})).status_code == 401
    assert (await api.c.get("/api/plans")).status_code == 200  # public


async def test_password_is_hashed_with_scrypt(api):
    from agentroom import db
    await api.signup(email="h@example.com", password="super-secret-pass")
    row = api.core.one(db.users, email="h@example.com")
    assert row["password_hash"].startswith("scrypt$") and "super-secret-pass" not in row["password_hash"]


async def test_ws_token_claims(api):
    s = await api.signup()
    r = await api.c.post("/api/auth/ws-token", headers=s["h"])
    claims = jwt.decode(r.json()["token"], "relay-test-secret-0123456789abcdef", algorithms=["HS256"])
    assert claims["tenant_id"] == s["org"]["id"] and claims["sub"] == s["user"]["id"]
    assert claims["exp"] - claims.get("iat", claims["exp"] - 300) <= 300


async def test_default_office_created(api):
    s = await api.signup()
    offices = (await api.c.get("/api/offices", headers=s["h"])).json()["offices"]
    assert len(offices) == 1 and offices[0]["name"] == "HQ"
    assert [(f["name"], f["desks"]) for f in offices[0]["floors"]] == [
        ("AI Lab", 6), ("Engineering", 6), ("Business", 6), ("Command", 6)]


async def test_tenant_isolation(api):
    a, b = await api.signup(org="A"), await api.signup(org="B")
    ag = await api.hire(a["h"], "Priya")
    t = await api.task(a["h"], "hello", [ag["id"]])
    await api.wait_task(a["h"], t["id"])
    assert (await api.c.get("/api/agents", headers=b["h"])).json()["agents"] == []
    assert (await api.c.get(f"/api/agents/{ag['id']}", headers=b["h"])).status_code == 404
    assert (await api.c.post(f"/api/agents/{ag['id']}/fire", headers=b["h"])).status_code == 404
    assert (await api.c.patch(f"/api/agents/{ag['id']}", json={"name": "x"}, headers=b["h"])).status_code == 404
    assert (await api.c.get(f"/api/tasks/{t['id']}", headers=b["h"])).status_code == 404
    assert (await api.c.post("/api/tasks", json={"title": "steal", "assignees": [ag["id"]]},
                             headers=b["h"])).status_code == 404
    assert await api.events(b["h"]) == []
    assert (await api.c.get("/api/tasks", headers=b["h"])).json()["tasks"] == []
    assert (await api.c.get("/api/memory", params={"role": "Coder"}, headers=b["h"])).json()["matches"] == []
    # A still sees its own
    assert len(await api.events(a["h"])) > 0
    assert (await api.c.get(f"/api/agents/{ag['id']}", headers=a["h"])).status_code == 200


async def test_foreign_approval_is_404(api):
    a, b = await api.signup(org="A"), await api.signup(org="B")
    ag = await api.hire(a["h"], tools=["run_tests"], needs=["run_tests"])
    await api.task(a["h"], "t", [ag["id"]])
    ev = await api.wait(a["h"], lambda e: e["type"] == "approval.requested")
    aid = ev["data"]["approval_id"]
    r = await api.c.post(f"/api/approvals/{aid}", json={"decision": "approve"}, headers=b["h"])
    assert r.status_code == 404
    assert (await api.c.get("/api/approvals", headers=b["h"])).json()["approvals"] == []
    r = await api.c.post(f"/api/approvals/{aid}", json={"decision": "deny"}, headers=a["h"])
    assert r.status_code == 200
