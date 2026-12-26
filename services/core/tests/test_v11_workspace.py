"""v1.1 (CONTRACTS §7): read-only agent workspace endpoints (list + file), path-escape safe."""
import os
from pathlib import Path

import pytest

from agentroom.runtime.tools import MAX_READ


async def _agent_ws(api, h, name="Priya") -> tuple[dict, Path]:
    a = await api.hire(h, name)
    return a, Path(api.core.agent(a["id"])["workspace"])


async def test_workspace_list_after_task(api):
    s = await api.signup()
    a, _ = await _agent_ws(api, s["h"])
    t = await api.task(s["h"], "write hello", [a["id"]])
    await api.wait_task(s["h"], t["id"])
    files = (await api.c.get(f"/api/agents/{a['id']}/workspace", headers=s["h"])).json()["files"]
    hello = next(f for f in files if f["path"] == "hello.py")
    assert hello["size"] == len("def add(a, b):\n    return a + b\n") and hello["modified"].endswith("Z")
    assert all(not f["path"].startswith("/") for f in files)


async def test_workspace_list_includes_outbox_skips_escapes_and_specials(api, tmp_path):
    s = await api.signup()
    a, ws = await _agent_ws(api, s["h"])
    (ws / "outbox").mkdir()
    (ws / "outbox" / "1-1.json").write_text('{"to": "x"}')
    (ws / "sub").mkdir()
    (ws / "sub" / "a.txt").write_text("a")
    outside = tmp_path / "outside-secret.txt"
    outside.write_text("secret")
    os.symlink(outside, ws / "link_out")
    os.symlink(ws / "sub" / "a.txt", ws / "link_in")
    os.mkfifo(ws / "pipe")
    files = (await api.c.get(f"/api/agents/{a['id']}/workspace", headers=s["h"])).json()["files"]
    paths = {f["path"] for f in files}
    assert {"outbox/1-1.json", "sub/a.txt", "link_in"} <= paths
    assert "link_out" not in paths and "pipe" not in paths


async def test_workspace_list_caps_at_200(api):
    s = await api.signup()
    a, ws = await _agent_ws(api, s["h"])
    for i in range(250):
        (ws / f"f{i:03}.txt").write_text(str(i))
    files = (await api.c.get(f"/api/agents/{a['id']}/workspace", headers=s["h"])).json()["files"]
    assert len(files) == 200 and files[0]["path"] == "f000.txt"


async def test_workspace_file_read_and_normalised_path(api):
    s = await api.signup()
    a, ws = await _agent_ws(api, s["h"])
    (ws / "sub" / "dir").mkdir(parents=True)
    (ws / "sub" / "dir" / "notes.md").write_text("# hi\nünïcode ok\n")
    for p in ("sub/dir/notes.md", "./sub/dir/notes.md", "sub//dir/notes.md"):
        r = await api.c.get(f"/api/agents/{a['id']}/workspace/file", params={"path": p}, headers=s["h"])
        assert r.status_code == 200 and r.json() == {"path": "sub/dir/notes.md", "content": "# hi\nünïcode ok\n"}
    (ws / "real.txt").write_text("inside")  # a symlink that stays inside the workspace is fine
    os.symlink(ws / "real.txt", ws / "alias.txt")
    r = await api.c.get(f"/api/agents/{a['id']}/workspace/file", params={"path": "alias.txt"}, headers=s["h"])
    assert r.status_code == 200 and r.json()["content"] == "inside"


@pytest.mark.parametrize("path", [
    "../other.txt", "/etc/passwd", "link_out", "link_dir/other.txt", "missing.txt", "sub", "pipe",
])
async def test_workspace_file_escapes_and_non_files_are_404(api, tmp_path, path):
    s = await api.signup()
    a, ws = await _agent_ws(api, s["h"])
    (ws.parent / "other.txt").write_text("next door")  # a sibling of the workspace
    secret = tmp_path / "outside" / "other.txt"
    secret.parent.mkdir()
    secret.write_text("TOP-SECRET")
    (ws / "sub").mkdir()
    os.symlink(secret, ws / "link_out")
    os.symlink(secret.parent, ws / "link_dir")
    os.mkfifo(ws / "pipe")
    r = await api.c.get(f"/api/agents/{a['id']}/workspace/file", params={"path": path}, headers=s["h"])
    assert r.status_code == 404 and "TOP-SECRET" not in r.text and "next door" not in r.text


async def test_workspace_cannot_reach_another_agents_workspace(api):
    s = await api.signup()
    a, _ = await _agent_ws(api, s["h"], "Priya")
    b, ws_b = await _agent_ws(api, s["h"], "Arjun")
    (ws_b / "b.txt").write_text("arjun's file")
    r = await api.c.get(f"/api/agents/{a['id']}/workspace/file", params={"path": f"../{b['id']}/b.txt"},
                        headers=s["h"])
    assert r.status_code == 404
    r = await api.c.get(f"/api/agents/{b['id']}/workspace/file", params={"path": "b.txt"}, headers=s["h"])
    assert r.status_code == 200


async def test_workspace_file_size_limit(api):
    s = await api.signup()
    a, ws = await _agent_ws(api, s["h"])
    (ws / "exact.txt").write_text("a" * MAX_READ)
    (ws / "big.txt").write_text("a" * (MAX_READ + 1))
    r = await api.c.get(f"/api/agents/{a['id']}/workspace/file", params={"path": "exact.txt"}, headers=s["h"])
    assert r.status_code == 200 and len(r.json()["content"]) == 64 * 1024
    r = await api.c.get(f"/api/agents/{a['id']}/workspace/file", params={"path": "big.txt"}, headers=s["h"])
    assert r.status_code == 413 and "aaaa" not in r.text


async def test_workspace_binary_file_is_415(api):
    s = await api.signup()
    a, ws = await _agent_ws(api, s["h"])
    (ws / "nul.bin").write_bytes(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
    (ws / "latin.bin").write_bytes(b"\xff\xfe\xfd not utf-8")
    for name in ("nul.bin", "latin.bin"):
        r = await api.c.get(f"/api/agents/{a['id']}/workspace/file", params={"path": name}, headers=s["h"])
        assert r.status_code == 415 and r.json()["detail"] == "binary file"


async def test_workspace_tenant_isolation(api):
    a, b = await api.signup(org="A"), await api.signup(org="B")
    ag, ws = await _agent_ws(api, a["h"])
    (ws / "private.txt").write_text("A only")
    assert (await api.c.get(f"/api/agents/{ag['id']}/workspace", headers=b["h"])).status_code == 404
    r = await api.c.get(f"/api/agents/{ag['id']}/workspace/file", params={"path": "private.txt"}, headers=b["h"])
    assert r.status_code == 404 and "A only" not in r.text
    assert (await api.c.get(f"/api/agents/{ag['id']}/workspace")).status_code == 401


async def test_fired_agent_workspace_still_readable_by_member(api):
    owner = await api.signup()
    a, ws = await _agent_ws(api, owner["h"])
    (ws / "report.txt").write_text("final report")
    await api.c.post(f"/api/agents/{a['id']}/fire", headers=owner["h"])
    m = await api.member(owner["h"])
    files = (await api.c.get(f"/api/agents/{a['id']}/workspace", headers=m["h"])).json()["files"]
    assert [f["path"] for f in files] == ["report.txt"]
    r = await api.c.get(f"/api/agents/{a['id']}/workspace/file", params={"path": "report.txt"}, headers=m["h"])
    assert r.json()["content"] == "final report"
