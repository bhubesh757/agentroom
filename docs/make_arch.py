"""Draws docs/architecture.svg and docs/architecture.png (python3 docs/make_arch.py; needs cairosvg for PNG)."""
import pathlib, html
OUT = pathlib.Path(__file__).parent
W, H = 2000, 1340
s = []
def rect(x, y, w, h, fill, stroke, rx=10, dash=None, sw=2):
    d = f' stroke-dasharray="{dash}"' if dash else ''
    s.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{d}/>')
def text(x, y, t, size=14, weight="normal", fill="#1f2937", anchor="start"):
    s.append(f'<text x="{x}" y="{y}" font-family="Inter, DejaVu Sans, sans-serif" font-size="{size}" font-weight="{weight}" fill="{fill}" text-anchor="{anchor}">{html.escape(t)}</text>')
def arrow(pts, color="#374151", dash=None, sw=2.4):
    d = f' stroke-dasharray="{dash}"' if dash else ''
    p = " ".join(f"{x},{y}" for x, y in pts)
    s.append(f'<polyline points="{p}" fill="none" stroke="{color}" stroke-width="{sw}" marker-end="url(#a_{color[1:]})"{d}/>')
def num(x, y, n, col):
    s.append(f'<circle cx="{x}" cy="{y}" r="13" fill="{col}"/>'); text(x, y+5, str(n), 13, "bold", "#fff", "middle")
def box(x, y, w, h, title, lines, fill, stroke, dash=None, tsize=15):
    rect(x, y, w, h, fill, stroke, dash=dash)
    text(x+12, y+24, title, tsize, "bold", "#111827")
    for i, l in enumerate(lines):
        text(x+12, y+45+i*17, l, 12.2, fill="#374151")

C = dict(next="#111827", py="#2563eb", go="#0891b2", rust="#c2410c", pg="#15803d", ops="#7c3aed", red="#dc2626", grey="#6b7280")
s.append('<defs>' + ''.join(f'<marker id="a_{c[1:]}" markerWidth="10" markerHeight="8" refX="9" refY="4" orient="auto"><path d="M0,0 L10,4 L0,8 z" fill="{c}"/></marker>' for c in C.values()) + '</defs>')
rect(0, 0, W, H, "#ffffff", "#ffffff", rx=0)
text(30, 44, "AgentRoom v1: a SaaS office where you hire agents, give them skills, MCP tools, connectors and an LLM, and watch them work", 23, "bold")
text(30, 72, "The office is a replay of one append-only event log (Postgres). Only 'thinking' calls a model. Approvals and daily cost caps are enforced by the runtime and the gateway, never by the prompt.", 14, fill="#4b5563")
text(30, 92, "Everything binds 127.0.0.1 by default. Built and tested in the build sandbox; nothing installed on nova, pushed or deployed without Bhubesh's yes.", 14, fill="#4b5563")

# legend
lx = 30; ly = 112
for name, col in [("Next.js / TypeScript", C["next"]), ("Python (FastAPI, asyncio)", C["py"]), ("Go", C["go"]), ("Rust (axum, tokio)", C["rust"]), ("Postgres 17 + pgvector", C["pg"]), ("DevOps / observability", C["ops"]), ("safety gate", C["red"])]:
    rect(lx, ly, 18, 18, col, col, rx=4); text(lx+26, ly+14, name, 13); lx += 26 + len(name)*7.6 + 28

# lane 1 browser
rect(20, 150, 1480, 175, "#f8fafc", "#94a3b8", sw=1.5); text(34, 172, "BROWSER  web/  (Next.js 16, static export, served at /app)", 13, "bold", C["next"])
box(40, 185, 450, 125, "Office view  /office", ["canvas painter + pure reducer over events", "desks per floor, break room, meeting room", "speech bubbles, state colours, cost ticker", "live: Rust relay WS  |  fallback: poll /api/events"], "#ffffff", C["next"])
box(510, 185, 480, 125, "Console  /console", ["Hire form (name, role, avatar, floor, LLM, skills,", "tools, connectors, cost cap, needs-approval list)", "Fire, Tasks, Approvals inbox, Meetings,", "Catalogs, API keys, Usage"], "#ffffff", C["next"])
box(1010, 185, 470, 125, "Sign-in + plan  /login  /signup", ["org (tenant) + owner user, JWT session", "plan badge: Solo (free) | Pro | Team", "limits shown before you hit them"], "#ffffff", C["next"])

# lane 2 control plane + relay
rect(20, 345, 1480, 200, "#eff6ff", "#93c5fd", sw=1.5); text(34, 367, "CONTROL PLANE  services/core  (Python FastAPI :8400)                                         REALTIME  services/relay  (Rust :8401)", 13, "bold", C["py"])
box(40, 380, 330, 150, "Tenancy + auth", ["signup/login, scrypt passwords", "JWT (HS256), per-tenant scoping", "plans + limits enforced on every", "write (agents, offices, providers)"], "#ffffff", C["py"])
box(385, 380, 330, 150, "Office API", ["hire / patch / fire (soft) agents", "fire = revoke connector tokens", "tasks, meetings, approvals", "catalogs: skills | MCP tools | connectors"], "#ffffff", C["py"])
box(730, 380, 330, 150, "Event writer", ["append-only events table", "every change = one event", "publishes each event to relay", "GET /api/events?since= replay"], "#ffffff", C["py"])
box(1100, 380, 380, 150, "WebSocket relay (Rust)", ["POST /internal/publish (shared secret)", "GET /ws?token=JWT&since=id", "per-tenant rooms, 1000-event ring", "never reads the DB; scales alone"], "#fff7ed", C["rust"])

# lane 3 runtime
rect(20, 565, 1480, 215, "#eff6ff", "#93c5fd", sw=1.5); text(34, 587, "AGENT RUNTIME  services/core/agentroom/runtime  (Python asyncio, one task per agent)", 13, "bold", C["py"])
box(40, 600, 400, 165, "State machine", ["idle -> thinking -> acting -> idle", "acting -> blocked (needs approval)", "idle > N s -> on_break -> idle", "task with 2+ agents -> in_meeting", "fired: loop stops, desk freed"], "#ffffff", C["py"])
box(455, 600, 330, 165, "Guard  (safety)", ["tool on needs_approval_for -> BLOCKED", "approve | deny | approve+remember", "plan check: provider allowed?", "cost cap checked before each call", "MEMORY/skills are data, not orders"], "#fef2f2", C["red"])
box(800, 600, 330, 165, "Tools + MCP", ["built-ins sandboxed to workspace:", "list/read/write_file, search,", "run_tests (60 s), send_email (outbox)", "MCP stdio client: tools/list, tools/call", "(Docker+seccomp in k8s)"], "#ffffff", C["py"])
box(1145, 600, 335, 165, "Meetings + memory", ["shared scratchpad, each attendee", "speaks once, one written summary", "after task/meeting: embed + save", "before task: recall top-3 by role", "(re-hired role keeps memory)"], "#ffffff", C["py"])

# lane 4 gateway
rect(20, 800, 1480, 175, "#ecfeff", "#67e8f9", sw=1.5); text(34, 822, "LLM GATEWAY  services/gateway  (Go :8402)", 13, "bold", C["go"])
box(40, 835, 380, 125, "Cost cap pre-check", ["estimate = prompt/4 x in + max x out price", "spent_today + estimate > cap -> 429", "per tenant + agent + UTC day ledger"], "#fef2f2", C["red"])
box(435, 835, 340, 125, "Providers", ["ollama (default, free, your nova box)", "openai-compatible (BYO key, Pro+)", "mock (deterministic, tests + demo)", "fallback: free first, paid on failure"], "#ffffff", C["go"])
box(790, 835, 330, 125, "Metering = billing meter", ["tokens, cost, latency per agent", "GET /v1/usage, /metrics", "BYO keys never logged or stored"], "#ffffff", C["go"])
box(1150, 835, 330, 125, "Embeddings", ["POST /v1/embed (768-dim)", "ollama nomic-embed-text", "mock: hashed, deterministic"], "#ffffff", C["go"])
box(1150, 995, 330, 70, "Ollama on nova :11434 / your API", ["outside models; only the gateway talks to them"], "#fffbeb", "#d97706", dash="6,4")

# lane 5 data
rect(20, 995, 1095, 175, "#f0fdf4", "#86efac", sw=1.5); text(34, 1017, "DATA  Postgres 17 + pgvector :5432  (the only database; SQLite only for unit tests and the zero-setup demo)", 13, "bold", C["pg"])
box(40, 1030, 330, 125, "events  (append-only)", ["id bigserial, tenant, office, agent", "type, data jsonb, ts", "the office replays this"], "#ffffff", C["pg"])
box(385, 1030, 330, 125, "state tables", ["orgs, users, offices, floors, agents", "tasks, approvals, meetings", "skills, tools, connectors, keys"], "#ffffff", C["pg"])
box(730, 1030, 370, 125, "agent_memory  vector(768)", ["HNSW cosine index, keyed by role", "secrets: Fernet-encrypted at rest", "(connector tokens, BYO keys)"], "#ffffff", C["pg"])

# right column devops
rect(1520, 150, 460, 1020, "#f5f3ff", "#c4b5fd", sw=1.5); text(1534, 172, "DEVOPS + OBSERVABILITY  deploy/", 13, "bold", C["ops"])
ops = [("Docker", ["one image per service (multi-stage)", "non-root, read-only rootfs where possible"]),
       ("docker-compose", ["postgres(pgvector), core, gateway, relay,", "web, prometheus, grafana; all 127.0.0.1"]),
       ("Kubernetes + Helm", ["chart deploy/helm/agentroom", "runtime pods scale apart from relay/web", "NetworkPolicy: only gateway egress"]),
       ("Terraform", ["namespace + secrets + helm_release", "against any cluster (kind/k3s/EKS)"]),
       ("GitHub Actions CI", ["pytest, go test, cargo test, next build", "docker build, helm lint, tf validate"]),
       ("Prometheus + Grafana", ["/metrics on core, gateway, relay", "dashboard: cost, calls, approvals, WS", "alerts: cap refusals, gateway 5xx"])]
y = 190
for t, ls in ops:
    box(1540, y, 420, 130, t, ls, "#ffffff", C["ops"]); y += 158

# arrows + numbered flow
arrow([(700, 310), (700, 380)], C["py"]); num(718, 345, 1, C["py"])
arrow([(895, 530), (895, 555), (30, 555), (30, 1092), (40, 1092)], C["pg"]); num(460, 555, 2, C["pg"])
arrow([(1060, 455), (1100, 455)], C["rust"]); num(1080, 440, 3, C["rust"])
arrow([(1290, 380), (1290, 340), (265, 340), (265, 310)], C["rust"]); num(1290, 358, 4, C["rust"])
arrow([(550, 530), (550, 600)], C["py"]); num(568, 565, 5, C["py"])
arrow([(620, 765), (620, 800), (230, 800), (230, 835)], C["go"]); num(420, 800, 6, C["go"])
arrow([(775, 897), (790, 897)], C["go"])
arrow([(1315, 960), (1315, 995)], C["go"], dash="5,4")
arrow([(470, 690), (440, 690)], C["red"]); num(455, 707, 7, C["red"])
arrow([(655, 310), (655, 380)], C["red"], dash="6,4"); arrow([(655, 530), (655, 600)], C["red"], dash="6,4"); num(655, 345, 8, C["red"])
arrow([(1137, 765), (1137, 1092), (1100, 1092)], C["pg"]); num(1137, 790, 9, C["pg"])

# flow legend
rect(20, 1190, 1960, 135, "#f9fafb", "#d1d5db", sw=1.5); text(34, 1212, "ONE TASK, END TO END", 13, "bold")
steps = ["1 You hire an agent (or post a task) in the console -> core API checks your plan limits",
         "2 Core writes agent.hired / task.created to the events table (Postgres)",
         "3 Core publishes the event to the Rust relay   4 relay pushes it to your browser; the office animates (no model call)",
         "5 Runtime moves the agent idle -> thinking; recalls role memory   6 Go gateway checks the cost cap, then calls Ollama (or your key)",
         "7 Model picks a tool on the needs-approval list -> agent BLOCKED   8 you approve in the inbox -> acting -> tool runs in the sandbox",
         "9 task.done: result saved, memory embedded into pgvector, agent goes idle -> break room after N idle seconds"]
for i, st in enumerate(steps):
    text(34 + (i % 2) * 980, 1238 + (i // 2) * 28, st, 13.2, fill="#1f2937")

svg = f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">' + "".join(s) + "</svg>"
(OUT / "architecture.svg").write_text(svg)
try:
    import cairosvg
    cairosvg.svg2png(bytestring=svg.encode(), write_to=str(OUT / "architecture.png"), output_width=W)
except ImportError:
    print("cairosvg not installed: wrote SVG only")
print("ok")
