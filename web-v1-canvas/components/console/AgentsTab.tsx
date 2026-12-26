'use client';
import { useState } from 'react';
import { api, errorText, type Agent, type HireRequest, type Me } from '../../lib/api';
import { useLoad } from '../../lib/useLoad';
import AvatarPicker, { AvatarSwatch } from '../AvatarPicker';
import { avatarStyle } from '../../lib/office/painter';

export const BUILTIN_TOOLS = ['list_files', 'read_file', 'write_file', 'search', 'run_tests', 'send_email'];
const DEFAULT_MODELS: Record<string, string> = { ollama: 'qwen3.5:9b', mock: 'mock-1', openai: 'gpt-4o-mini' };

function emptyForm(): HireRequest {
  return {
    name: '',
    role: '',
    avatar: 'dev-1',
    floor: '',
    llm: { provider: 'ollama', model: DEFAULT_MODELS.ollama },
    skills: [],
    tools: ['list_files', 'read_file', 'write_file'],
    connectors: [],
    limits: { max_cost_usd_per_day: 1, needs_approval_for: ['send_email'] },
  };
}

function fromAgent(a: Agent): HireRequest {
  const base = emptyForm();
  return {
    ...base,
    name: a.name ?? '',
    role: a.role ?? '',
    avatar: a.avatar ?? base.avatar,
    office_id: a.office_id,
    floor: a.floor ?? '',
    llm: { ...base.llm, ...(a.llm ?? {}) },
    skills: a.skills ?? [],
    tools: a.tools ?? [],
    connectors: a.connectors ?? [],
    limits: { ...base.limits, ...(a.limits ?? {}) },
  };
}

function toggle(list: string[], v: string): string[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

function CheckList({ legend, options, value, onChange, empty }: { legend: string; options: string[]; value: string[]; onChange: (v: string[]) => void; empty: string }) {
  return (
    <fieldset className="checklist">
      <legend>{legend}</legend>
      {options.length === 0 ? (
        <p className="muted small">{empty}</p>
      ) : (
        options.map((o) => (
          <label key={o} className="check">
            <input type="checkbox" checked={value.includes(o)} onChange={() => onChange(toggle(value, o))} /> {o}
          </label>
        ))
      )}
    </fieldset>
  );
}

function AgentForm({ me, initial, editing, onDone, onCancel }: { me: Me | null; initial: HireRequest; editing: Agent | null; onDone: () => void; onCancel: () => void }) {
  const [f, setF] = useState<HireRequest>(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const catalogs = useLoad(async () => {
    const [skills, tools, connectors, offices, keys] = await Promise.all([
      api.skills().catch(() => []),
      api.tools().catch(() => []),
      api.connectors().catch(() => []),
      api.offices().catch(() => []),
      api.keys().catch(() => []),
    ]);
    return { skills, tools, connectors, offices, keys };
  });
  const c = catalogs.data;
  const providers = me?.limits?.providers?.length ? me.limits.providers : ['ollama', 'mock', 'openai'];
  const toolNames = Array.from(new Set([...BUILTIN_TOOLS, ...(c?.tools ?? []).map((t) => t.name)]));
  const office = c?.offices.find((o) => o.id === f.office_id) ?? c?.offices[0];
  const floors = office?.floors?.map((fl) => fl.name) ?? [];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body: HireRequest = {
      ...f,
      office_id: f.office_id || office?.id,
      floor: f.floor || floors[0] || 'Main',
      llm: { ...f.llm, key_id: f.llm.key_id || undefined },
    };
    try {
      if (editing) await api.updateAgent(editing.id, body);
      else await api.hire(body);
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const set = <K extends keyof HireRequest>(k: K, v: HireRequest[K]) => setF((x) => ({ ...x, [k]: v }));

  return (
    <form className="card form-grid" onSubmit={submit} aria-labelledby="hire-title">
      <h2 id="hire-title" className="span-2">
        {editing ? `Edit ${editing.name}` : 'Hire an agent'}
      </h2>
      <label className="field">
        <span>Name</span>
        <input value={f.name} onChange={(e) => set('name', e.target.value)} required maxLength={40} />
      </label>
      <label className="field">
        <span>Role</span>
        <input value={f.role} onChange={(e) => set('role', e.target.value)} required placeholder="Coder, Tester, Writer…" maxLength={60} />
      </label>
      <div className="span-2">
        <AvatarPicker value={f.avatar} onChange={(v) => set('avatar', v)} />
      </div>
      {(c?.offices.length ?? 0) > 1 && (
        <label className="field">
          <span>Office</span>
          <select value={f.office_id ?? office?.id ?? ''} onChange={(e) => set('office_id', e.target.value)}>
            {c!.offices.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field">
        <span>Floor</span>
        {floors.length ? (
          <select value={f.floor || floors[0]} onChange={(e) => set('floor', e.target.value)}>
            {floors.map((fl) => (
              <option key={fl}>{fl}</option>
            ))}
          </select>
        ) : (
          <input value={f.floor} onChange={(e) => set('floor', e.target.value)} placeholder="Main" />
        )}
      </label>
      <label className="field">
        <span>LLM provider</span>
        <select
          value={f.llm.provider}
          onChange={(e) => set('llm', { provider: e.target.value, model: DEFAULT_MODELS[e.target.value] ?? '' })}
        >
          {providers.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Model</span>
        <input value={f.llm.model} onChange={(e) => set('llm', { ...f.llm, model: e.target.value })} required />
      </label>
      {f.llm.provider === 'openai' && (
        <label className="field">
          <span>API key</span>
          <select value={f.llm.key_id ?? ''} onChange={(e) => set('llm', { ...f.llm, key_id: e.target.value || null })}>
            <option value="">Choose a saved key</option>
            {(c?.keys ?? []).map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="field">
        <span>Max cost per day (USD)</span>
        <input
          type="number"
          min={0}
          step={0.01}
          value={f.limits.max_cost_usd_per_day}
          onChange={(e) => set('limits', { ...f.limits, max_cost_usd_per_day: Number(e.target.value) })}
        />
      </label>
      <CheckList legend="Skills" options={(c?.skills ?? []).map((s) => s.name)} value={f.skills} onChange={(v) => set('skills', v)} empty="No skills in the catalog yet." />
      <CheckList legend="Tools" options={toolNames} value={f.tools} onChange={(v) => set('tools', v)} empty="No tools." />
      <CheckList
        legend="Connectors"
        options={(c?.connectors ?? []).map((x) => x.name)}
        value={f.connectors}
        onChange={(v) => set('connectors', v)}
        empty="No connectors yet (Pro plan and up)."
      />
      <CheckList
        legend="Needs my approval before"
        options={toolNames}
        value={f.limits.needs_approval_for}
        onChange={(v) => set('limits', { ...f.limits, needs_approval_for: v })}
        empty=""
      />
      {error && (
        <p className="error span-2" role="alert">
          {error}
        </p>
      )}
      <div className="btn-row span-2">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Saving…' : editing ? 'Save changes' : 'Hire'}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function isFired(a: Agent): boolean {
  return a.fired === true || a.state === 'fired' || !!a.fired_at;
}

export default function AgentsTab({ me }: { me: Me | null }) {
  const agents = useLoad(() => api.agents());
  const [form, setForm] = useState<{ editing: Agent | null } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const list = agents.data ?? [];
  const activeCount = list.filter((a) => !isFired(a)).length;

  async function fire(a: Agent) {
    setError(null);
    try {
      await api.fire(a.id, reason);
      setConfirm(null);
      setReason('');
      await agents.reload();
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <p className="muted">
          {activeCount} active agent{activeCount === 1 ? '' : 's'}
          {me?.limits?.agents ? ` of ${me.limits.agents} on your ${me.plan} plan` : ''}
        </p>
        {!form && (
          <button type="button" className="btn btn-primary" onClick={() => setForm({ editing: null })}>
            Hire an agent
          </button>
        )}
      </div>
      {form && (
        <AgentForm
          key={form.editing?.id ?? 'new'}
          me={me}
          editing={form.editing}
          initial={form.editing ? fromAgent(form.editing) : emptyForm()}
          onCancel={() => setForm(null)}
          onDone={() => {
            setForm(null);
            void agents.reload();
          }}
        />
      )}
      {(agents.error || error) && (
        <p className="error" role="alert">
          {error ?? agents.error}
        </p>
      )}
      {list.length === 0 && !agents.loading ? (
        <p className="muted">No agents yet.</p>
      ) : (
        <div className="table-scroll card">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Agent</th>
                <th scope="col">Role</th>
                <th scope="col">Floor</th>
                <th scope="col">LLM</th>
                <th scope="col">Tools</th>
                <th scope="col">State</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((a) => (
                <tr key={a.id} className={isFired(a) ? 'row-fired' : ''}>
                  <td>
                    <span className="agent-cell">
                      <AvatarSwatch a={avatarStyle(a.avatar ?? '', a.id)} size={24} />
                      <strong>{a.name}</strong>
                    </span>
                  </td>
                  <td>{a.role}</td>
                  <td>{a.floor}</td>
                  <td className="small">{a.llm ? `${a.llm.provider}/${a.llm.model}` : '—'}</td>
                  <td className="small">{(a.tools ?? []).join(', ') || '—'}</td>
                  <td>{isFired(a) ? 'fired' : (a.state ?? 'idle')}</td>
                  <td className="actions">
                    {!isFired(a) &&
                      (confirm === a.id ? (
                        <span className="confirm" role="group" aria-label={`Confirm firing ${a.name}`}>
                          <label className="sr-only" htmlFor={`reason-${a.id}`}>
                            Reason
                          </label>
                          <input id={`reason-${a.id}`} placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
                          <button type="button" className="btn btn-danger" onClick={() => fire(a)}>
                            Fire {a.name}
                          </button>
                          <button type="button" className="btn" onClick={() => setConfirm(null)}>
                            Keep
                          </button>
                        </span>
                      ) : (
                        <>
                          <button type="button" className="btn btn-small" onClick={() => setForm({ editing: a })}>
                            Edit
                          </button>
                          <button type="button" className="btn btn-small btn-danger-outline" onClick={() => setConfirm(a.id)}>
                            Fire
                          </button>
                        </>
                      ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">Firing revokes the agent&apos;s connector tokens at once. Its work log and its role&apos;s memory are kept.</p>
    </div>
  );
}
