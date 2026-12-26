"""Built-in tools, sandboxed to the agent's workspace directory.

Path rules: relative only, no '..' parts, and the resolved path (symlinks followed) must stay
inside the workspace. Subprocesses get a minimal environment with no secrets."""
from __future__ import annotations

import asyncio
import json
import os
import stat
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

BUILTIN_TOOLS = {
    "list_files": "List files in your workspace.",
    "read_file": "Read a text file: {path}.",
    "write_file": "Write a text file: {path, content}.",
    "search": "Search workspace files for text: {query}.",
    "run_tests": "Run `python -m pytest -q` in your workspace (60 s timeout).",
    "send_email": "Queue an email to the outbox (never actually sent in v1): {to, subject, body}.",
}

MAX_READ = 64 * 1024
MAX_WRITE = 256 * 1024
TEST_TIMEOUT_S = 60
_ENV_ALLOW = ("PATH", "LANG", "LC_ALL", "TZ", "SYSTEMROOT")


class ToolError(Exception):
    """A tool failed in a way the model should be told about (bad path, missing file...)."""


def safe_env(workspace: Path, extra: dict[str, str] | None = None) -> dict[str, str]:
    """Environment for child processes: an allow-list only, so no secrets leak in."""
    env = {k: os.environ[k] for k in _ENV_ALLOW if k in os.environ}
    env.setdefault("PATH", "/usr/local/bin:/usr/bin:/bin")
    env.update({"HOME": str(workspace), "PYTHONDONTWRITEBYTECODE": "1", "PYTHONNOUSERSITE": "1"})
    if extra:
        env.update(extra)
    return env


def resolve_in(workspace: Path, rel: str) -> Path:
    if not isinstance(rel, str) or not rel.strip():
        raise ToolError("path is required")
    p = Path(rel)
    if p.is_absolute() or rel.startswith(("/", "\\", "~")):
        raise ToolError("absolute paths are not allowed")
    if ".." in p.parts:
        raise ToolError("'..' is not allowed in paths")
    root = workspace.resolve()
    target = (root / p).resolve()
    if target != root and not target.is_relative_to(root):
        raise ToolError("path escapes the workspace")
    return target


def _walk(root: Path, limit: int = 500) -> list[Path]:
    out: list[Path] = []
    rroot = root.resolve()
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = sorted(d for d in dirnames if not d.startswith((".", "__pycache__")))
        for f in sorted(filenames):
            fp = Path(dirpath) / f
            try:
                if not fp.resolve().is_relative_to(rroot):
                    continue  # symlink pointing outside
            except OSError:
                continue
            out.append(fp)
            if len(out) >= limit:
                return out
    return out


def list_workspace(workspace: Path, limit: int = 200) -> list[dict]:
    """[{path, size, modified}] for regular files in the workspace (relative POSIX paths, sorted walk,
    at most `limit`). Symlinks that point outside, dot-dirs and __pycache__ are skipped."""
    if not workspace.is_dir():
        return []
    out: list[dict] = []
    for fp in _walk(workspace, limit=limit * 2):
        try:
            st = fp.stat()
        except OSError:
            continue
        if not stat.S_ISREG(st.st_mode):
            continue  # FIFOs, sockets, devices
        out.append({"path": fp.relative_to(workspace).as_posix(), "size": st.st_size,
                    "modified": datetime.fromtimestamp(st.st_mtime, timezone.utc)
                    .isoformat(timespec="milliseconds").replace("+00:00", "Z")})
        if len(out) >= limit:
            break
    return out


async def run_builtin(name: str, args: dict, workspace: Path) -> tuple[bool, str]:
    """Run a built-in tool. Returns (ok, output)."""
    workspace.mkdir(parents=True, exist_ok=True)
    args = args if isinstance(args, dict) else {}
    try:
        if name == "list_files":
            files = [str(p.relative_to(workspace)) for p in _walk(workspace)]
            return True, "\n".join(files) if files else "(empty workspace)"
        if name == "read_file":
            path = resolve_in(workspace, args.get("path", ""))
            if not path.is_file():
                raise ToolError(f"no such file: {args.get('path')}")
            data = path.read_bytes()[:MAX_READ]
            return True, data.decode("utf-8", errors="replace")
        if name == "write_file":
            path = resolve_in(workspace, args.get("path", ""))
            content = args.get("content", "")
            if not isinstance(content, str):
                raise ToolError("content must be a string")
            if len(content.encode()) > MAX_WRITE:
                raise ToolError(f"content too large (max {MAX_WRITE} bytes)")
            path.parent.mkdir(parents=True, exist_ok=True)
            if path.is_symlink():
                raise ToolError("refusing to write through a symlink")
            path.write_text(content, encoding="utf-8")
            return True, f"wrote {len(content)} chars to {path.relative_to(workspace.resolve())}"
        if name == "search":
            query = str(args.get("query", ""))
            if not query:
                raise ToolError("query is required")
            hits = []
            for fp in _walk(workspace):
                if fp.stat().st_size > 1_000_000:
                    continue
                try:
                    for i, line in enumerate(fp.read_text(encoding="utf-8").splitlines(), 1):
                        if query.lower() in line.lower():
                            hits.append(f"{fp.relative_to(workspace)}:{i}: {line.strip()[:160]}")
                except (UnicodeDecodeError, OSError):
                    continue
                if len(hits) >= 50:
                    break
            return True, "\n".join(hits) if hits else f"no matches for {query!r}"
        if name == "run_tests":
            return await _run_tests(workspace)
        if name == "send_email":
            to, subject, body = args.get("to"), args.get("subject", ""), args.get("body", "")
            if not isinstance(to, str) or "@" not in to:
                raise ToolError("'to' must be an email address")
            outbox = workspace / "outbox"
            outbox.mkdir(exist_ok=True)
            fname = f"{int(time.time() * 1000)}-{len(list(outbox.iterdir())) + 1}.json"
            (outbox / fname).write_text(json.dumps({"to": to, "subject": str(subject), "body": str(body),
                                                    "sent": False}, indent=2))
            return True, f"queued in outbox/{fname} (not sent: v1 records only)"
    except ToolError as exc:
        return False, str(exc)
    return False, f"unknown tool: {name}"


async def _run_tests(workspace: Path) -> tuple[bool, str]:
    proc = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "--rootdir", str(workspace),
        cwd=str(workspace), env=safe_env(workspace),
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), timeout=TEST_TIMEOUT_S)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        return False, f"tests timed out after {TEST_TIMEOUT_S}s"
    text = out.decode("utf-8", errors="replace").strip()
    tail = "\n".join(text.splitlines()[-15:])
    # exit 0 = passed, 5 = no tests collected (nothing failed)
    return proc.returncode in (0, 5), f"exit {proc.returncode}\n{tail}"
