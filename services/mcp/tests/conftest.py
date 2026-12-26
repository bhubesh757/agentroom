"""Shared fixtures: MCP servers over real stdio subprocesses, and a real AgentRoom core
(dev mode, SQLite in a tmp dir, in-process mock gateway, no relay) on a free 127.0.0.1 port."""
from __future__ import annotations

import json
import os
import queue
import secrets
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

MCP_DIR = Path(__file__).resolve().parents[1]
NOTES = str(MCP_DIR / "notes_server.py")
AGENTROOM_MCP = str(MCP_DIR / "agentroom_mcp.py")
CORE_DIR = Path(os.environ.get("AGENTROOM_CORE_DIR") or MCP_DIR.parent / "core").resolve()

_NO_PROXY = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class McpProc:
    """One MCP stdio server subprocess. Reads stdout/stderr on threads so reads can time out."""

    def __init__(self, script: str, env: dict | None = None, cwd: str | Path | None = None):
        full_env = {k: v for k, v in os.environ.items() if not k.startswith(("AGENTROOM_", "NOTES_"))}
        full_env.update(env or {})
        self.p = subprocess.Popen([sys.executable, script], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, env=full_env, cwd=str(cwd) if cwd else None)
        self.lines: queue.Queue = queue.Queue()
        self.stdout_raw: list[str] = []
        self.stderr_raw: list[str] = []
        self._next = 0
        threading.Thread(target=self._pump, args=(self.p.stdout, True), daemon=True).start()
        threading.Thread(target=self._pump, args=(self.p.stderr, False), daemon=True).start()

    def _pump(self, stream, is_out: bool) -> None:
        for raw in stream:
            line = raw.decode("utf-8", errors="replace")
            if is_out:
                self.stdout_raw.append(line)
                self.lines.put(line)
            else:
                self.stderr_raw.append(line)

    def send_raw(self, line: str) -> None:
        self.p.stdin.write((line + "\n").encode())
        self.p.stdin.flush()

    def send(self, msg) -> None:
        self.send_raw(json.dumps(msg))

    def recv(self, timeout: float = 30.0) -> dict:
        return json.loads(self.lines.get(timeout=timeout))

    def no_output(self, wait: float = 0.3) -> bool:
        try:
            self.lines.get(timeout=wait)
            return False
        except queue.Empty:
            return True

    def request(self, method: str, params=None, timeout: float = 30.0) -> dict:
        self._next += 1
        msg = {"jsonrpc": "2.0", "id": self._next, "method": method}
        if params is not None:
            msg["params"] = params
        self.send(msg)
        resp = self.recv(timeout)
        assert resp.get("id") == self._next, resp
        return resp

    def initialize(self, version: str = "2025-06-18") -> dict:
        resp = self.request("initialize", {"protocolVersion": version, "capabilities": {},
                                           "clientInfo": {"name": "pytest", "version": "1"}})
        self.send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        return resp["result"]

    def call(self, name: str, arguments=None, timeout: float = 30.0) -> dict:
        params = {"name": name}
        if arguments is not None:
            params["arguments"] = arguments
        resp = self.request("tools/call", params, timeout)
        assert "result" in resp, resp
        return resp["result"]

    @staticmethod
    def text(result: dict) -> str:
        return "\n".join(c["text"] for c in result["content"] if c["type"] == "text")

    def close(self) -> None:
        try:
            self.p.stdin.close()
        except OSError:
            pass
        try:
            self.p.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.p.kill()
            self.p.wait()


@pytest.fixture
def spawn():
    procs: list[McpProc] = []

    def _spawn(script: str, env: dict | None = None, cwd=None, init: bool = True) -> McpProc:
        m = McpProc(script, env, cwd)
        procs.append(m)
        if init:
            m.initialize()
        return m

    yield _spawn
    for m in procs:
        m.close()


# ---------------------------------------------------------------- real core
def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def http(method: str, url: str, body=None, token: str | None = None, timeout: float = 20.0):
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None, method=method,
                                 headers={"Content-Type": "application/json",
                                          **({"Authorization": f"Bearer {token}"} if token else {})})
    try:
        with _NO_PROXY.open(req, timeout=timeout) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


class Core:
    def __init__(self, url: str, root: Path, proc: subprocess.Popen, log: Path):
        self.url, self.root, self.proc, self.log = url, root, proc, log
        self.workspaces = root / "ws"

    def signup(self, org: str = "Acme") -> dict:
        status, body = http("POST", self.url + "/api/auth/signup",
                            {"email": f"u{secrets.token_hex(5)}@example.com", "password": "correct-horse-1",
                             "org_name": org})
        assert status == 200, body
        return body

    def get(self, path: str, token: str):
        return http("GET", self.url + path, token=token)

    def post(self, path: str, body: dict, token: str):
        return http("POST", self.url + path, body, token)


@pytest.fixture(scope="session")
def core(tmp_path_factory):
    try:
        import fastapi, sqlalchemy, uvicorn  # noqa: F401,E401
    except ImportError as exc:  # core deps missing: core tests skip, notes tests still run
        pytest.skip(f"core dependencies not installed ({exc.name}); pip install -r services/core/requirements.txt")
    if not (CORE_DIR / "agentroom" / "__main__.py").exists():
        pytest.skip(f"AgentRoom core not found at {CORE_DIR} (set AGENTROOM_CORE_DIR)")
    root = tmp_path_factory.mktemp("core")
    port = free_port()
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(("AGENTROOM_", "GATEWAY_", "RELAY_", "DATABASE_URL"))}
    env.update({"AGENTROOM_DEV": "1", "DATABASE_URL": f"sqlite:///{root / 'core.db'}", "HOST": "127.0.0.1",
                "PORT": str(port), "WORKSPACE_ROOT": str(root / "ws"), "WEB_DIST": str(root / "noweb"),
                "BREAK_AFTER_IDLE_S": "3600", "PYTHONPATH": str(CORE_DIR)})
    log = root / "core.log"
    with open(log, "wb") as fh:
        proc = subprocess.Popen([sys.executable, "-m", "agentroom", "serve"], cwd=str(CORE_DIR), env=env,
                                stdout=fh, stderr=subprocess.STDOUT)
    url = f"http://127.0.0.1:{port}"
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            pytest.fail("core exited early:\n" + log.read_text()[-3000:])
        try:
            if http("GET", url + "/healthz", timeout=1)[0] == 200:
                break
        except OSError:
            time.sleep(0.1)
    else:
        proc.kill()
        pytest.fail("core did not start:\n" + log.read_text()[-3000:])
    yield Core(url, root, proc, log)
    proc.terminate()
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()


@pytest.fixture
def org(core):
    """A fresh org (solo plan: 3 agents) per test, so tests don't share agents."""
    return core.signup()


@pytest.fixture
def room(core, org, spawn):
    """agentroom_mcp connected to the real core with a valid session token."""
    return spawn(AGENTROOM_MCP, {"AGENTROOM_URL": core.url, "AGENTROOM_TOKEN": org["token"]})


def wait_for(pred, timeout: float = 20.0, interval: float = 0.1):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        v = pred()
        if v:
            return v
        time.sleep(interval)
    raise AssertionError("timed out")
