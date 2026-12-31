'use client';

import { useEffect, useState } from 'react';
import { LogOut, UserPlus } from 'lucide-react';
import { useApp } from '../context.js';
import { EmptyState, InlineError, PageHeading, Panel } from '../ui.jsx';
import { ApiError, errorText, setToken } from '@/lib/api';

export const PLAN_COPY = {
  solo: '1 office · 3 agents · Ollama + mock + Gemini (server key)',
  pro: '3 offices · 15 agents · + Gemini / OpenAI (your key) · connectors',
  team: '10 offices · 100 agents · shared catalogs · audit export',
};

export function signOut() {
  setToken(null);
  if (typeof window !== 'undefined') window.location.assign('/app/login/');
}

function ApiKeys() {
  const { st, store, notify, isOwner, demo, go } = useApp();
  const [keys, setKeys] = useState([]);
  const [provider, setProvider] = useState('gemini');
  const [name, setName] = useState('');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const allowed = !!st.me?.limits?.byo_keys;
  useEffect(() => { store.api?.keys().then(setKeys).catch(() => {}); }, [store]);
  async function save(e) {
    e.preventDefault();
    if (!secret.trim()) { setError('Paste the key first.'); return; }
    setBusy(true); setError('');
    try {
      await store.api.addKey({ name: name.trim() || `my ${provider} key`, provider, base_url: null, api_key: secret.trim() });
      setSecret(''); setName('');
      setKeys(await store.api.keys());
      notify('Key stored, encrypted');
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return (
    <Panel eyebrow="API KEYS" title="Bring your own model" className="spaced">
      {(st.me?.server_keys ?? []).includes('gemini') && <p className="panel-note">A Gemini key from the server’s .env is active.</p>}
      {keys.length > 0 && <ul className="member-list">{keys.map((k) => <li key={k.id}><b>{k.name}</b><span className="chip">{k.provider}</span></li>)}</ul>}
      {!allowed ? <p className="panel-note">Storing keys needs the Pro or Team plan: switch above.</p> : (
        <form className="key-form stack-form" onSubmit={save} aria-label="Add API key">
          <label htmlFor="key-provider">Provider</label>
          <select id="key-provider" className="field" value={provider} onChange={(e) => setProvider(e.target.value)}><option value="gemini">Google Gemini</option><option value="openai">OpenAI</option></select>
          <label htmlFor="key-name">Label (optional)</label>
          <input id="key-name" className="field" value={name} onChange={(e) => setName(e.target.value)} />
          <label htmlFor="key-secret">API key</label>
          <input id="key-secret" className="field mono" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
          <InlineError text={error} />
          <button className="button primary-button" type="submit" disabled={busy || demo || !isOwner}>{busy ? 'Saving…' : 'Save key'}</button>
          {keys.some((k) => k.provider === 'gemini') && <button type="button" className="link-button" onClick={() => go('missions')}>Next: start a mission</button>}
        </form>
      )}
    </Panel>
  );
}

export function SettingsView() {
  const { st, store, openModal, notify, isOwner, demo } = useApp();
  const [members, setMembers] = useState(null);
  const [membersError, setMembersError] = useState('');
  const [error, setError] = useState('');
  const plan = st.me?.plan ?? 'solo';
  useEffect(() => {
    if (!store.api) return;
    store.api.members().then(setMembers).catch((e) => setMembersError(e instanceof ApiError && e.status === 404 ? 'The member list needs the v1.1 core.' : errorText(e)));
  }, [store]);
  async function switchPlan(p) {
    setError('');
    try { await store.setPlan(p); notify(`Plan switched to ${p}`); } catch (e) { setError(errorText(e)); }
  }
  return (
    <>
      <PageHeading eyebrow="AGENTROOM / SETTINGS" title="Workspace," accent="settings." text="Your organisation, its people and its plan." />
      <section className="work-grid">
        <div>
          <Panel eyebrow="ORGANISATION" title={st.me?.org?.name ?? '—'}>
            <div className="profile-details">
              <div><span>SIGNED IN AS</span><b>{st.me?.user?.email ?? '—'}</b></div>
              <div><span>YOUR ROLE</span><b>{st.me?.user?.role ?? 'owner'}</b></div>
              <div><span>PLAN</span><b>{plan}</b></div>
            </div>
          </Panel>
          <Panel eyebrow="PLAN" title="Switch plan" className="spaced">
            <p className="panel-note">v1 has no billing: this switch is for development and is only allowed for the owner (and only when the core allows plan switching).</p>
            <div className="plan-grid">{Object.keys(PLAN_COPY).map((p) => <button key={p} className={`plan-card ${plan === p ? 'on' : ''}`} disabled={demo || !isOwner || plan === p} onClick={() => switchPlan(p)}><b>{p}</b><small>{PLAN_COPY[p]}</small>{plan === p && <em>current</em>}</button>)}</div>
            <InlineError text={error} />
          </Panel>
          <ApiKeys />
        </div>
        <aside className="side-stack">
          <Panel eyebrow="PEOPLE" title="Members" actions={isOwner && !demo ? <button className="mini-button" onClick={() => openModal('invite')}><UserPlus size={11} /> Invite teammate</button> : null}>
            {demo ? <EmptyState title="Not in the offline demo" /> : membersError ? <p className="panel-note">{membersError}</p> : !members ? <p className="panel-note">Loading…</p> : members.length === 0 ? <EmptyState title="Just you" /> : (
              <ul className="member-list">{members.map((m) => <li key={m.id}><b>{m.email}</b><span className="chip">{m.role ?? 'member'}</span></li>)}</ul>
            )}
          </Panel>
          {!demo && <button className="button quiet-button full" onClick={signOut}><LogOut size={14} /> Sign out</button>}
        </aside>
      </section>
    </>
  );
}
