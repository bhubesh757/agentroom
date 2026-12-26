'use client';

// Agent workspace drawer: live terminal, task timeline, tool history, LLM usage, files, memory,
// skills/tools/approval policy, approval inbox and errors, all for one agent.
import { useEffect, useMemo, useState } from 'react';
import { Brain, FileText, Search, Terminal, X } from 'lucide-react';
import { useApp } from '../context.js';
import { AgentAvatar, EmptyState, InlineError, shortTime } from '../ui.jsx';
import { ApprovalRow, argsText } from './shared.jsx';
import { STATUS_LABEL, formatTokens, formatUsd } from '@/lib/adapters.js';
import { ApiError, errorText } from '@/lib/api';

export const TABS = ['Terminal', 'Timeline', 'Tools', 'LLM usage', 'Files', 'Memory', 'Policy', 'Approvals', 'Errors'];

/** Merge fetched and live events for one agent: dedupe by id, id order. Pure. */
export function mergeAgentEvents(fetched, recent, agentId) {
  const byId = new Map();
  for (const e of [...fetched, ...recent]) if (e && e.agent_id === agentId) byId.set(e.id, e);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

/** One terminal line for an event (null = not shown in the terminal). Pure. */
export function terminalLine(e) {
  const d = e.data ?? {};
  switch (e.type) {
    case 'tool.call': return { kind: 'call', text: `$ ${d.tool}(${argsText(d.args_preview).slice(0, 200)})` };
    case 'tool.result': return { kind: d.ok === false ? 'err' : 'out', text: `${d.ok === false ? '✗' : '→'} ${d.tool}: ${argsText(d.preview).slice(0, 240)}` };
    case 'llm.call': return { kind: 'llm', text: `◆ ${d.provider}/${d.model} ${d.tokens_in ?? 0}→${d.tokens_out ?? 0} tok · ${formatUsd(d.cost_usd)} · ${Math.round(d.latency_ms ?? 0)} ms` };
    case 'llm.refused': return { kind: 'err', text: `✗ model call refused: ${d.reason}${d.detail ? ` (${argsText(d.detail).slice(0, 120)})` : ''}` };
    case 'agent.state': return { kind: 'state', text: `· ${d.from} → ${d.to}${d.reason ? ` (${String(d.reason).slice(0, 80)})` : ''}` };
    case 'speech': return { kind: 'say', text: `“${String(d.text ?? '').slice(0, 160)}”` };
    case 'task.started': return { kind: 'task', text: `▶ task ${d.task_id} started` };
    case 'task.done': return { kind: 'task', text: `✓ task ${d.task_id} done${d.result ? `: ${String(d.result).slice(0, 160)}` : ''}` };
    case 'task.failed': return { kind: 'err', text: `✗ task ${d.task_id} failed${d.error ? `: ${String(d.error).slice(0, 160)}` : ''}` };
    case 'approval.requested': return { kind: 'err', text: `⏸ waiting for approval to run ${d.tool}` };
    case 'approval.decided': return { kind: 'state', text: `approval ${d.decision}${d.by ? ` by ${d.by}` : ''}` };
    default: return null;
  }
}

function useAgentEvents(store, agentId, lastId) {
  const [fetched, setFetched] = useState([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!store.api) return undefined;
    let alive = true;
    // newest ~4000 events of the tenant window, filtered to this agent by the core (and again here)
    store.api.events(Math.max(0, lastId - 4000), 1000, { agent_id: agentId })
      .then((evs) => { if (alive) setFetched(evs); })
      .catch((e) => { if (alive) setError(errorText(e)); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, agentId]);
  return { fetched, error };
}

export function WorkspaceDrawer({ agent, onClose }) {
  const { store, st, openModal, isOwner } = useApp();
  const [tab, setTab] = useState('Terminal');
  const { fetched, error } = useAgentEvents(store, agent.id, st.world.lastId);
  const events = useMemo(() => mergeAgentEvents(fetched, st.recent, agent.id), [fetched, st.recent, agent.id]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="drawer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={`${agent.name} workspace`}>
        <header className="drawer-head">
          <AgentAvatar agent={agent} size="large" />
          <div><span className="section-eyebrow">AGENT WORKSPACE</span><h2>{agent.name}</h2><p>{agent.role} · {agent.model} · <span className={`profile-state ${agent.status}`}><i />{STATUS_LABEL[agent.status]}</span></p></div>
          <div className="drawer-actions">
            <button className="mini-button" onClick={() => openModal('hire', { agent })}>Edit</button>
            <button className="mini-button danger" disabled={!isOwner} onClick={() => openModal('fire', { agent })}>Fire</button>
            <button className="dots-button" aria-label="Close workspace" onClick={onClose}><X size={15} /></button>
          </div>
        </header>
        <nav className="drawer-tabs" role="tablist">
          {TABS.map((t) => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t}{t === 'Approvals' && st.approvals.some((a) => a.agent_id === agent.id) ? <em className="nav-count alert">{st.approvals.filter((a) => a.agent_id === agent.id).length}</em> : null}</button>)}
        </nav>
        <div className="drawer-body">
          <InlineError text={error} />
          {tab === 'Terminal' && <TerminalTab events={events} />}
          {tab === 'Timeline' && <TimelineTab agent={agent} events={events} />}
          {tab === 'Tools' && <ToolsTab events={events} />}
          {tab === 'LLM usage' && <UsageTab agent={agent} events={events} />}
          {tab === 'Files' && <FilesTab agent={agent} />}
          {tab === 'Memory' && <MemoryTab agent={agent} />}
          {tab === 'Policy' && <PolicyTab agent={agent} />}
          {tab === 'Approvals' && <ApprovalsTab agent={agent} />}
          {tab === 'Errors' && <ErrorsTab events={events} />}
        </div>
      </aside>
    </div>
  );
}

function TerminalTab({ events }) {
  const lines = events.map((e) => ({ e, l: terminalLine(e) })).filter((x) => x.l).slice(-300);
  if (!lines.length) return <EmptyState icon={Terminal} title="Quiet terminal" text="Tool calls, results and model calls stream here while this agent works." />;
  return (
    <div className="terminal" aria-label="Live terminal">
      {lines.map(({ e, l }) => <div key={e.id} className={`term-line ${l.kind}`}><span className="term-time">{shortTime(e.ts)}</span>{l.text}</div>)}
    </div>
  );
}

function TimelineTab({ agent, events }) {
  const { st } = useApp();
  const tasks = st.tasks.filter((t) => (t.assignees ?? []).includes(agent.id)).slice().reverse();
  const steps = events.filter((e) => e.type.startsWith('task.') || e.type === 'meeting.started' || e.type === 'meeting.ended');
  if (!tasks.length && !steps.length) return <EmptyState title="No tasks yet" text="Assign a task and its steps show up here." />;
  return (
    <>
      <table className="data-table compact"><thead><tr><th>Task</th><th>Status</th><th>Result</th></tr></thead>
        <tbody>{tasks.map((t) => <tr key={t.id}><td>{t.title}</td><td><span className={`task-status ${t.status}`}>{t.status}</span></td><td className="muted-cell">{String(t.result ?? t.error ?? '').slice(0, 120)}</td></tr>)}</tbody>
      </table>
      <ol className="timeline">{steps.map((e) => <li key={e.id}><span>{shortTime(e.ts)}</span>{e.type} {e.data?.task_id ?? e.data?.meeting_id ?? ''}</li>)}</ol>
    </>
  );
}

function ToolsTab({ events }) {
  const calls = events.filter((e) => e.type === 'tool.call');
  const results = events.filter((e) => e.type === 'tool.result');
  if (!calls.length) return <EmptyState title="No tool calls yet" />;
  const rows = calls.map((c) => ({ c, r: results.find((r) => r.id > c.id && r.data?.tool === c.data?.tool) })).reverse();
  return (
    <table className="data-table compact"><thead><tr><th>Time</th><th>Tool</th><th>Args</th><th>Result</th></tr></thead>
      <tbody>{rows.map(({ c, r }) => <tr key={c.id}><td className="mono">{shortTime(c.ts)}</td><td><code>{c.data?.tool}</code></td><td className="muted-cell">{argsText(c.data?.args_preview).slice(0, 100)}</td><td className={r?.data?.ok === false ? 'bad-cell' : 'muted-cell'}>{r ? `${r.data?.ok === false ? 'failed' : 'ok'} · ${argsText(r.data?.preview).slice(0, 90)}` : '…'}</td></tr>)}</tbody>
    </table>
  );
}

function UsageTab({ agent, events }) {
  const calls = events.filter((e) => e.type === 'llm.call');
  const sum = calls.reduce((s, e) => ({ tin: s.tin + (e.data?.tokens_in ?? 0), tout: s.tout + (e.data?.tokens_out ?? 0), cost: s.cost + (e.data?.cost_usd ?? 0) }), { tin: 0, tout: 0, cost: 0 });
  const cap = agent.limits?.max_cost_usd_per_day ?? 0;
  return (
    <>
      <div className="stat-row">
        <div><span>TODAY</span><b>{formatUsd(agent.spentToday)}</b><small>of {formatUsd(cap)} cap</small></div>
        <div><span>CALLS TODAY</span><b>{agent.callsToday}</b></div>
        <div><span>TOKENS TODAY</span><b>{formatTokens(agent.tokensToday)}</b></div>
        <div><span>IN THIS LOG</span><b>{calls.length} calls</b><small>{formatTokens(sum.tin)} in · {formatTokens(sum.tout)} out · {formatUsd(sum.cost)}</small></div>
      </div>
      {calls.length === 0 ? <EmptyState title="No model calls yet" /> : (
        <table className="data-table compact"><thead><tr><th>Time</th><th>Model</th><th>Tokens</th><th>Cost</th><th>Latency</th></tr></thead>
          <tbody>{calls.slice(-60).reverse().map((e) => <tr key={e.id}><td className="mono">{shortTime(e.ts)}</td><td className="mono">{e.data?.provider}/{e.data?.model}</td><td className="mono">{e.data?.tokens_in} → {e.data?.tokens_out}</td><td className="mono">{formatUsd(e.data?.cost_usd)}</td><td className="mono">{Math.round(e.data?.latency_ms ?? 0)} ms</td></tr>)}</tbody>
        </table>
      )}
    </>
  );
}

function FilesTab({ agent }) {
  const { store } = useApp();
  const [files, setFiles] = useState(null);
  const [open, setOpen] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    store.api.workspace(agent.id).then((f) => alive && setFiles(f)).catch((e) => alive && setError(e instanceof ApiError && e.status === 404 ? 'This core has no workspace browser yet (needs the v1.1 core).' : errorText(e)));
    return () => { alive = false; };
  }, [store, agent.id]);
  async function view(path) {
    try { setOpen(await store.api.workspaceFile(agent.id, path)); } catch (e) { setError(errorText(e)); }
  }
  if (error) return <InlineError text={error} />;
  if (!files) return <p className="panel-note">Loading files…</p>;
  if (!files.length) return <EmptyState icon={FileText} title="Empty workspace" text="Files the agent writes with write_file appear here." />;
  return (
    <div className="files-split">
      <ul className="file-list">{files.map((f) => <li key={f.path}><button className={open?.path === f.path ? 'on' : ''} onClick={() => view(f.path)}><FileText size={12} /> {f.path}<small>{f.size} B</small></button></li>)}</ul>
      <pre className="file-view" aria-label="File content">{open ? open.content : 'Pick a file to read it.'}</pre>
    </div>
  );
}

export function MemorySearch({ initialRole = '', roles = [] }) {
  const { store } = useApp();
  const [role, setRole] = useState(initialRole);
  const [q, setQ] = useState('');
  const [res, setRes] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function search() {
    if (!role.trim()) { setError('Pick a role: memory is kept per role.'); return; }
    setBusy(true); setError('');
    try { setRes(await store.api.memory(role.trim(), q.trim())); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <div className="memory-search">
      <div className="inline-form">
        <input aria-label="Role" list="memory-roles" value={role} onChange={(e) => setRole(e.target.value)} placeholder="Role, e.g. Coder" />
        <datalist id="memory-roles">{roles.map((r) => <option key={r} value={r} />)}</datalist>
        <input aria-label="Search memory" value={q} onChange={(e) => setQ(e.target.value)} placeholder="What do they remember about…" onKeyDown={(e) => { if (e.key === 'Enter') search(); }} />
        <button className="button primary-button" disabled={busy || !store.api} onClick={search}><Search size={13} /> Search</button>
      </div>
      <InlineError text={error} />
      {res && (res.matches?.length ? (
        <ul className="memory-list">{res.matches.map((m, i) => <li key={m.id ?? i}><span className="chip">{m.kind ?? 'note'}</span><p>{m.text}</p>{m.score !== undefined && <small>score {Number(m.score).toFixed(3)}</small>}</li>)}</ul>
      ) : <EmptyState icon={Brain} title="Nothing remembered yet" text="Memories are written after every finished task and meeting." />)}
    </div>
  );
}

function MemoryTab({ agent }) {
  return <MemorySearch initialRole={agent.role} />;
}

function PolicyTab({ agent }) {
  const { store, notify } = useApp();
  const [needs, setNeeds] = useState(agent.limits?.needs_approval_for ?? []);
  const [cap, setCap] = useState(String(agent.limits?.max_cost_usd_per_day ?? 1));
  const [error, setError] = useState('');
  async function save() {
    const c = Number(cap);
    if (!Number.isFinite(c) || c < 0) { setError('The daily cap must be 0 or more.'); return; }
    try {
      await store.updateAgent(agent.id, { limits: { max_cost_usd_per_day: c, needs_approval_for: needs } });
      notify('Approval policy saved');
    } catch (e) { setError(errorText(e)); }
  }
  return (
    <div className="policy">
      <p className="panel-note">Skills: {agent.skills.length ? agent.skills.join(', ') : 'none'} · Connectors: {agent.connectors.length ? agent.connectors.join(', ') : 'none'}. Use Edit to change tools, skills and connectors.</p>
      <label>Ask me before running</label>
      <div className="check-grid">{agent.tools.map((t) => <label key={t} className={`check-chip ${needs.includes(t) ? 'on' : ''}`}><input type="checkbox" checked={needs.includes(t)} onChange={(e) => setNeeds(e.target.checked ? [...needs, t] : needs.filter((x) => x !== t))} />{t}</label>)}</div>
      <label htmlFor="policy-cap">Daily cost cap (USD)</label>
      <input id="policy-cap" className="field" type="number" min="0" step="0.1" value={cap} onChange={(e) => setCap(e.target.value)} />
      <InlineError text={error} />
      <button className="button primary-button" onClick={save}>Save policy</button>
    </div>
  );
}

function ApprovalsTab({ agent }) {
  const { st } = useApp();
  const list = st.approvals.filter((a) => a.agent_id === agent.id);
  if (!list.length) return <EmptyState title="Nothing waiting" text="When this agent wants to run a tool that needs approval, it waits here." />;
  return <div className="approval-list">{list.map((a) => <ApprovalRow key={a.id} approval={a} />)}</div>;
}

function ErrorsTab({ events }) {
  const errs = events.filter((e) => e.type === 'task.failed' || e.type === 'llm.refused' || (e.type === 'tool.result' && e.data?.ok === false));
  if (!errs.length) return <EmptyState title="No errors" text="Failed tasks, refused model calls and failed tools are listed here." />;
  return <div className="terminal">{errs.slice().reverse().map((e) => <div key={e.id} className="term-line err"><span className="term-time">{shortTime(e.ts)}</span>{terminalLine(e)?.text ?? e.type}</div>)}</div>;
}
