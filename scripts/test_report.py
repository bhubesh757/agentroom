"""Builds docs/test-report.html from the suites' result files.
Usage: python3 scripts/test_report.py <reports_dir> <out.html>
Reads: core.xml, core-pg.xml, mcp.xml, web.xml, web-smoke-core.xml (JUnit), gateway.json (go test -json),
relay.txt (cargo test output), e2e.json (tests/e2e/e2e.py with E2E_RESULTS)."""
import html, json, re, sys, datetime, pathlib
import xml.etree.ElementTree as ET

rd, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
NEW = {"web": "frontend merge", "mcp": "MCP servers", "e2e": "full stack"}

def junit(name):
    p = rd / name
    if not p.exists(): return []
    rows = []
    for tc in ET.parse(p).getroot().iter("testcase"):
        st = "skip" if tc.find("skipped") is not None else "fail" if (tc.find("failure") is not None or tc.find("error") is not None) else "pass"
        cls = (tc.get("classname") or "").replace("tests.", "").replace("tests/", "")
        rows.append((cls, tc.get("name"), st))
    return rows

def gotests():
    p = rd / "gateway.json"; rows = {}
    if not p.exists(): return []
    for line in p.read_text().splitlines():
        try: e = json.loads(line)
        except Exception: continue
        if e.get("Test") and e.get("Action") in ("pass", "fail", "skip"):
            rows[(e["Package"].replace("agentroom/gateway/", ""), e["Test"])] = e["Action"]
    return [(k[0], k[1], v) for k, v in sorted(rows.items())]

def rust():
    p = rd / "relay.txt"
    if not p.exists(): return []
    return [("relay", m.group(1), "pass" if m.group(2) == "ok" else "skip" if m.group(2) == "ignored" else "fail")
            for m in re.finditer(r"^test (\S+) \.\.\. (ok|FAILED|ignored)", p.read_text(), re.M)]

def e2e():
    p = rd / "e2e.json"
    return [("full stack", r["name"], "pass" if r["ok"] else "fail") for r in json.loads(p.read_text())] if p.exists() else []

suites = [
    ("web", "Web: your 3D office frontend", "Next.js 16 · vitest + Testing Library", junit("web.xml") + junit("web-smoke-core.xml"), "#9b84f4"),
    ("core", "Core API + agent runtime", "Python · pytest · SQLite", junit("core.xml"), "#7db5fb"),
    ("core-pg", "Core on Postgres + pgvector", "Python · pytest · Postgres 16 + pgvector 0.6", junit("core-pg.xml"), "#7db5fb"),
    ("mcp", "MCP servers", "Python stdio · pytest · real core", junit("mcp.xml"), "#61d9a6"),
    ("gateway", "LLM gateway", "Go · go test -race", gotests(), "#5fd0d8"),
    ("relay", "Realtime relay", "Rust · cargo test", rust(), "#edbb76"),
    ("e2e", "Full stack, end to end", "Postgres+pgvector · Go gateway · Rust relay · core · web · MCP", e2e(), "#f0a7c1"),
]
tot = {s: sum(1 for su in suites for r in su[3] if r[2] == s) for s in ("pass", "fail", "skip")}
total = sum(tot.values())
now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
esc = html.escape

cards = "".join(
    f'<a class="card" href="#{k}" style="--c:{c}"><b>{sum(1 for r in rows if r[2]=="pass")}<small>/{len(rows)}</small></b><span>{esc(t)}</span><i>{esc(sub)}</i>'
    f'{"<em>new: " + esc(NEW[k]) + "</em>" if k in NEW else ""}</a>' for k, t, sub, rows, c in suites)
sections = []
for k, t, sub, rows, c in suites:
    groups = {}
    for cls, name, st in rows: groups.setdefault(cls, []).append((name, st))
    body = "".join(
        f'<details open><summary><span>{esc(cls)}</span><small>{len(items)}</small></summary><ul>' +
        "".join(f'<li class="{st}" data-q="{esc((cls+" "+n).lower())}"><i>{"✓" if st=="pass" else "–" if st=="skip" else "✗"}</i>{esc(n)}</li>' for n, st in items) +
        '</ul></details>' for cls, items in groups.items())
    p = sum(1 for r in rows if r[2] == "pass"); f = sum(1 for r in rows if r[2] == "fail"); sk = len(rows) - p - f
    sections.append(f'<section id="{k}" style="--c:{c}"><header><h2>{esc(t)}</h2><p>{esc(sub)}</p>'
                    f'<span class="pill">{p} passed{f" · "+str(f)+" failed" if f else ""}{" · "+str(sk)+" skipped" if sk else ""}</span></header>{body}</section>')

page = f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AgentRoom test results</title>
<meta name="claude:search" content="Test results for AgentRoom, a SaaS office of AI agents: every test of the Next.js 3D office frontend, the Python core and agent runtime, Postgres with pgvector, the MCP servers, the Go LLM gateway, the Rust realtime relay and a full-stack end-to-end run, with pass, fail and skip marks and a search box. A dark dashboard like a CI report.">
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=DM+Sans:wght@400;500;600;700&family=Manrope:wght@600;700;800&display=swap" rel="stylesheet">
<style>
:root{{color-scheme:dark;--bg:#0b0d13;--s:#11141c;--s2:#151821;--line:#252934;--ink:#eff0f4;--mu:#858a97;--v:#9b84f4;--g:#61d9a6;--r:#ff7b7b}}
:root[data-theme=light]{{color-scheme:dark}}
*{{box-sizing:border-box;min-width:0}}body{{margin:0;background:radial-gradient(ellipse 75% 40% at 70% -10%,rgba(100,83,165,.18),transparent 70%),var(--bg);color:var(--ink);font:15px/1.5 'DM Sans',system-ui,sans-serif;overflow-x:clip}}
.wrap{{max-width:1240px;margin:0 auto;padding:28px 20px 60px}}
.over{{font:500 11px 'DM Mono',monospace;color:var(--v);letter-spacing:.8px}}
h1{{font:800 clamp(32px,5vw,50px)/1.05 Manrope,sans-serif;margin:10px 0 8px;letter-spacing:-1.5px}}h1 span{{color:var(--g)}}
.lede{{color:var(--mu);max-width:70ch;margin:0}}
.big{{display:flex;gap:28px;flex-wrap:wrap;margin:26px 0 8px;align-items:end}}.big div b{{display:block;font:800 52px/1 Manrope,sans-serif}}.big div span{{color:var(--mu);font-size:13px}}
.big .ok b{{color:var(--g)}}.big .bad b{{color:var(--r)}}
.cards{{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,230px),1fr));gap:12px;margin:26px 0}}
.card{{display:block;text-decoration:none;color:inherit;background:var(--s);border:1px solid var(--line);border-top:3px solid var(--c);border-radius:10px;padding:14px 16px}}
.card:hover,.card:focus-visible{{border-color:var(--c);outline:none}}.card b{{font:800 30px Manrope,sans-serif}}.card b small{{font-size:15px;color:var(--mu)}}
.card span{{display:block;font-weight:600;margin-top:2px}}.card i{{display:block;font-style:normal;color:var(--mu);font-size:13px}}.card em{{display:inline-block;margin-top:8px;font:500 11px 'DM Mono',monospace;font-style:normal;color:var(--c)}}
.tools{{position:sticky;top:0;z-index:2;background:rgba(11,13,19,.92);backdrop-filter:blur(6px);padding:10px 0;display:flex;gap:10px;flex-wrap:wrap;align-items:center}}
input{{flex:1;min-width:200px;font:16px 'DM Sans',sans-serif;color:var(--ink);background:var(--s2);border:1px solid var(--line);border-radius:8px;padding:10px 12px;min-height:44px}}
input:focus-visible,button:focus-visible{{outline:2px solid var(--v);outline-offset:2px}}
button{{font:600 14px 'DM Sans',sans-serif;color:var(--ink);background:var(--s2);border:1px solid var(--line);border-radius:8px;padding:0 14px;min-height:44px;cursor:pointer}}button[aria-pressed=true]{{border-color:var(--v);color:var(--v)}}
section{{margin-top:30px;background:var(--s);border:1px solid var(--line);border-radius:12px;padding:18px 18px 8px;border-left:3px solid var(--c)}}
section header{{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:baseline;margin-bottom:8px}}h2{{font:700 20px Manrope,sans-serif;margin:0}}section header p{{margin:0;color:var(--mu);font-size:13px}}
.pill{{margin-left:auto;font:500 12px 'DM Mono',monospace;color:var(--g);background:#18251f;border:1px solid #22392f;border-radius:6px;padding:3px 8px}}
details{{border-top:1px solid var(--line);padding:8px 0}}summary{{cursor:pointer;display:flex;gap:8px;align-items:center;font:500 13px 'DM Mono',monospace;color:#c9cbd4;min-height:32px}}summary small{{color:var(--mu)}}
ul{{list-style:none;margin:6px 0 4px;padding:0;columns:2 340px;column-gap:28px}}li{{break-inside:avoid;display:flex;gap:8px;font-size:13.5px;padding:3px 0;color:#d4d6dd;overflow-wrap:anywhere}}
li i{{font-style:normal;flex:none;width:16px;color:var(--g)}}li.skip i,li.skip{{color:var(--mu)}}li.fail,li.fail i{{color:var(--r)}}
.hide{{display:none!important}}
.notes{{margin-top:30px;color:var(--mu);font-size:14px}}.notes b{{color:var(--ink)}}
footer{{margin-top:36px;color:var(--mu);font:12px 'DM Mono',monospace}}
@media (prefers-reduced-motion:reduce){{*{{transition:none!important}}}}
</style></head><body><div class="wrap">
<div class="over">AGENTROOM / TEST RESULTS</div>
<h1>{tot["pass"]} tests passed, <span>{tot["fail"]} failed.</span></h1>
<p class="lede">Every suite of AgentRoom v1.1, run in the build sandbox on {now}: your 3D office frontend connected to the core API, agent runtime, Postgres with pgvector, MCP servers, the Go LLM gateway and the Rust relay. Skipped tests are live checks that run in another suite here.</p>
<div class="big"><div class="ok"><b>{tot["pass"]}</b><span>passed</span></div><div class="{'bad' if tot['fail'] else ''}"><b>{tot["fail"]}</b><span>failed</span></div><div><b>{tot["skip"]}</b><span>skipped</span></div><div><b>{total}</b><span>test cases</span></div></div>
<div class="cards">{cards}</div>
<div class="tools"><input id="q" type="search" placeholder="Search tests, e.g. approval, pgvector, hire, MCP" aria-label="Search tests"><button id="f" aria-pressed="false">Only failed or skipped</button></div>
{''.join(sections)}
<div class="notes"><p><b>Not covered by these tests:</b> a real web browser (WebGL, how the 3D office looks and moves), real Ollama or OpenAI answers (the deterministic mock model was used), <code>docker compose up</code>, <code>helm install</code> and anything on nova.</p></div>
<footer>Generated by scripts/test_report.py from JUnit, go test -json and cargo test output.</footer>
</div>
<script>{{
const q=document.getElementById('q'),f=document.getElementById('f'),items=[...document.querySelectorAll('li')];
function run(){{const t=q.value.trim().toLowerCase(),only=f.getAttribute('aria-pressed')==='true';
items.forEach(li=>li.classList.toggle('hide',(t&&!li.dataset.q.includes(t))||(only&&li.classList.contains('pass'))));
document.querySelectorAll('details').forEach(d=>d.classList.toggle('hide',![...d.querySelectorAll('li')].some(li=>!li.classList.contains('hide'))));}}
q.addEventListener('input',run);f.addEventListener('click',()=>{{f.setAttribute('aria-pressed',f.getAttribute('aria-pressed')==='true'?'false':'true');run()}});
}}</script></body></html>"""
out.write_text(page)
print(f"wrote {out}: {tot['pass']} passed, {tot['fail']} failed, {tot['skip']} skipped, {total} total")
for k, t, sub, rows, c in suites: print(f"  {k}: {sum(1 for r in rows if r[2]=='pass')}/{len(rows)}")
