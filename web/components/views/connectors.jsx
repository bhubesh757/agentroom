'use client';

import { useEffect, useState } from 'react';
import { Lock, Plug, Plus } from 'lucide-react';
import { useApp } from '../context.js';
import { EmptyState, InlineError, PageHeading, Panel } from '../ui.jsx';
import { errorText } from '@/lib/api';

export const CONNECTOR_KINDS = ['github', 'slack', 'gmail', 'jira', 'notion', 'http'];

export function Connectors() {
  const { store, st, agents, notify, demo, go } = useApp();
  const allowed = !!st.me?.limits?.connectors;
  const [list, setList] = useState(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState('github');
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const load = () => store.api?.connectors().then(setList).catch((e) => setError(errorText(e)));
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [store]);
  async function submit(e) {
    e.preventDefault();
    if (!name.trim() || !token) { setError('Name and token are both needed.'); return; }
    try {
      await store.api.addConnector({ name: name.trim(), kind, token });
      setToken('');
      setName('');
      setError('');
      notify('Connector saved. The token is encrypted and won’t be shown again.');
      load();
    } catch (err) { setError(errorText(err)); setToken(''); }
  }
  const nameOf = (id) => agents.find((a) => a.id === id)?.name ?? 'former agent';
  return (
    <>
      <PageHeading eyebrow="AGENTROOM / CONNECTORS" title="Connectors," accent="locked down." text="Tokens for outside services. The core encrypts them; firing an agent revokes its access." />
      <section className="work-grid">
        <Panel eyebrow="CONNECTED" title={`${list?.length ?? 0} connector${list?.length === 1 ? '' : 's'}`}>
          {demo ? <EmptyState title="Not in the offline demo" /> : !list ? <p className="panel-note">Loading…</p> : list.length === 0 ? <EmptyState icon={Plug} title="No connectors yet" text={allowed ? 'Add one on the right, then grant it when hiring.' : 'Connectors need the Pro or Team plan.'} /> : (
            <table className="data-table compact"><thead><tr><th>Name</th><th>Kind</th><th>Granted to</th><th>Status</th></tr></thead>
              <tbody>{list.map((c) => <tr key={c.id ?? c.name}><td><b>{c.name}</b></td><td>{c.kind}</td><td className="muted-cell">{(c.agents ?? []).map(nameOf).join(', ') || 'nobody'}</td><td><span className={`task-status ${c.revoked ? 'failed' : 'done'}`}>{c.revoked ? 'revoked' : 'active'}</span></td></tr>)}</tbody>
            </table>
          )}
        </Panel>
        <aside className="side-stack">
          <Panel eyebrow="ADD" title="New connector">
            {!allowed ? (
              <div className="plan-gate" role="note"><Lock size={14} /><div><b>Connectors need the Pro or Team plan</b><p>You are on the {st.me?.plan ?? 'solo'} plan.</p><button className="mini-button" onClick={() => go('settings')}>See plans</button></div></div>
            ) : (
              <form className="stack-form" onSubmit={submit} aria-label="Add connector">
                <label htmlFor="cn-name">Name</label>
                <input id="cn-name" className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="team-github" />
                <label htmlFor="cn-kind">Kind</label>
                <select id="cn-kind" className="field" value={kind} onChange={(e) => setKind(e.target.value)}>{CONNECTOR_KINDS.map((k) => <option key={k}>{k}</option>)}</select>
                <label htmlFor="cn-token">Token</label>
                <input id="cn-token" className="field" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="paste once" />
                <InlineError text={error} />
                <button className="button primary-button" type="submit"><Plus size={13} /> Save connector</button>
                <p className="panel-note">The token goes straight to the core and is never shown again.</p>
              </form>
            )}
          </Panel>
        </aside>
      </section>
    </>
  );
}
