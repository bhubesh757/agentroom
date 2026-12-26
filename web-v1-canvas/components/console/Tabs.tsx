'use client';
// Console tabs other than Agents: Tasks, Meetings, Catalogs, API keys, Usage, Plan.
import { useState } from 'react';
import { api, errorText, parseCommand, type Agent, type Me } from '../../lib/api';
import { useLoad } from '../../lib/useLoad';
import { BUILTIN_TOOLS } from './AgentsTab';

function activeAgents(list: Agent[] | null): Agent[] {
  return (list ?? []).filter((a) => !(a.fired || a.state === 'fired' || a.fired_at));
}

function Msg({ error, ok }: { error?: string | null; ok?: string | null }) {
  if (error)
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  if (ok)
    return (
      <p className="ok" role="status">
        {ok}
      </p>
    );
  return null;
}

/** Wrap a submit handler with busy / error / success state. */
function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  async function run(fn: () => Promise<string | void>) {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const msg = await fn();
      if (msg) setOk(msg);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, ok, run };
}

function nameMap(list: Agent[] | null): Record<string, string> {
  return Object.fromEntries((list ?? []).map((a) => [a.id, a.name]));
}

// ---------------- Tasks ----------------
export function TasksTab() {
  const tasks = useLoad(() => api.tasks());
  const agents = useLoad(() => api.agents());
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assignees, setAssignees] = useState<string[]>([]);
  const s = useSubmit();
  const names = nameMap(agents.data);

  return (
    <div className="stack">
      <form
        className="card form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void s.run(async () => {
            await api.createTask({ title, description, assignees });
            setTitle('');
            setDescription('');
            setAssignees([]);
            await tasks.reload();
            return assignees.length > 1 ? 'Task created. The team meets first, then gets to work.' : 'Task created.';
          });
        }}
      >
        <h2 className="span-2">New task</h2>
        <label className="field span-2">
          <span>Title</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={120} />
        </label>
        <label className="field span-2">
          <span>Description</span>
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} />
        </label>
        <fieldset className="checklist span-2">
          <legend>Assignees (2 or more start with a kickoff meeting)</legend>
          {activeAgents(agents.data).length === 0 && <p className="muted small">Hire an agent first.</p>}
          {activeAgents(agents.data).map((a) => (
            <label key={a.id} className="check">
              <input
                type="checkbox"
                checked={assignees.includes(a.id)}
                onChange={() => setAssignees((x) => (x.includes(a.id) ? x.filter((y) => y !== a.id) : [...x, a.id]))}
              />{' '}
              {a.name} <span className="muted small">{a.role}</span>
            </label>
          ))}
        </fieldset>
        <div className="span-2">
          <Msg error={s.error} ok={s.ok} />
          <button type="submit" className="btn btn-primary" disabled={s.busy || assignees.length === 0}>
            Create task
          </button>
        </div>
      </form>
      <section className="card" aria-labelledby="tasks-title">
        <h2 id="tasks-title">Tasks</h2>
        <Msg error={tasks.error} />
        {(tasks.data ?? []).length === 0 ? (
          <p className="muted">No tasks yet.</p>
        ) : (
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Title</th>
                  <th scope="col">Assignees</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {tasks.data!.map((t) => (
                  <tr key={t.id}>
                    <td>{t.title}</td>
                    <td>{(t.assignees ?? []).map((a) => names[a] ?? a).join(', ')}</td>
                    <td>{t.status ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

// ---------------- Meetings ----------------
export function MeetingsTab() {
  const meetings = useLoad(() => api.meetings());
  const agents = useLoad(() => api.agents());
  const [topic, setTopic] = useState('');
  const s = useSubmit();
  const names = nameMap(agents.data);
  const everyone = activeAgents(agents.data).map((a) => a.id);

  const start = (t: string) =>
    s.run(async () => {
      if (everyone.length < 2) throw new Error('A meeting needs at least 2 active agents.');
      await api.startMeeting({ topic: t, attendees: everyone });
      setTopic('');
      await meetings.reload();
      return `Meeting “${t}” started with ${everyone.length} agents. Watch it in the Office.`;
    });

  return (
    <div className="stack">
      <section className="card stack" aria-labelledby="standup-title">
        <h2 id="standup-title">Start a meeting</h2>
        <div className="btn-row">
          <button type="button" className="btn btn-primary" disabled={s.busy} onClick={() => void start('Daily standup')}>
            Start standup with everyone
          </button>
        </div>
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            void start(topic);
          }}
        >
          <label className="field grow">
            <span>Or a custom topic</span>
            <input value={topic} onChange={(e) => setTopic(e.target.value)} required maxLength={120} />
          </label>
          <button type="submit" className="btn" disabled={s.busy}>
            Start meeting
          </button>
        </form>
        <Msg error={s.error} ok={s.ok} />
      </section>
      <section className="card" aria-labelledby="past-meetings">
        <h2 id="past-meetings">Meetings</h2>
        <Msg error={meetings.error} />
        {(meetings.data ?? []).length === 0 ? (
          <p className="muted">No meetings yet.</p>
        ) : (
          <ul className="meeting-list">
            {meetings.data!.map((m) => (
              <li key={m.id}>
                <p className="meeting-topic">
                  {m.topic} {m.status && <span className="badge">{m.status}</span>}
                </p>
                <p className="muted small">With {(m.attendees ?? []).map((a) => names[a] ?? a).join(', ')}</p>
                {m.summary && <p className="summary">{m.summary}</p>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

// ---------------- Catalogs ----------------
export function CatalogsTab({ me }: { me: Me | null }) {
  const skills = useLoad(() => api.skills());
  const tools = useLoad(() => api.tools());
  const connectors = useLoad(() => api.connectors());
  const [skill, setSkill] = useState({ name: '', description: '', body: '' });
  const [tool, setTool] = useState({ name: '', command: '' });
  const [conn, setConn] = useState({ name: '', kind: 'github', token: '' });
  const ss = useSubmit();
  const ts = useSubmit();
  const cs = useSubmit();
  const connectorsAllowed = me?.limits?.connectors !== false && me?.plan !== 'solo';

  return (
    <div className="grid-2">
      <section className="card stack" aria-labelledby="skills-title">
        <h2 id="skills-title">Skills</h2>
        <ul className="plain-list">
          {(skills.data ?? []).map((x) => (
            <li key={x.id ?? x.name}>
              <strong>{x.name}</strong> <span className="muted small">{x.description}</span>
            </li>
          ))}
          {(skills.data ?? []).length === 0 && <li className="muted">No skills yet.</li>}
        </ul>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void ss.run(async () => {
              await api.addSkill(skill);
              setSkill({ name: '', description: '', body: '' });
              await skills.reload();
              return 'Skill added.';
            });
          }}
        >
          <h3>Add a skill</h3>
          <label className="field">
            <span>Name</span>
            <input value={skill.name} onChange={(e) => setSkill({ ...skill, name: e.target.value })} required />
          </label>
          <label className="field">
            <span>Description</span>
            <input value={skill.description} onChange={(e) => setSkill({ ...skill, description: e.target.value })} />
          </label>
          <label className="field">
            <span>Instructions (markdown)</span>
            <textarea rows={4} value={skill.body} onChange={(e) => setSkill({ ...skill, body: e.target.value })} required />
          </label>
          <Msg error={ss.error} ok={ss.ok} />
          <button type="submit" className="btn btn-primary" disabled={ss.busy}>
            Add skill
          </button>
        </form>
      </section>

      <section className="card stack" aria-labelledby="tools-title">
        <h2 id="tools-title">Tools</h2>
        <p className="muted small">Built in: {BUILTIN_TOOLS.join(', ')} (sandboxed to each agent&apos;s workspace; send_email only writes to an outbox).</p>
        <ul className="plain-list">
          {(tools.data ?? [])
            .filter((t) => !BUILTIN_TOOLS.includes(t.name))
            .map((t) => (
              <li key={t.id ?? t.name}>
                <strong>{t.name}</strong> <span className="muted small">{t.kind}</span>{' '}
                {t.command && <code className="small">{t.command.join(' ')}</code>}
              </li>
            ))}
        </ul>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void ts.run(async () => {
              const command = parseCommand(tool.command);
              if (!command.length) throw new Error('Enter the command that starts the MCP server.');
              await api.addTool({ name: tool.name, kind: 'mcp_stdio', command });
              setTool({ name: '', command: '' });
              await tools.reload();
              return 'MCP server registered.';
            });
          }}
        >
          <h3>Register an MCP server (stdio)</h3>
          <label className="field">
            <span>Name</span>
            <input value={tool.name} onChange={(e) => setTool({ ...tool, name: e.target.value })} required />
          </label>
          <label className="field">
            <span>Command</span>
            <input
              value={tool.command}
              onChange={(e) => setTool({ ...tool, command: e.target.value })}
              placeholder="python -m my_mcp_server --stdio"
              required
            />
          </label>
          <Msg error={ts.error} ok={ts.ok} />
          <button type="submit" className="btn btn-primary" disabled={ts.busy}>
            Register
          </button>
        </form>
      </section>

      <section className="card stack span-2" aria-labelledby="conn-title">
        <h2 id="conn-title">Connectors</h2>
        {!connectorsAllowed && <p className="notice">Connectors are on the Pro plan and up.</p>}
        <ul className="plain-list">
          {(connectors.data ?? []).map((x) => (
            <li key={x.id ?? x.name}>
              <strong>{x.name}</strong> <span className="muted small">{x.kind}</span> <span className="badge">token stored</span>
            </li>
          ))}
          {(connectors.data ?? []).length === 0 && <li className="muted">No connectors yet.</li>}
        </ul>
        <form
          className="form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            void cs.run(async () => {
              await api.addConnector(conn);
              setConn({ name: '', kind: conn.kind, token: '' });
              await connectors.reload();
              return 'Connector added. The token is encrypted and will never be shown again.';
            });
          }}
        >
          <label className="field">
            <span>Name</span>
            <input value={conn.name} onChange={(e) => setConn({ ...conn, name: e.target.value })} required />
          </label>
          <label className="field">
            <span>Kind</span>
            <select value={conn.kind} onChange={(e) => setConn({ ...conn, kind: e.target.value })}>
              {['github', 'slack', 'gmail', 'jira', 'notion', 'http'].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
          <label className="field span-2">
            <span>Token (stored encrypted, never shown again)</span>
            <input type="password" autoComplete="off" value={conn.token} onChange={(e) => setConn({ ...conn, token: e.target.value })} required />
          </label>
          <div className="span-2">
            <Msg error={cs.error} ok={cs.ok} />
            <button type="submit" className="btn btn-primary" disabled={cs.busy}>
              Add connector
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

// ---------------- API keys ----------------
export function KeysTab({ me }: { me: Me | null }) {
  const keys = useLoad(() => api.keys());
  const [k, setK] = useState({ name: '', provider: 'openai', base_url: '', api_key: '' });
  const s = useSubmit();
  const allowed = me ? me.plan !== 'solo' && me.limits?.byo_keys !== false : true;
  return (
    <div className="stack">
      {!allowed && <p className="notice">Bring-your-own API keys are on the Pro plan and up. Switch plans in the Plan tab.</p>}
      <section className="card" aria-labelledby="keys-title">
        <h2 id="keys-title">Saved keys</h2>
        <Msg error={keys.error} />
        <ul className="plain-list">
          {(keys.data ?? []).map((x) => (
            <li key={x.id}>
              <strong>{x.name}</strong> <span className="muted small">{x.provider}</span> {x.base_url && <code className="small">{x.base_url}</code>}
            </li>
          ))}
          {(keys.data ?? []).length === 0 && <li className="muted">No keys saved.</li>}
        </ul>
      </section>
      <form
        className="card form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void s.run(async () => {
            await api.addKey(k);
            setK({ name: '', provider: k.provider, base_url: '', api_key: '' });
            await keys.reload();
            return 'Key saved. It is encrypted and never shown again.';
          });
        }}
      >
        <h2 className="span-2">Add a key</h2>
        <label className="field">
          <span>Name</span>
          <input value={k.name} onChange={(e) => setK({ ...k, name: e.target.value })} required disabled={!allowed} />
        </label>
        <label className="field">
          <span>Provider</span>
          <select value={k.provider} onChange={(e) => setK({ ...k, provider: e.target.value })} disabled={!allowed}>
            <option>openai</option>
            <option>ollama</option>
          </select>
        </label>
        <label className="field span-2">
          <span>Base URL (optional, OpenAI-compatible)</span>
          <input value={k.base_url} onChange={(e) => setK({ ...k, base_url: e.target.value })} placeholder="https://api.openai.com/v1" disabled={!allowed} />
        </label>
        <label className="field span-2">
          <span>API key (never shown again)</span>
          <input type="password" autoComplete="off" value={k.api_key} onChange={(e) => setK({ ...k, api_key: e.target.value })} required disabled={!allowed} />
        </label>
        <div className="span-2">
          <Msg error={s.error} ok={s.ok} />
          <button type="submit" className="btn btn-primary" disabled={s.busy || !allowed}>
            Save key
          </button>
        </div>
      </form>
    </div>
  );
}

// ---------------- Usage ----------------
export function UsageTab({ me }: { me: Me | null }) {
  const usage = useLoad(() => api.usage());
  const agents = useLoad(() => api.agents());
  const names = nameMap(agents.data);
  const rows = usage.data?.agents ?? [];
  const total = rows.reduce((s, r) => s + (Number(r.spent_usd) || 0), 0);
  return (
    <section className="card" aria-labelledby="usage-title">
      <div className="card-head">
        <h2 id="usage-title">Usage today {usage.data?.day ? `(${usage.data.day}, UTC)` : ''}</h2>
        <button type="button" className="btn btn-small" onClick={() => void usage.reload()}>
          Refresh
        </button>
      </div>
      <Msg error={usage.error} />
      <p>
        Total: <strong>${(me?.usage_today_usd ?? total).toFixed(4)}</strong>
      </p>
      {rows.length === 0 ? (
        <p className="muted">No model calls today.</p>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Agent</th>
                <th scope="col" className="num">Calls</th>
                <th scope="col" className="num">Tokens in</th>
                <th scope="col" className="num">Tokens out</th>
                <th scope="col" className="num">Spent</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.agent_id}>
                  <td>{names[r.agent_id] ?? r.agent_id}</td>
                  <td className="num">{r.calls}</td>
                  <td className="num">{r.tokens_in}</td>
                  <td className="num">{r.tokens_out}</td>
                  <td className="num">${Number(r.spent_usd).toFixed(4)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------------- Plan ----------------
function limitText(v: unknown): string {
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (v === null || v === undefined) return '—';
  return String(v);
}

export function PlanTab({ me, onChanged }: { me: Me | null; onChanged: () => void }) {
  const plans = useLoad(() => api.plans());
  const s = useSubmit();
  return (
    <div className="stack">
      <section className="card" aria-labelledby="plan-title">
        <h2 id="plan-title">
          Current plan: <span className="badge">{me?.plan ?? '…'}</span>
        </h2>
        {me?.limits && (
          <dl className="limits">
            {Object.entries(me.limits).map(([k, v]) => (
              <div key={k}>
                <dt>{k.replace(/_/g, ' ')}</dt>
                <dd>{limitText(v)}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>
      <section className="card stack" aria-labelledby="switch-title">
        <h2 id="switch-title">Switch plan (development)</h2>
        <p className="muted small">Real billing is not part of v1. This switch is for development and admins.</p>
        <Msg error={s.error ?? plans.error} ok={s.ok} />
        <div className="plan-grid">
          {(plans.data ?? []).map((p) => (
            <div key={p.name} className={`plan-card ${p.name === me?.plan ? 'current' : ''}`}>
              <h3>{p.name}</h3>
              {p.limits && (
                <ul className="plain-list small">
                  {Object.entries(p.limits).map(([k, v]) => (
                    <li key={k}>
                      {k.replace(/_/g, ' ')}: {limitText(v)}
                    </li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                className="btn"
                disabled={s.busy || p.name === me?.plan}
                onClick={() =>
                  void s.run(async () => {
                    await api.setPlan(p.name);
                    onChanged();
                    return `Switched to ${p.name}.`;
                  })
                }
              >
                {p.name === me?.plan ? 'Current' : `Switch to ${p.name}`}
              </button>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
