#!/usr/bin/env python3
"""notes — a tiny example MCP tool server for AgentRoom agents (stdio, standard library only).

Tools:
  add_note    {text?: string}   -> stores a note (default text "note from agent")
  list_notes  {limit?: integer} -> newest-last list of notes
  search_notes{query?: string}  -> case-insensitive match on every word of the query

Notes live in a JSON file: $NOTES_PATH, or ./notes.json in the server's working directory.
AgentRoom core starts MCP servers with the agent's workspace as cwd, so each agent gets its own
notes file. Missing or empty arguments get defaults, so the mock LLM's {} args work.

Transport: MCP stdio, newline-delimited JSON-RPC 2.0. stdout carries protocol messages only;
diagnostics go to stderr.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

SERVER_NAME = "agentroom-notes"
SERVER_VERSION = "1.0.0"
PROTOCOL_VERSION = "2025-06-18"
KNOWN_VERSIONS = ("2025-06-18", "2025-03-26", "2024-11-05")
DEFAULT_TEXT = "note from agent"
MAX_TEXT = 10_000
MAX_NOTES = 10_000

# JSON-RPC error codes
PARSE_ERROR, INVALID_REQUEST, METHOD_NOT_FOUND, INVALID_PARAMS, INTERNAL_ERROR = -32700, -32600, -32601, -32602, -32603

_NOTE_SCHEMA = {
    "type": "object",
    "properties": {"id": {"type": "integer"}, "text": {"type": "string"}, "created_at": {"type": "string"}},
    "required": ["id", "text", "created_at"],
}

TOOLS = [
    {
        "name": "add_note",
        "title": "Add a note",
        "description": f"Save a short text note. Defaults to {DEFAULT_TEXT!r} when no text is given.",
        "inputSchema": {"type": "object", "properties": {
            "text": {"type": "string", "description": f"The note (max {MAX_TEXT} chars).", "maxLength": MAX_TEXT}},
            "additionalProperties": False},
        "outputSchema": {"type": "object", "properties": {"note": _NOTE_SCHEMA, "count": {"type": "integer"}},
                         "required": ["note", "count"]},
        "annotations": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": False,
                        "openWorldHint": False},
    },
    {
        "name": "list_notes",
        "title": "List notes",
        "description": "List saved notes, oldest first (the newest `limit`, default 50).",
        "inputSchema": {"type": "object", "properties": {
            "limit": {"type": "integer", "minimum": 1, "maximum": 1000, "description": "How many (default 50)."}},
            "additionalProperties": False},
        "outputSchema": {"type": "object", "properties": {"notes": {"type": "array", "items": _NOTE_SCHEMA},
                                                          "total": {"type": "integer"}},
                         "required": ["notes", "total"]},
        "annotations": {"readOnlyHint": True, "openWorldHint": False},
    },
    {
        "name": "search_notes",
        "title": "Search notes",
        "description": "Find notes containing every word of the query (case-insensitive). "
                       "With no query, returns all notes.",
        "inputSchema": {"type": "object", "properties": {
            "query": {"type": "string", "description": "Words to look for."}},
            "additionalProperties": False},
        "outputSchema": {"type": "object", "properties": {"query": {"type": "string"},
                                                          "notes": {"type": "array", "items": _NOTE_SCHEMA}},
                         "required": ["query", "notes"]},
        "annotations": {"readOnlyHint": True, "openWorldHint": False},
    },
]
TOOL_NAMES = {t["name"] for t in TOOLS}


def log(msg: str) -> None:
    print(f"[{SERVER_NAME}] {msg}", file=sys.stderr, flush=True)


class ToolFailure(Exception):
    """Reported to the caller as a tool result with isError=true."""


# ---------------------------------------------------------------- storage
def notes_path() -> Path:
    p = os.environ.get("NOTES_PATH", "").strip()
    return Path(p).expanduser() if p else Path.cwd() / "notes.json"


@contextmanager
def _locked(path: Path):
    """Advisory lock (POSIX) so two servers sharing one NOTES_PATH don't lose writes."""
    lock = path.with_name("." + path.name + ".lock")  # hidden sidecar; the data file is replaced atomically
    fh = None
    try:
        import fcntl  # noqa: PLC0415 - not on Windows
        path.parent.mkdir(parents=True, exist_ok=True)
        fh = open(lock, "a+")
        fcntl.flock(fh, fcntl.LOCK_EX)
    except ImportError:
        pass
    try:
        yield
    finally:
        if fh:
            fh.close()


def _load(path: Path) -> list[dict]:
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8") or "{}")
    except (ValueError, UnicodeDecodeError):
        # never overwrite a file we can't read: the user may want what's in it
        raise ToolFailure(f"{path.name} is not valid JSON; refusing to overwrite it (fix or move the file)")
    notes = data.get("notes") if isinstance(data, dict) else data
    if not isinstance(notes, list):
        raise ToolFailure(f"{path.name} has an unexpected shape; refusing to overwrite it")
    return [n for n in notes if isinstance(n, dict) and "text" in n]


def _save(path: Path, notes: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".notes-", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump({"version": 1, "notes": notes}, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)  # atomic: a crash never leaves a half-written file
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _fmt(n: dict) -> str:
    return f"#{n.get('id')} [{n.get('created_at', '')}] {n.get('text', '')}"


# ---------------------------------------------------------------- tools
def _str_arg(args: dict, key: str) -> str | None:
    v = args.get(key)
    if v is None:
        return None
    if not isinstance(v, str):
        raise ToolFailure(f"'{key}' must be a string")
    return v


def tool_add_note(args: dict) -> dict:
    text = (_str_arg(args, "text") or "").strip() or DEFAULT_TEXT
    if len(text) > MAX_TEXT:
        raise ToolFailure(f"'text' is too long ({len(text)} chars, max {MAX_TEXT})")
    path = notes_path()
    with _locked(path):
        notes = _load(path)
        if len(notes) >= MAX_NOTES:
            raise ToolFailure(f"notes file is full ({MAX_NOTES} notes)")
        note = {"id": max((int(n.get("id", 0)) for n in notes), default=0) + 1, "text": text,
                "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
        notes.append(note)
        _save(path, notes)
    return {"text": f"added note {_fmt(note)} ({len(notes)} total)",
            "structured": {"note": note, "count": len(notes)}}


def tool_list_notes(args: dict) -> dict:
    limit = args.get("limit", 50)
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 1000:
        raise ToolFailure("'limit' must be an integer from 1 to 1000")
    notes = _load(notes_path())
    shown = notes[-limit:]
    text = "\n".join(_fmt(n) for n in shown) if shown else "(no notes yet)"
    if len(notes) > len(shown):
        text = f"(showing the newest {len(shown)} of {len(notes)})\n" + text
    return {"text": text, "structured": {"notes": shown, "total": len(notes)}}


def tool_search_notes(args: dict) -> dict:
    query = (_str_arg(args, "query") or "").strip()
    notes = _load(notes_path())
    words = query.lower().split()
    hits = [n for n in notes if all(w in str(n.get("text", "")).lower() for w in words)]
    if not query:
        head = f"no query given; showing all {len(hits)} notes"
    else:
        head = f"{len(hits)} note(s) match {query!r}"
    text = head + ("\n" + "\n".join(_fmt(n) for n in hits[-200:]) if hits else "")
    return {"text": text, "structured": {"query": query, "notes": hits[-200:]}}


HANDLERS = {"add_note": tool_add_note, "list_notes": tool_list_notes, "search_notes": tool_search_notes}


# ---------------------------------------------------------------- protocol
class RpcError(Exception):
    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code, self.message = code, message


def _tool_result(text: str, is_error: bool = False, structured: dict | None = None) -> dict:
    res = {"content": [{"type": "text", "text": text}], "isError": is_error}
    if structured is not None:
        res["structuredContent"] = structured
    return res


def call_tool(params: dict) -> dict:
    name = params.get("name")
    if not isinstance(name, str) or not name:
        raise RpcError(INVALID_PARAMS, "tools/call needs params.name (string)")
    args = params.get("arguments")
    if args is None:
        args = {}
    if not isinstance(args, dict):
        raise RpcError(INVALID_PARAMS, "tools/call params.arguments must be an object")
    if name not in TOOL_NAMES:
        return _tool_result(f"unknown tool '{name}'. Available: {', '.join(sorted(TOOL_NAMES))}", True)
    try:
        out = HANDLERS[name](args)
    except ToolFailure as exc:
        return _tool_result(str(exc), True)
    except OSError as exc:
        log(f"{name} failed: {exc.__class__.__name__}: {exc}")
        return _tool_result(f"could not access the notes file: {exc.strerror or exc}", True)
    return _tool_result(out["text"], False, out.get("structured"))


def handle(msg) -> dict | None:
    """Handle one decoded JSON-RPC message; return the response or None for notifications."""
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0":
        return _error(msg.get("id") if isinstance(msg, dict) else None, INVALID_REQUEST, "invalid JSON-RPC 2.0 message")
    rid = msg.get("id")
    method = msg.get("method")
    if method is None:
        return None  # a response to something we never sent; ignore
    if not isinstance(method, str):
        return _error(rid, INVALID_REQUEST, "method must be a string")
    if "id" not in msg:
        return None  # notification (notifications/initialized, notifications/cancelled, ...)
    params = msg.get("params")
    if params is None:
        params = {}
    if not isinstance(params, dict):
        return _error(rid, INVALID_PARAMS, "params must be an object")
    try:
        if method == "initialize":
            asked = params.get("protocolVersion")
            result = {"protocolVersion": asked if asked in KNOWN_VERSIONS else PROTOCOL_VERSION,
                      "capabilities": {"tools": {"listChanged": False}},
                      "serverInfo": {"name": SERVER_NAME, "title": "AgentRoom notes", "version": SERVER_VERSION},
                      "instructions": "Keep short notes for the agent. Notes persist in notes.json in the "
                                      "agent workspace."}
        elif method == "ping":
            result = {}
        elif method == "tools/list":
            result = {"tools": TOOLS}
        elif method == "tools/call":
            result = call_tool(params)
        else:
            raise RpcError(METHOD_NOT_FOUND, f"method not found: {method}")
    except RpcError as exc:
        return _error(rid, exc.code, exc.message)
    except Exception as exc:  # never die on one bad request
        log(f"internal error on {method}: {exc.__class__.__name__}: {exc}")
        return _error(rid, INTERNAL_ERROR, "internal error")
    return {"jsonrpc": "2.0", "id": rid, "result": result}


def _error(rid, code: int, message: str) -> dict:
    return {"jsonrpc": "2.0", "id": rid, "error": {"code": code, "message": message}}


def serve(stdin=None, stdout=None) -> None:
    stdin = stdin or sys.stdin.buffer
    stdout = stdout or sys.stdout
    for raw in stdin:
        line = raw.decode("utf-8", errors="replace").strip() if isinstance(raw, bytes) else raw.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            resp = _error(None, PARSE_ERROR, "parse error: each line must be one JSON object")
        else:
            if isinstance(msg, list):
                resp = _error(None, INVALID_REQUEST, "JSON-RPC batches are not supported (MCP 2025-06-18)")
            else:
                resp = handle(msg)
        if resp is not None:
            stdout.write(json.dumps(resp) + "\n")  # ASCII-escaped: safe on any stdout encoding
            stdout.flush()


def main() -> int:
    log(f"ready; notes file {notes_path()}")
    try:
        serve()
    except (KeyboardInterrupt, BrokenPipeError):
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
