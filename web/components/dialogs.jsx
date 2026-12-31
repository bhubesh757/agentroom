'use client';

// Dialogs in his task-modal style. Every one of them calls the core; nothing is simulated.
import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Copy, ShieldAlert, ShieldCheck, Sparkles, UserMinus, UserPlus } from 'lucide-react';
import { useApp } from './context.js';
import { InlineError, Modal } from './ui.jsx';
import { ApprovalRow } from './views/shared.jsx';
import { DESKS_PER_FLOOR, FLOORS, floorNameFor } from '@/lib/floors.js';
import { PALETTE, floorCounts } from '@/lib/adapters.js';
import { ApiError, errorText } from '@/lib/api';

export const DEFAULT_MODELS = { ollama: 'qwen3.5:9b', mock: 'mock-1', openai: 'gpt-4o-mini', gemini: 'gemini-3.8-flash' };
export const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-helium', 'gemini-3.5-flash-lite', 'gemini-4-carbon'];

function planHint(e) {
  return e instanceof ApiError && (e.status === 402 || e.status === 403);
}

export function AssignTaskDialog({ initialAssignee, onClose }) {
  const { agents, store, notify } = useApp();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [first, setFirst] = useState(initialAssignee ?? agents[0]?.id ?? '');
  const [second, setSecond] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    const t = title.trim();
    if (!t) { setError('Give the task a short title.'); document.getElementById('task-brief')?.focus(); return; }
    if (!first) { setError('Pick who should do it.'); return; }
    const assignees = second && second !== first ? [first, second] : [first];
    setBusy(true); setError('');
    try {
      await store.createTask({ title: t, description: description.trim(), assignees });
      const names = assignees.map((id) => agents.find((a) => a.id === id)?.first ?? 'your teammate');
      notify(assignees.length > 1 ? `Kickoff meeting first: ${names.join(' + ')}` : `Task assigned to ${names[0]}`);
      onClose();
    } catch (e) {
      setError(errorText(e));
      if (planHint(e)) notify(errorText(e), 'error');
    } finally { setBusy(false); }
  }
  return (
    <Modal icon={Sparkles} title="Assign a task" text="Give a teammate a clear brief. You can watch the work unfold on the office floor." onClose={onClose}>
      {agents.length === 0 ? <InlineError text="Hire an agent first: tasks need someone to do them." /> : null}
      <label htmlFor="task-brief">Task brief</label>
      <input id="task-brief" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Review the latest onboarding flow" onKeyDown={(e) => { if (e.key === 'Enter') submit(); }} />
      <label htmlFor="task-desc">Details (optional)</label>
      <textarea id="task-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} placeholder="Anything they should know" />
      <label htmlFor="task-agent">Assign to</label>
      <select id="task-agent" value={first} onChange={(e) => setFirst(e.target.value)}>{agents.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.role}</option>)}</select>
      <label htmlFor="task-agent-2">Second assignee (optional: they meet first)</label>
      <select id="task-agent-2" value={second} onChange={(e) => setSecond(e.target.value)}><option value="">Nobody else</option>{agents.filter((a) => a.id !== first).map((a) => <option key={a.id} value={a.id}>{a.name} · {a.role}</option>)}</select>
      <InlineError text={error} />
      <button className="button primary-button modal-submit" disabled={busy || agents.length === 0} onClick={submit}>{busy ? 'Creating…' : 'Create task'} <ArrowRight size={14} /></button>
      <div className="modal-note"><ShieldCheck size={13} /> Agent permissions stay within their workspace</div>
    </Modal>
  );
}

export function inviteLink(code, origin, email = '') {
  return `${origin}/app/signup/?invite=${encodeURIComponent(code)}${email ? `&email=${encodeURIComponent(email)}` : ''}`;
}

export function InviteDialog({ onClose }) {
  const { store, notify } = useApp();
  const [email, setEmail] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) { setError('Enter the teammate’s email address.'); return; }
    setBusy(true); setError('');
    try {
      const r = await store.api.invite(email.trim());
      setResult(r);
    } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? 'This core has no invites yet (needs the v1.1 core).' : errorText(e));
    } finally { setBusy(false); }
  }
  const link = result ? inviteLink(result.invite_code, typeof window !== 'undefined' ? window.location.origin : '', email.trim()) : '';
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); notify('Copied'); } catch { notify('Copy it from the box', 'warn'); }
  }
  return (
    <Modal icon={UserPlus} title="Invite a teammate" text="Bring a person into this workspace. They sign up with the code and join as a member." onClose={onClose}>
      {!result ? (
        <>
          <label htmlFor="invite-email">Invite by email</label>
          <input id="invite-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" onKeyDown={(e) => { if (e.key === 'Enter') submit(); }} />
          <InlineError text={error} />
          <button className="button primary-button modal-submit" disabled={busy} onClick={submit}>{busy ? 'Creating…' : 'Create invite'} <ArrowRight size={14} /></button>
          <div className="modal-note"><ShieldCheck size={13} /> AgentRoom sends no email: you share the link yourself</div>
        </>
      ) : (
        <div className="invite-result">
          <label>Invite link (single use, 7 days)</label>
          <div className="copy-row"><input readOnly value={link} aria-label="Invite link" /><button className="mini-button" onClick={() => copy(link)}><Copy size={11} /> Copy</button></div>
          <label>Invite code</label>
          <div className="copy-row"><input readOnly value={result.invite_code} aria-label="Invite code" /><button className="mini-button" onClick={() => copy(result.invite_code)}><Copy size={11} /> Copy</button></div>
          <p className="panel-note">Only {email.trim()} can use it. Expires {result.expires_at ? new Date(result.expires_at).toLocaleString() : 'in 7 days'}.</p>
          <button className="button quiet-button modal-submit" onClick={onClose}>Done</button>
        </div>
      )}
    </Modal>
  );
}

/** Validate the hire form. Returns an error message or ''. Pure (exported for tests). */
export function validateHire(f, allowedProviders, serverKeys = []) {
  if (!f.name.trim()) return 'Give your new teammate a name.';
  if (!f.role.trim()) return 'What is their role? (e.g. Coder, Researcher)';
  if (!allowedProviders.includes(f.provider)) return `Your plan doesn’t allow ${f.provider}.`;
  if (f.provider === 'openai' && !f.keyId) return 'OpenAI needs one of your API keys (add one in Settings).';
  if (f.provider === 'gemini' && !f.keyId && !serverKeys.includes('gemini')) return 'Gemini needs your API key (add one in Settings).';
  const cap = Number(f.cap);
  if (!Number.isFinite(cap) || cap < 0) return 'The daily cap must be 0 or more dollars.';
  return '';
}

export function hireBody(f, floorNames) {
  return {
    name: f.name.trim(),
    role: f.role.trim(),
    avatar: `bot-${f.color}`,
    floor: floorNameFor(f.floor, floorNames),
    llm: { provider: f.provider, model: f.model.trim() || DEFAULT_MODELS[f.provider] || '', ...(f.keyId ? { key_id: f.keyId } : {}) },
    skills: f.skills,
    tools: f.tools,
    connectors: f.connectors,
    limits: { max_cost_usd_per_day: Number(f.cap), needs_approval_for: f.needsApproval.filter((t) => f.tools.includes(t)) },
  };
}

function useCatalog(store, enabled) {
  const [cat, setCat] = useState({ tools: [], skills: [], connectors: [], keys: [], loaded: false });
  useEffect(() => {
    if (!enabled || !store.api) return;
    let alive = true;
    Promise.allSettled([store.api.tools(), store.api.skills(), store.api.connectors(), store.api.keys()]).then(([t, s, c, k]) => {
      if (!alive) return;
      setCat({
        tools: t.status === 'fulfilled' ? t.value : [],
        skills: s.status === 'fulfilled' ? s.value : [],
        connectors: c.status === 'fulfilled' ? c.value.filter((x) => !x.revoked) : [],
        keys: k.status === 'fulfilled' ? k.value : [],
        loaded: true,
      });
    });
    return () => { alive = false; };
  }, [store, enabled]);
  return cat;
}

function Checks({ options, value, onChange, name, empty }) {
  if (!options.length) return <p className="panel-note">{empty}</p>;
  return (
    <div className="check-grid" role="group" aria-label={name}>
      {options.map((o) => (
        <label key={o} className={`check-chip ${value.includes(o) ? 'on' : ''}`}>
          <input type="checkbox" checked={value.includes(o)} onChange={(e) => onChange(e.target.checked ? [...value, o] : value.filter((x) => x !== o))} />
          {o}
        </label>
      ))}
    </div>
  );
}

export function HireDialog({ floor: initialFloor, slot, editAgent, onClose }) {
  const { store, st, agents, notify } = useApp();
  const editing = !!editAgent;
  const allowed = st.me?.limits?.providers ?? ['ollama', 'mock'];
  const canConnect = !!st.me?.limits?.connectors;
  const cat = useCatalog(store, true);
  const counts = floorCounts(agents);
  const floorNames = (st.offices?.[0]?.floors ?? []).map((f) => f.name);
  const [f, setF] = useState(() => {
    if (editAgent) {
      const r = editAgent.raw ?? {};
      return {
        name: editAgent.name, role: editAgent.role, floor: editAgent.floor, color: Number(/^bot-(\d+)$/.exec(editAgent.avatarId)?.[1] ?? 0),
        provider: r.llm?.provider ?? 'ollama', model: r.llm?.model ?? '', keyId: r.llm?.key_id ?? '',
        skills: r.skills ?? [], tools: r.tools ?? [], connectors: r.connectors ?? [],
        needsApproval: r.limits?.needs_approval_for ?? [], cap: String(r.limits?.max_cost_usd_per_day ?? 1),
      };
    }
    const firstFree = FLOORS.find((x) => (counts[x.id] ?? 0) < DESKS_PER_FLOOR)?.id ?? 1;
    return {
      name: '', role: '', floor: initialFloor ?? firstFree, color: agents.length % PALETTE.length,
      provider: allowed.includes('ollama') ? 'ollama' : allowed[0] ?? 'ollama', model: '', keyId: '',
      skills: [], tools: ['list_files', 'read_file', 'write_file'], connectors: [], needsApproval: [], cap: '1',
    };
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (patch) => setF((x) => ({ ...x, ...patch }));
  const toolNames = useMemo(() => cat.tools.map((t) => t.name), [cat.tools]);
  async function submit() {
    const msg = validateHire(f, allowed, st.me?.server_keys ?? []);
    if (msg) { setError(msg); return; }
    setBusy(true); setError('');
    try {
      const body = hireBody(f, floorNames);
      if (editing) {
        const { name, avatar, llm, skills, tools, connectors, limits } = body;
        await store.updateAgent(editAgent.id, { name, avatar, llm, skills, tools, connectors, limits });
        notify(`${body.name}’s settings were saved`);
      } else {
        await store.hire(body);
        notify(`${body.name} was hired and is walking in`);
      }
      onClose();
    } catch (e) {
      setError(errorText(e));
      if (planHint(e)) notify(errorText(e), 'error');
    } finally { setBusy(false); }
  }
  return (
    <Modal icon={editing ? Sparkles : UserPlus} wide title={editing ? `Edit ${editAgent.first}` : 'Hire an AI employee'} text={editing ? 'Change the model, tools and approval policy. Role and desk stay as they are.' : `They get a desk${slot !== undefined && slot !== null ? ` (desk ${slot + 1})` : ''}, a workspace and the tools you pick, then walk in through the door.`} onClose={onClose}>
      <div className="form-grid">
        <div><label htmlFor="hire-name">Name</label><input id="hire-name" value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Priya" /></div>
        <div><label htmlFor="hire-role">Role</label><input id="hire-role" value={f.role} disabled={editing} onChange={(e) => set({ role: e.target.value })} placeholder="e.g. Coder" /></div>
        <div><label htmlFor="hire-floor">Floor</label>
          <select id="hire-floor" value={f.floor} disabled={editing} onChange={(e) => set({ floor: Number(e.target.value) })}>
            {FLOORS.map((x) => <option key={x.id} value={x.id} disabled={!editing && (counts[x.id] ?? 0) >= DESKS_PER_FLOOR}>{x.code} {x.name} · {DESKS_PER_FLOOR - (counts[x.id] ?? 0)} free desk{DESKS_PER_FLOOR - (counts[x.id] ?? 0) === 1 ? '' : 's'}</option>)}
          </select>
        </div>
        <div><label>Avatar colour</label>
          <div className="swatches" role="radiogroup" aria-label="Avatar colour">{PALETTE.map((p, i) => <button key={p.color} type="button" role="radio" aria-checked={f.color === i} aria-label={`Colour ${i + 1}`} className={`swatch ${f.color === i ? 'on' : ''}`} style={{ background: `linear-gradient(140deg,${p.grad[0]},${p.grad[1]})` }} onClick={() => set({ color: i })} />)}</div>
        </div>
        <div><label htmlFor="hire-provider">LLM provider</label>
          <select id="hire-provider" value={f.provider} onChange={(e) => set({ provider: e.target.value, model: '', keyId: '' })}>{['ollama', 'gemini', 'openai', 'mock'].map((p) => <option key={p} value={p} disabled={!allowed.includes(p)}>{p}{allowed.includes(p) ? '' : ' (upgrade)'}</option>)}</select>
        </div>
        <div><label htmlFor="hire-model">Model</label><input id="hire-model" value={f.model} onChange={(e) => set({ model: e.target.value })} placeholder={DEFAULT_MODELS[f.provider]} list={f.provider === 'gemini' ? 'gemini-models' : undefined} /><datalist id="gemini-models">{GEMINI_MODELS.map((m) => <option key={m} value={m} />)}</datalist></div>
        {(f.provider === 'openai' || f.provider === 'gemini') && (
          <div className="span-2"><label htmlFor="hire-key">API key</label>
            <select id="hire-key" value={f.keyId} onChange={(e) => set({ keyId: e.target.value })}><option value="">{f.provider === 'gemini' && (st.me?.server_keys ?? []).includes('gemini') ? 'Server key from .env' : 'Choose a stored key…'}</option>{cat.keys.filter((k) => k.provider === f.provider).map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select>
          </div>
        )}
        <div><label htmlFor="hire-cap">Daily cost cap (USD)</label><input id="hire-cap" type="number" min="0" step="0.1" value={f.cap} onChange={(e) => set({ cap: e.target.value })} /></div>
      </div>
      <label>Tools (built-ins and your MCP servers)</label>
      <Checks name="Tools" options={toolNames} value={f.tools} onChange={(tools) => set({ tools })} empty={cat.loaded ? 'No tools in the catalog.' : 'Loading tools…'} />
      <label>Needs your approval before running</label>
      <Checks name="Needs approval" options={f.tools} value={f.needsApproval} onChange={(needsApproval) => set({ needsApproval })} empty="Pick tools first." />
      <label>Skills</label>
      <Checks name="Skills" options={cat.skills.map((s) => s.name)} value={f.skills} onChange={(skills) => set({ skills })} empty="No skills in the catalog yet." />
      <label>Connectors</label>
      {canConnect ? <Checks name="Connectors" options={cat.connectors.map((c) => c.name)} value={f.connectors} onChange={(connectors) => set({ connectors })} empty="No connectors yet (add them under Connectors)." /> : <p className="panel-note">Connectors need the Pro or Team plan.</p>}
      <InlineError text={error} />
      <button className="button primary-button modal-submit" disabled={busy} onClick={submit}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Hire'} <ArrowRight size={14} /></button>
    </Modal>
  );
}

export function FireDialog({ agent, onClose }) {
  const { store, notify, setSelectedId } = useApp();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true); setError('');
    try {
      await store.fire(agent.id, reason.trim() || 'fired by user');
      setSelectedId(null);
      notify(`${agent.first} is leaving the office`);
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally { setBusy(false); }
  }
  return (
    <Modal icon={UserMinus} eyebrow="AGENTROOM / TEAM" title={`Fire ${agent.name}?`} text="They stop working, their connector access is revoked and their desk is freed. Their role’s memory stays, so a new hire in the same role picks it up." onClose={onClose}>
      <label htmlFor="fire-reason">Reason (optional)</label>
      <input id="fire-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. role no longer needed" />
      <InlineError text={error} />
      <button className="button danger-button modal-submit" disabled={busy} onClick={submit}>{busy ? 'Firing…' : `Yes, fire ${agent.first}`}</button>
      <button className="button quiet-button modal-submit secondary" onClick={onClose}>Keep {agent.first}</button>
    </Modal>
  );
}

export function ApprovalDialog({ agentId, onClose }) {
  const { st, agents } = useApp();
  const agent = agents.find((a) => a.id === agentId);
  const list = st.approvals.filter((a) => a.agent_id === agentId);
  useEffect(() => {
    if (list.length === 0) {
      const h = setTimeout(onClose, 1200);
      return () => clearTimeout(h);
    }
    return undefined;
  }, [list.length, onClose]);
  return (
    <Modal icon={ShieldAlert} eyebrow="AGENTROOM / APPROVALS" title={`${agent?.first ?? 'Agent'} needs your approval`} text="The agent is paused until you decide. Approve runs the tool once; Always also skips the question next time." onClose={onClose} wide>
      {list.length === 0 ? <p className="panel-note">Nothing waiting any more.</p> : list.map((a) => <ApprovalRow key={a.id} approval={a} />)}
    </Modal>
  );
}

