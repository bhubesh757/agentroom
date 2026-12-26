"""A tiny MCP stdio server for tests. Tools: echo, add, has_env, sleep."""
import json
import os
import sys
import time

TOOLS = [
    {"name": "echo", "description": "Echo text", "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}}},
    {"name": "add", "description": "Add a and b", "inputSchema": {"type": "object"}},
    {"name": "has_env", "description": "Is env var set?", "inputSchema": {"type": "object"}},
    {"name": "sleep", "description": "Sleep s seconds", "inputSchema": {"type": "object"}},
]


def reply(rid, result=None, error=None):
    msg = {"jsonrpc": "2.0", "id": rid}
    if error:
        msg["error"] = error
    else:
        msg["result"] = result
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()


def text(t, is_error=False):
    return {"content": [{"type": "text", "text": t}], "isError": is_error}


for line in sys.stdin:
    try:
        msg = json.loads(line)
    except ValueError:
        continue
    method, rid, params = msg.get("method"), msg.get("id"), msg.get("params") or {}
    if rid is None:
        continue  # notification
    if method == "initialize":
        # a stray notification before the response, which clients must skip
        sys.stdout.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/message", "params": {}}) + "\n")
        reply(rid, {"protocolVersion": params.get("protocolVersion"), "capabilities": {"tools": {}},
                    "serverInfo": {"name": "fake", "version": "0.1"}})
    elif method == "tools/list":
        reply(rid, {"tools": TOOLS})
    elif method == "tools/call":
        name, a = params.get("name"), params.get("arguments") or {}
        if name == "echo":
            reply(rid, text(str(a.get("text", ""))))
        elif name == "add":
            reply(rid, text(str(a.get("a", 0) + a.get("b", 0))))
        elif name == "has_env":
            reply(rid, text("yes" if os.environ.get(a.get("name", "")) else "no"))
        elif name == "sleep":
            time.sleep(float(a.get("s", 1)))
            reply(rid, text("slept"))
        else:
            reply(rid, text(f"unknown tool {name}", True))
    else:
        reply(rid, error={"code": -32601, "message": "method not found"})
