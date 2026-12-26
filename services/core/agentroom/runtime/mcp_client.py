"""Minimal MCP client over stdio: JSON-RPC 2.0, one JSON message per line.

Supports initialize, notifications/initialized, tools/list and tools/call. The server is started
with an allow-listed environment (no core secrets) and the agent's workspace as cwd."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path

PROTOCOL_VERSION = "2025-06-18"


class McpError(Exception):
    pass


class McpStdioClient:
    def __init__(self, command: list[str], cwd: Path | None = None, env: dict[str, str] | None = None,
                 timeout_s: float = 30.0):
        if not command or not all(isinstance(c, str) for c in command):
            raise McpError("command must be a non-empty list of strings")
        self.command = command
        self.cwd = cwd
        self.env = env
        self.timeout_s = timeout_s
        self._proc: asyncio.subprocess.Process | None = None
        self._next_id = 0
        self.server_info: dict = {}

    async def __aenter__(self) -> "McpStdioClient":
        await self.start()
        return self

    async def __aexit__(self, *exc) -> None:
        await self.close()

    async def start(self) -> None:
        self._proc = await asyncio.create_subprocess_exec(
            *self.command, cwd=str(self.cwd) if self.cwd else None, env=self.env,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
            limit=4 * 1024 * 1024)
        result = await self.request("initialize", {
            "protocolVersion": PROTOCOL_VERSION, "capabilities": {},
            "clientInfo": {"name": "agentroom-core", "version": "1.0.0"}})
        self.server_info = result.get("serverInfo", {}) if isinstance(result, dict) else {}
        await self._send({"jsonrpc": "2.0", "method": "notifications/initialized"})

    async def _send(self, msg: dict) -> None:
        if not self._proc or self._proc.stdin is None:
            raise McpError("server not started")
        self._proc.stdin.write((json.dumps(msg) + "\n").encode())
        await self._proc.stdin.drain()

    async def request(self, method: str, params: dict | None = None) -> dict:
        self._next_id += 1
        rid = self._next_id
        await self._send({"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}})
        try:
            return await asyncio.wait_for(self._read_response(rid), timeout=self.timeout_s)
        except asyncio.TimeoutError:
            raise McpError(f"{method} timed out after {self.timeout_s}s")

    async def _read_response(self, rid: int) -> dict:
        assert self._proc and self._proc.stdout
        while True:
            line = await self._proc.stdout.readline()
            if not line:
                raise McpError("server closed the connection")
            try:
                msg = json.loads(line)
            except ValueError:
                continue  # ignore stray non-JSON output
            if not isinstance(msg, dict) or msg.get("id") != rid:
                continue  # notifications or responses to other requests
            if "error" in msg:
                err = msg["error"] or {}
                raise McpError(f"{err.get('code')}: {err.get('message')}")
            return msg.get("result") or {}

    async def list_tools(self) -> list[dict]:
        return (await self.request("tools/list")).get("tools", [])

    async def call_tool(self, name: str, arguments: dict) -> tuple[bool, str]:
        res = await self.request("tools/call", {"name": name, "arguments": arguments or {}})
        parts = [c.get("text", "") for c in res.get("content", []) if isinstance(c, dict) and c.get("type") == "text"]
        return not res.get("isError", False), "\n".join(parts)

    async def close(self) -> None:
        if not self._proc:
            return
        proc, self._proc = self._proc, None
        if proc.stdin:
            try:
                proc.stdin.close()
            except Exception:
                pass
        try:
            await asyncio.wait_for(proc.wait(), timeout=2)
        except asyncio.TimeoutError:
            proc.kill()
            await proc.wait()
