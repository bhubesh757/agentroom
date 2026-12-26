'use client';

import { useEffect, useState } from 'react';
import { LogOut, UserPlus } from 'lucide-react';
import { useApp } from '../context.js';
import { EmptyState, InlineError, PageHeading, Panel } from '../ui.jsx';
import { ApiError, errorText, setToken } from '@/lib/api';

export const PLAN_COPY = {
  solo: '1 office · 3 agents · Ollama + mock',
  pro: '3 offices · 15 agents · + OpenAI (your key) · connectors',
  team: '10 offices · 100 agents · shared catalogs · audit export',
};

export function signOut() {
  setToken(null);
  if (typeof window !== 'undefined') window.location.assign('/app/login/');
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
