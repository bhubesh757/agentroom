'use client';

// AgentRoom shell in Bhubesh's design: sidebar (spec navigation tree), top bar, views, dialogs,
// toasts. The store (live core or offline replay) is the only source of data.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { AppCtx } from './context.js';
import {
  ArrowUpRight, Bell, BookOpen, Brain, CalendarDays, ChevronDown, CircleDollarSign, CircleHelp, Command,
  LayoutDashboard, ListTodo, MoreHorizontal, PanelLeftClose, Plug, Rocket, RotateCw, Search, Settings2, Users, Workflow, Wrench,
} from 'lucide-react';
import { selectOverview, selectUiAgents, useStore } from '@/lib/store.js';
import { FLOORS } from '@/lib/floors.js';
import { agentsFromWorld, formatUsd, initialsOf, mergeAgents } from '@/lib/adapters.js';
import { SPEC_TABLE } from '@/lib/office/spec-events.js';
import { Modal, Toasts } from './ui.jsx';
import { CommandCenter } from './views/command.jsx';
import { VirtualOffice } from './views/office.jsx';
import { Employees } from './views/employees.jsx';
import { Tasks } from './views/tasks.jsx';
import { Missions } from './views/missions.jsx';
import { Meetings } from './views/meetings.jsx';
import { Workflows } from './views/workflows.jsx';
import { McpTools } from './views/tools.jsx';
import { Connectors } from './views/connectors.jsx';
import { MemoryView } from './views/memory.jsx';
import { Costs } from './views/costs.jsx';
import { LogsReplay } from './views/logs.jsx';
import { SettingsView } from './views/settings.jsx';
import { WorkspaceDrawer } from './views/workspace.jsx';
import { ApprovalDialog, AssignTaskDialog, FireDialog, HireDialog, InviteDialog } from './dialogs.jsx';

export const VIEWS = [
  { id: 'command', name: 'Command center', icon: LayoutDashboard, group: 'WORKSPACE' },
  { id: 'office', name: 'Virtual office', icon: Command, group: 'WORKSPACE' },
  { id: 'employees', name: 'AI employees', icon: Users, group: 'WORKSPACE' },
  { id: 'tasks', name: 'Tasks', icon: ListTodo, group: 'WORKSPACE' },
  { id: 'missions', name: 'Missions', icon: Rocket, group: 'WORKSPACE' },
  { id: 'meetings', name: 'Meetings', icon: CalendarDays, group: 'OPERATIONS' },
  { id: 'workflows', name: 'Workflows', icon: Workflow, group: 'OPERATIONS' },
  { id: 'tools', name: 'MCP tools', icon: Wrench, group: 'OPERATIONS' },
  { id: 'connectors', name: 'Connectors', icon: Plug, group: 'OPERATIONS' },
  { id: 'memory', name: 'Agent memory', icon: Brain, group: 'OPERATIONS' },
  { id: 'costs', name: 'Costs & usage', icon: CircleDollarSign, group: 'INSIGHTS' },
  { id: 'logs', name: 'Logs & replay', icon: RotateCw, group: 'INSIGHTS' },
  { id: 'settings', name: 'Settings', icon: Settings2, group: 'INSIGHTS' },
];


function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const h = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(h);
  }, [ms]);
  return now;
}

function viewFromHash() {
  if (typeof window === 'undefined') return null;
  const id = window.location.hash.replace(/^#\/?/, '').split('?')[0];
  return VIEWS.some((v) => v.id === id) ? id : null;
}

function liveLabel(mode, replaying) {
  if (replaying) return 'REPLAY';
  if (mode === 'ws') return 'LIVE';
  if (mode === 'polling') return 'POLLING';
  if (mode === 'replay') return 'DEMO REPLAY';
  if (mode === 'connecting') return 'CONNECTING';
  return 'OFFLINE';
}

export default function AgentRoomApp({ store, demo = false, initialView = 'office' }) {
  const st = useStore(store);
  const now = useNow(1000);
  const [view, setView] = useState(initialView);
  const [floor, setFloor] = useState(2);
  const [selectedId, setSelectedId] = useState(null);
  const [modal, setModal] = useState(null); // {kind, ...data}
  const [workspaceId, setWorkspaceId] = useState(null);
  const [search, setSearch] = useState('');
  const [toasts, setToasts] = useState([]);
  const [replay, setReplay] = useState(null); // live-mode replay controller (Logs & replay)
  const [officeFloorOpen, setOfficeFloorOpen] = useState(true);

  useEffect(() => {
    const v = viewFromHash();
    if (v) setView(v);
    const onHash = () => { const h = viewFromHash(); if (h) setView(h); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    void store.start();
    return () => store.stop();
  }, [store]);

  const agents = selectUiAgents(st);
  const overview = selectOverview(st, agents, now);
  const isOwner = demo || (st.me?.user?.role ?? 'owner') === 'owner';

  const notify = useCallback((text, kind = 'good', action) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((t) => [...t.slice(-3), { id, text, kind, action }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 6000 : 3200);
  }, []);

  const go = useCallback((id) => {
    setView(id);
    if (typeof window === 'undefined') return;
    try {
      window.history.replaceState(null, '', `#/${id}`);
    } catch {
      /* file:// pages (the offline demo) may refuse replaceState; the view still switches */
    }
  }, []);

  const openModal = useCallback((kind, data = {}) => setModal({ kind, ...data }), []);
  const closeModal = useCallback(() => setModal(null), []);

  const selectAgent = useCallback((agent) => {
    if (!agent) { setSelectedId(null); return; }
    if (agent.floor && agent.floor !== floor) setFloor(agent.floor);
    setSelectedId(agent.id);
  }, [floor]);

  const storeToasts = st.notices.map((n) => ({
    ...n,
    id: `s${n.id}`,
    action: n.kind === 'approval' && n.agentId && !demo ? { label: 'Review', run: () => { store.dismissNotice(n.id); openModal('approval', { agentId: n.agentId }); } } : null,
  }));
  useEffect(() => {
    if (!st.notices.length || demo) return undefined;
    const oldest = st.notices[0];
    const h = setTimeout(() => store.dismissNotice(oldest.id), oldest.kind === 'approval' ? 9000 : 5000);
    return () => clearTimeout(h);
  }, [st.notices, store, demo]);

  // In live mode the replay player (Logs & replay) can take over the office; demo mode *is* a replay.
  const replayState = useReplayState(replay);
  const office = useMemo(() => {
    if (replay && replayState) return { agents: replayAgents(replayState), snapKey: replayState.snapKey, world: replayState.world, replaying: true };
    return { agents, snapKey: st.replay?.snapKey ?? 0, world: st.world, replaying: false };
  }, [replay, replayState, agents, st.replay?.snapKey, st.world]);

  const ctx = {
    store, st, agents, overview, now, demo, isOwner, notify, go, openModal, closeModal, selectAgent, selectedId, setSelectedId,
    floor, setFloor, search, setSearch, openWorkspace: setWorkspaceId, replay, setReplay, office,
  };

  if (st.phase === 'error') {
    return (
      <div className="auth-shell">
        <section className="auth-card">
          <div className="sidebar-brand auth-brand"><div className="brand-icon"><span>a</span><i /></div><span className="brand-word">agentroom</span></div>
          <h1>Can't load your office</h1>
          <p className="auth-sub">{st.error}</p>
          <button className="button primary-button modal-submit" onClick={() => store.start()}>Try again</button>
          <a className="auth-switch" href="/app/login/">Sign in again</a>
        </section>
      </div>
    );
  }

  const org = st.me?.org?.name ?? (st.phase === 'loading' || st.phase === 'idle' ? 'Loading…' : 'Workspace');
  const email = st.me?.user?.email ?? '';
  const role = st.me?.user?.role ?? 'owner';
  const plan = st.me?.plan ?? st.me?.org?.plan ?? '';
  const viewMeta = VIEWS.find((v) => v.id === view) ?? VIEWS[1];
  const openTasks = (overview?.tasks?.queued ?? 0) + (overview?.tasks?.running ?? 0);
  const pending = st.approvals.length;
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const a of office.agents) counts[a.floor] = (counts[a.floor] ?? 0) + 1;
  const label = liveLabel(st.liveMode, office.replaying);

  const workspaceAgent = workspaceId ? agents.find((a) => a.id === workspaceId) ?? null : null;

  return (
    <AppCtx.Provider value={ctx}>
      <div className="app-shell">
        <aside className="sidebar">
          <div className="sidebar-brand"><div className="brand-icon"><span>a</span><i /></div><span className="brand-word">agentroom</span><span className="brand-beta">{demo ? 'DEMO' : 'HQ'}</span><button className="collapse-button" aria-label="Collapse navigation"><PanelLeftClose size={15} /></button></div>
          <button className="workspace-picker" onClick={() => go('settings')}><span className="workspace-logo">{initialsOf(org).slice(0, 1)}</span><span className="workspace-copy"><b>{org}</b><small>{plan ? `${plan[0].toUpperCase()}${plan.slice(1)} plan` : ' '}</small></span><ChevronDown size={14} /></button>
          <nav className="side-nav" aria-label="Main">
            {['WORKSPACE', 'OPERATIONS', 'INSIGHTS'].map((group) => (
              <div className={`nav-group ${group === 'INSIGHTS' ? 'bottom-nav-group' : ''}`} key={group}>
                <div className="nav-label">{group}</div>
                {VIEWS.filter((v) => v.group === group).map(({ id, name, icon: Icon }) => (
                  <div key={id}>
                    <button className={`nav-item ${view === id ? 'active' : ''}`} aria-current={view === id ? 'page' : undefined} onClick={() => { go(id); if (id === 'office') setOfficeFloorOpen(true); }}>
                      <Icon size={16} strokeWidth={1.8} /><span>{name}</span>
                      {id === 'tasks' && openTasks > 0 && <em className="nav-count">{openTasks}</em>}
                      {id === 'office' && (pending > 0 ? <em className="nav-count alert">{pending}</em> : <i className="nav-live" />)}
                      {id === 'costs' && <span className="nav-caption">{formatUsd(overview?.spend_today_usd ?? 0)}</span>}
                    </button>
                    {id === 'office' && view === 'office' && officeFloorOpen && (
                      <div className="nav-floors">
                        {FLOORS.map((f) => (
                          <button key={f.id} className={`nav-floor ${floor === f.id ? 'active' : ''}`} onClick={() => { setFloor(f.id); setSelectedId(null); }}>
                            <span>{f.code}</span>{f.name}<em>{counts[f.id] || ''}</em>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </nav>
          <div className="sidebar-bottom">
            <button className="help-card" onClick={() => openModal('guide')}><div className="help-icon"><CircleHelp size={15} /></div><div><b>Need a hand?</b><span>How the office works</span></div><ArrowUpRight size={13} /></button>
            <button className="profile-switch" onClick={() => go('settings')}><div className="human-avatar">{initialsOf(email.split('@')[0] || '?')}</div><span><b title={email}>{email || '—'}</b><small>{demo ? 'Offline demo' : role === 'owner' ? 'Workspace owner' : 'Member'}</small></span><MoreHorizontal size={17} /></button>
          </div>
        </aside>

        <main className="main-area">
          <header className="topbar">
            <div className="breadcrumb"><span>{org}</span><span className="slash">/</span><strong>{viewMeta.name}</strong><span className={`live-status ${label === 'LIVE' ? '' : 'muted'}`}><i /> {label}</span></div>
            <div className="topbar-right">
              <label className="search-box"><Search size={14} /><input aria-label="Search agents" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search agents, tasks…" /><kbd>⌘ K</kbd></label>
              <button className="top-icon" aria-label="Notifications" onClick={() => { if (pending) { go('office'); notify(`${pending} approval${pending > 1 ? 's' : ''} waiting for you`, 'approval'); } else notify('You’re all caught up'); }}><Bell size={16} />{pending > 0 && <i />}</button>
              <button className="top-icon help-top" aria-label="Help" onClick={() => openModal('guide')}><CircleHelp size={16} /></button>
              <div className="top-user" title={email}>{initialsOf(email.split('@')[0] || '?')}</div>
            </div>
          </header>
          <div className="page-content">
            {st.phase !== 'ready' && !demo ? (
              <div className="scene-loading page-loading"><div className="loading-orbit"><span /></div><b>Opening the office</b><small>Loading your workspace…</small></div>
            ) : (
              <ViewSwitch view={view} />
            )}
            <footer className="page-footer"><span>AGENTROOM <i>·</i> {org.toUpperCase()}</span><span>Built for thoughtful work <b>✳</b></span><span>{healthText(overview, st)} <i>·</i> <em className={healthOk(overview) ? '' : 'bad'} /></span></footer>
          </div>
        </main>

        {modal?.kind === 'task' && <AssignTaskDialog initialAssignee={modal.agentId} onClose={closeModal} />}
        {modal?.kind === 'invite' && <InviteDialog onClose={closeModal} />}
        {modal?.kind === 'hire' && <HireDialog floor={modal.floor} slot={modal.slot} editAgent={modal.agent} onClose={closeModal} />}
        {modal?.kind === 'fire' && <FireDialog agent={modal.agent} onClose={closeModal} />}
        {modal?.kind === 'approval' && <ApprovalDialog agentId={modal.agentId} onClose={closeModal} />}
        {modal?.kind === 'guide' && <GuideDialog onClose={closeModal} />}
        {workspaceAgent && <WorkspaceDrawer agent={workspaceAgent} onClose={() => setWorkspaceId(null)} />}
        <Toasts items={[...storeToasts, ...toasts].slice(-4)} onDismiss={(id) => { if (String(id).startsWith('s')) store.dismissNotice(Number(String(id).slice(1))); else setToasts((t) => t.filter((x) => x.id !== id)); }} />
      </div>
    </AppCtx.Provider>
  );
}

function ViewSwitch({ view }) {
  switch (view) {
    case 'command': return <CommandCenter />;
    case 'employees': return <Employees />;
    case 'tasks': return <Tasks />;
    case 'missions': return <Missions />;
    case 'meetings': return <Meetings />;
    case 'workflows': return <Workflows />;
    case 'tools': return <McpTools />;
    case 'connectors': return <Connectors />;
    case 'memory': return <MemoryView />;
    case 'costs': return <Costs />;
    case 'logs': return <LogsReplay />;
    case 'settings': return <SettingsView />;
    default: return <VirtualOffice />;
  }
}

function healthOk(o) {
  const h = o?.health;
  if (!h) return true;
  return h.core !== false && h.gateway !== false && h.relay !== false;
}

function healthText(o, st) {
  if (st.mode === 'demo') return 'Offline replay, no backend';
  const h = o?.health;
  if (!h || o.computed) return st.liveMode === 'ws' ? 'Core + relay connected' : st.liveMode === 'polling' ? 'Core connected (polling)' : 'Connecting';
  const bad = [h.gateway === false && 'gateway', h.relay === false && 'relay'].filter(Boolean);
  return bad.length ? `${bad.join(' + ')} unreachable` : 'All systems go';
}

// ---------- live-mode replay helpers ----------
const noopSub = () => () => {};
function useReplayState(replay) {
  return useSyncExternalStore(replay ? replay.subscribe : noopSub, replay ? replay.getState : () => null, replay ? replay.getState : () => null);
}

let replayMemo = { key: null, out: [] };
function replayAgents(r) {
  const key = `${r.index}|${r.snapKey}`;
  if (replayMemo.key === key) return replayMemo.out;
  const out = mergeAgents(agentsFromWorld(r.world), r.world).map((a) => ({ ...a, cue: r.cues[a.id] ?? null }));
  replayMemo = { key, out };
  return out;
}

function GuideDialog({ onClose }) {
  return (
    <Modal icon={BookOpen} eyebrow="AGENTROOM / FIELD GUIDE" title="How the office works" onClose={onClose} wide text="Everything you see is driven by events from the AgentRoom core. The office never invents behaviour: it replays what the runtime reports.">
      <table className="data-table compact">
        <thead><tr><th>Spec event</th><th>Contract event(s)</th><th>In the office</th></tr></thead>
        <tbody>{SPEC_TABLE.map((r) => <tr key={r.spec}><td><code>{r.spec}</code></td><td>{r.contract.join(', ')}</td><td>{r.cue.replace('_', ' ')}</td></tr>)}</tbody>
      </table>
      <p className="guide-note">Drag to orbit, scroll to zoom, click a robot to inspect it, click “+ Hire” on an empty desk to hire onto it, click “Needs approval” above a robot to review its request.</p>
    </Modal>
  );
}
