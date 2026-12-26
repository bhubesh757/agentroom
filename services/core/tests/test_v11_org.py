"""v1.1 (CONTRACTS §7): default floors, roles, invites, members, schema upgrade of old databases."""
import hashlib
import secrets
from datetime import timedelta

import pytest
from sqlalchemy import inspect, text, update

from agentroom import db
from conftest import PG_URL, TEST_BACKEND, pg_schema_url


async def test_default_floors_in_order_and_hire_default(api):
    s = await api.signup()
    office = (await api.c.get("/api/offices", headers=s["h"])).json()["offices"][0]
    assert [f["name"] for f in office["floors"]] == ["AI Lab", "Engineering", "Business", "Command"]
    assert {f["desks"] for f in office["floors"]} == {6}
    r = await api.c.post("/api/agents", json={"name": "N", "role": "x", "llm": {"provider": "mock"}}, headers=s["h"])
    assert r.status_code == 201 and r.json()["floor"] == "AI Lab" and r.json()["desk"] == 1
    for floor in ("Business", "Command"):
        assert (await api.hire(s["h"], f"on-{floor}", floor=floor))["floor"] == floor
    office = (await api.c.get("/api/offices", headers=s["h"])).json()["offices"][0]
    occupied = {f["name"]: len(f["occupied"]) for f in office["floors"]}
    assert occupied == {"AI Lab": 1, "Engineering": 0, "Business": 1, "Command": 1}
    await api.c.post("/api/org/plan", json={"plan": "pro"}, headers=s["h"])
    r = await api.c.post("/api/offices", json={"name": "Annex", "floors": [{"name": "Zeta", "desks": 1},
                                                                          {"name": "Alpha", "desks": 1}]},
                         headers=s["h"])
    assert r.status_code == 201 and [f["name"] for f in r.json()["floors"]] == ["Zeta", "Alpha"]


async def test_owner_role_in_signup_login_and_me(api):
    s = await api.signup(email="Owner@Example.com")
    assert s["user"]["role"] == "owner"
    r = await api.c.post("/api/auth/login", json={"email": "owner@example.com", "password": "correct-horse-1"})
    assert r.json()["user"]["role"] == "owner"
    me = (await api.c.get("/api/me", headers=s["h"])).json()
    assert me["user"]["role"] == "owner" and "password_hash" not in me["user"]
    r = await api.c.post("/api/auth/signup", json={"email": "x@example.com", "password": "long-enough-1"})
    assert r.status_code == 400 and "org_name" in r.json()["detail"]
    r = await api.c.post("/api/auth/signup", json={"email": "x@example.com", "password": "long-enough-1",
                                                   "org_name": "   "})
    assert r.status_code == 400


async def test_invite_returns_code_once_and_stores_only_hash(api):
    s = await api.signup()
    r = await api.c.post("/api/org/invites", json={"email": "New@Example.com"}, headers=s["h"])
    assert r.status_code == 201
    body = r.json()
    code = body["invite_code"]
    assert code.startswith("inv_") and len(code) >= 30 and body["email"] == "new@example.com"
    row = api.core.one(db.invites, tenant_id=s["org"]["id"])
    assert row["code_hash"] == hashlib.sha256(code.encode()).hexdigest()
    assert code not in str(row)
    created, expires = db.aware(row["created_at"]), db.aware(row["expires_at"])
    assert timedelta(days=7) - timedelta(seconds=5) < expires - created <= timedelta(days=7)
    assert body["expires_at"].endswith("Z")
    r = await api.c.post("/api/org/invites", json={"email": "not-an-email"}, headers=s["h"])
    assert r.status_code == 400  # invalid address
    r = await api.c.post("/api/org/invites", json={"email": s["user"]["email"].upper()}, headers=s["h"])
    assert r.status_code == 409  # already registered


async def test_invite_signup_joins_org_as_member(api):
    owner = await api.signup(org="Acme")
    ag = await api.hire(owner["h"], "Priya")
    r = await api.c.post("/api/org/invites", json={"email": "Mem@Example.com"}, headers=owner["h"])
    r = await api.c.post("/api/auth/signup", json={"email": "mem@EXAMPLE.com", "password": "member-pass-1",
                                                   "org_name": "Ignored Inc", "invite_code": r.json()["invite_code"]})
    assert r.status_code == 200, r.text
    m = r.json()
    assert m["user"]["role"] == "member" and m["org"]["id"] == owner["org"]["id"] and m["org"]["name"] == "Acme"
    h = {"Authorization": f"Bearer {m['token']}"}
    assert [a["id"] for a in (await api.c.get("/api/agents", headers=h)).json()["agents"]] == [ag["id"]]
    assert (await api.c.get("/api/me", headers=h)).json()["user"]["role"] == "member"
    assert api.core.one(db.orgs, name="Ignored Inc") is None


async def test_invite_wrong_email_is_403_and_code_stays_usable(api):
    s = await api.signup()
    code = (await api.c.post("/api/org/invites", json={"email": "right@example.com"},
                             headers=s["h"])).json()["invite_code"]
    r = await api.c.post("/api/auth/signup", json={"email": "wrong@example.com", "password": "pass-word-1",
                                                   "invite_code": code})
    assert r.status_code == 403 and api.core.one(db.users, email="wrong@example.com") is None
    r = await api.c.post("/api/auth/signup", json={"email": "right@example.com", "password": "pass-word-1",
                                                   "invite_code": code})
    assert r.status_code == 200 and r.json()["user"]["role"] == "member"


async def test_invite_is_single_use(api):
    s = await api.signup()
    code = (await api.c.post("/api/org/invites", json={"email": "one@example.com"},
                             headers=s["h"])).json()["invite_code"]
    r = await api.c.post("/api/auth/signup", json={"email": "one@example.com", "password": "pass-word-1",
                                                   "invite_code": code})
    assert r.status_code == 200
    row = api.core.one(db.invites, tenant_id=s["org"]["id"])
    assert row["used_at"] is not None and row["used_by"] == r.json()["user"]["id"]
    # point the used invite at a fresh address: the used code must still be refused
    with api.core.engine.begin() as conn:
        conn.execute(update(db.invites).where(db.invites.c.id == row["id"]).values(email="two@example.com"))
    r = await api.c.post("/api/auth/signup", json={"email": "two@example.com", "password": "pass-word-1",
                                                   "invite_code": code})
    assert r.status_code == 400 and api.core.one(db.users, email="two@example.com") is None


async def test_expired_and_unknown_invites_are_400(api):
    s = await api.signup()
    code = (await api.c.post("/api/org/invites", json={"email": "late@example.com"},
                             headers=s["h"])).json()["invite_code"]
    with api.core.engine.begin() as conn:
        conn.execute(update(db.invites).where(db.invites.c.tenant_id == s["org"]["id"])
                     .values(expires_at=db.utcnow() - timedelta(seconds=1)))
    for c in (code, "inv_" + secrets.token_urlsafe(24)):
        r = await api.c.post("/api/auth/signup", json={"email": "late@example.com", "password": "pass-word-1",
                                                       "invite_code": c})
        assert r.status_code == 400 and "invalid, expired or already used" in r.json()["detail"]
    assert api.core.one(db.users, email="late@example.com") is None


async def _member_setup(api):
    owner = await api.signup()
    ag = await api.hire(owner["h"], "Priya")
    return owner, await api.member(owner["h"]), ag


@pytest.mark.parametrize("action", ["fire", "plan", "keys", "invites", "audit"])
async def test_member_forbidden(api, action):
    owner, m, ag = await _member_setup(api)
    await api.c.post("/api/org/plan", json={"plan": "team"}, headers=owner["h"])  # so 403 isn't a plan 402
    calls = {
        "fire": ("POST", f"/api/agents/{ag['id']}/fire", None),
        "plan": ("POST", "/api/org/plan", {"plan": "solo"}),
        "keys": ("POST", "/api/keys", {"name": "k", "provider": "openai", "api_key": "sk-member-secret"}),
        "invites": ("POST", "/api/org/invites", {"email": "friend@example.com"}),
        "audit": ("GET", "/api/audit/export", None),
    }
    method, path, body = calls[action]
    r = await api.c.request(method, path, json=body, headers=m["h"])
    assert r.status_code == 403 and "owner" in r.json()["detail"]
    assert api.core.agent(ag["id"])["status"] != "fired"
    assert api.core.one(db.orgs, id=owner["org"]["id"])["plan"] == "team"
    assert api.core.one(db.api_keys, tenant_id=owner["org"]["id"]) is None
    assert api.core.one(db.invites, email="friend@example.com") is None
    # the owner can still do it
    r = await api.c.request(method, path, json=body, headers=owner["h"])
    assert r.status_code in (200, 201)


async def test_member_can_do_everyday_work(api):
    owner, m, ag = await _member_setup(api)
    t = await api.task(m["h"], "member task", [ag["id"]])
    assert (await api.wait_task(m["h"], t["id"]))["type"] == "task.done"
    assert (await api.hire(m["h"], "Arjun", "Tester"))["name"] == "Arjun"
    assert (await api.c.get("/api/overview", headers=m["h"])).json()["tasks"]["done_today"] == 1


async def test_members_list_and_isolation(api):
    owner, m, _ = await _member_setup(api)
    other = await api.signup(org="Other")
    for h in (owner["h"], m["h"]):
        r = await api.c.get("/api/org/members", headers=h)
        members = r.json()["members"]
        assert [(x["id"], x["role"]) for x in members] == [(owner["user"]["id"], "owner"), (m["user"]["id"], "member")]
        assert all(set(x) == {"id", "email", "role", "created_at"} for x in members)
        assert "scrypt" not in r.text
    r = await api.c.get("/api/org/members", headers=other["h"])
    assert [x["id"] for x in r.json()["members"]] == [other["user"]["id"]]
    assert (await api.c.get("/api/org/members")).status_code == 401


async def test_invite_from_org_a_never_reaches_org_b(api):
    a, b = await api.signup(org="A"), await api.signup(org="B")
    b_agent = await api.hire(b["h"], "Bee")
    m = await api.member(a["h"])
    assert m["org"]["id"] == a["org"]["id"]
    assert (await api.c.get(f"/api/agents/{b_agent['id']}", headers=m["h"])).status_code == 404
    assert (await api.c.post(f"/api/agents/{b_agent['id']}/fire", headers=m["h"])).status_code == 404


OLD_TS = "2026-12-01 09:00:00.000000"


def _old_v10_database(url: str):
    """A database as v1.0 left it: no users.role, no floors.position, no events type index."""
    eng = db.make_engine(url)
    db.init_db(eng)
    with eng.begin() as conn:
        conn.execute(text("DROP INDEX IF EXISTS ix_events_tenant_type_agent"))
        conn.execute(text("ALTER TABLE users DROP COLUMN role"))
        conn.execute(text("ALTER TABLE floors DROP COLUMN position"))
        conn.execute(text("INSERT INTO orgs (id, name, plan, created_at) VALUES ('org_old', 'Old', 'solo', :t)"),
                     {"t": OLD_TS})
        conn.execute(text("INSERT INTO users (id, org_id, email, password_hash, created_at) "
                          "VALUES ('u_old', 'org_old', 'old@example.com', 'x', :t)"), {"t": OLD_TS})
        conn.execute(text("INSERT INTO offices (id, tenant_id, name, created_at) VALUES ('off_old','org_old','HQ',:t)"),
                     {"t": OLD_TS})
        conn.execute(text("INSERT INTO floors (id, tenant_id, office_id, name, desks) "
                          "VALUES ('fl_old', 'org_old', 'off_old', 'Research', 3)"))
    assert "role" not in {c["name"] for c in inspect(eng).get_columns("users")}
    return eng


@pytest.mark.parametrize("backend", ["sqlite", "postgres"])
def test_init_db_upgrades_v10_database(tmp_path, backend):
    if backend == "postgres":
        if not PG_URL:
            pytest.skip("DATABASE_URL_TEST (postgres) not set")
        url = pg_schema_url()
    else:
        url = f"sqlite:///{tmp_path / 'old.db'}"
    eng = _old_v10_database(url)
    assert sorted(db.upgrade_db(eng)) == ["floors.position", "users.role"]
    assert db.upgrade_db(eng) == []  # idempotent
    db.init_db(eng)
    with eng.connect() as conn:
        assert conn.execute(text("SELECT role FROM users WHERE id='u_old'")).scalar_one() == "owner"
        assert conn.execute(text("SELECT position FROM floors WHERE id='fl_old'")).scalar_one() == 0
    idx = {i["name"] for i in inspect(eng).get_indexes("events")}
    assert "ix_events_tenant_type_agent" in idx
    eng.dispose()


async def test_old_owner_keeps_owner_rights_after_upgrade(make_api, tmp_path):
    url = pg_schema_url() if TEST_BACKEND == "postgres" else f"sqlite:///{tmp_path / 'old2.db'}"
    _old_v10_database(url).dispose()
    api = await make_api(database_url=url)
    from agentroom.security import hash_password
    api.core.update(db.users, "u_old", password_hash=hash_password("old-password-1"))
    r = await api.c.post("/api/auth/login", json={"email": "old@example.com", "password": "old-password-1"})
    assert r.status_code == 200 and r.json()["user"]["role"] == "owner"
    h = {"Authorization": f"Bearer {r.json()['token']}"}
    assert (await api.c.post("/api/org/invites", json={"email": "n@example.com"}, headers=h)).status_code == 201
    floors = (await api.c.get("/api/offices", headers=h)).json()["offices"][0]["floors"]
    assert [f["name"] for f in floors] == ["Research"]
