'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import {
  ArrowUpRight, Check, ChevronDown, ChevronLeft, ChevronRight, Clock3, Command, Focus, Move, MousePointer2, Plus, Radio,
  RotateCw, ShieldAlert, Sun, UserPlus, X, ZoomIn, ZoomOut,
} from 'lucide-react';
import { useApp } from '../context.js';
import { AgentAvatar, PageHeading, timeAgo } from '../ui.jsx';
import { ActivityCard, ApprovalsCard, MetricsRow, RosterCard } from './shared.jsx';
import { ReplayControls } from './replay-controls.jsx';
import { FLOORS, floorById } from '@/lib/floors.js';
import { STATUS_LABEL, floorCounts, formatUsd } from '@/lib/adapters.js';

const OfficeScene = dynamic(() => import('@/components/office-scene.jsx'), { ssr: false, loading: () => <div className="scene-loading"><div className="loading-orbit"><span /></div><b>Preparing the office</b><small>Loading the 3D floor…</small></div> });

/** His office card: toolbar, floor control, 3D stage with overlays. Used by Virtual office and Logs & replay. */
export function OfficeCard({ compact = false }) {
  const { st, office, floor, setFloor, selectedId, setSelectedId, selectAgent, openModal, demo, now } = useApp();
  const [floorMenu, setFloorMenu] = useState(false);
  const [panMode, setPanMode] = useState(false);
  const [ambient, setAmbient] = useState(true);
  const [cameraCommand, setCameraCommand] = useState(null);
  const current = floorById(floor);
  const counts = floorCounts(office.agents);
  const here = office.agents.filter((a) => a.floor === floor);
  const n = (s) => here.filter((a) => a.status === s).length;
  const selected = selectedId ? office.agents.find((a) => a.id === selectedId) : null;
  const camera = (type) => setCameraCommand({ type, id: Date.now() + Math.random() });
  const org = st.me?.org?.name ?? 'AgentRoom';
  const replaying = office.replaying || st.mode === 'demo';
  const conn = office.replaying ? 'REPLAY' : st.mode === 'demo' ? 'DEMO' : st.liveMode === 'ws' ? 'LIVE' : st.liveMode === 'polling' ? 'POLLING' : 'CONNECTING';
  const lastEvent = st.mode === 'demo' ? (st.lastEventAt ? new Date(st.lastEventAt).toLocaleTimeString() : '—') : office.replaying ? 'replay' : timeAgo(st.lastEventAt, now);
  return (
    <div className={`office-card ${compact ? 'compact' : ''}`}>
      <div className="office-toolbar">
        <div className="floor-heading"><div className="floor-symbol"><Command size={16} /></div><div><strong>Virtual office</strong><small>{replaying ? 'Replay' : 'Real time'} · {current.descriptor}</small></div></div>
        <div className="floor-control">
          <button className="floor-nav-arrow" aria-label="Previous floor" onClick={() => { setFloor(floor === 1 ? 4 : floor - 1); setSelectedId(null); }}><ChevronLeft size={15} /></button>
          <button className="floor-select" aria-label="Choose floor" onClick={() => setFloorMenu(!floorMenu)}><span><b>{current.code}</b><i>{current.name}</i></span><em className="floor-count">{counts[floor]}</em><ChevronDown size={13} /></button>
          <button className="floor-nav-arrow" aria-label="Next floor" onClick={() => { setFloor(floor === 4 ? 1 : floor + 1); setSelectedId(null); }}><ChevronRight size={15} /></button>
          {floorMenu && <div className="floor-popover">{FLOORS.map((f) => <button key={f.id} className={f.id === floor ? 'selected' : ''} onClick={() => { setFloor(f.id); setSelectedId(null); setFloorMenu(false); }}><span>{f.code}</span><b>{f.name}</b><small>{counts[f.id]} agent{counts[f.id] === 1 ? '' : 's'} · {f.descriptor}</small>{f.id === floor && <Check size={13} />}</button>)}</div>}
        </div>
        <div className="scene-tools">
          <button className={`scene-tool ${!panMode ? 'selected' : ''}`} onClick={() => setPanMode(false)} title="Rotate view"><MousePointer2 size={14} /></button>
          <button className={`scene-tool ${panMode ? 'selected' : ''}`} onClick={() => setPanMode(true)} title="Pan view"><Move size={14} /></button>
          <span className="tool-rule" />
          <button className="scene-tool" onClick={() => camera('rotate')} title="Rotate 90 degrees"><RotateCw size={14} /></button>
          <button className="scene-tool" onClick={() => camera('out')} title="Zoom out"><ZoomOut size={14} /></button>
          <span className="zoom-value">3D</span>
          <button className="scene-tool" onClick={() => camera('in')} title="Zoom in"><ZoomIn size={14} /></button>
          <button className="scene-tool fit-tool" onClick={() => camera('reset')} title="Reset camera"><Focus size={14} /></button>
          <span className="tool-rule optional-rule" />
          <button className="scene-tool ambient-button" onClick={() => setAmbient(!ambient)} title="Toggle ambient lighting"><Sun size={14} /><i className={ambient ? 'switch on' : 'switch'} /></button>
        </div>
      </div>
      <div className="scene-stage">
        <OfficeScene
          floor={floor}
          agents={office.agents}
          snapKey={office.snapKey}
          selectedId={selectedId}
          onSelect={selectAgent}
          onHire={demo || office.replaying ? null : (f, slot) => openModal('hire', { floor: f, slot })}
          onApproval={demo || office.replaying ? null : (id) => openModal('approval', { agentId: id })}
          panMode={panMode}
          ambientMode={ambient}
          cameraCommand={cameraCommand}
        />
        <div className="scene-topline"><div className="map-pill"><span className="map-cross">⌖</span> {org.toUpperCase()} HQ <i /> FLOOR {current.code}</div><div className="scene-weather"><Radio size={15} /><div><b>{conn}</b><small>{replaying ? 'EVENT LOG' : st.liveMode === 'ws' ? 'RELAY WEBSOCKET' : 'CORE /API/EVENTS'}</small></div></div></div>
        <div className="scene-bottomline"><span><i className="sync-dot" /> {replaying ? 'REPLAY' : 'REALTIME SYNC'}</span><span>LAST EVENT <b>{lastEvent}</b></span><span className="scene-time"><Clock3 size={11} /> {new Date(now).toLocaleTimeString([], { hour12: false })}</span></div>
        {selected && <div className="selection-card"><AgentAvatar agent={selected} /><div className="selection-copy"><b>{selected.name}</b><span>{selected.role}</span><small><i className={`tiny-status ${selected.status}`} />{selected.task}</small></div><button onClick={() => setSelectedId(null)} aria-label="Close agent profile"><X size={13} /></button></div>}
        <div className="scene-legend"><span><i className="legend-active" /> Active <b>{n('active')}</b></span><span><i className="legend-idle" /> Idle <b>{n('idle') + n('meeting')}</b></span><span><i className="legend-away" /> Away <b>{n('away')}</b></span>{n('blocked') > 0 && <span><i className="legend-blocked" /> Blocked <b>{n('blocked')}</b></span>}</div>
        {here.length === 0 && <div className="scene-empty"><b>{current.name} is empty</b><small>{demo || office.replaying ? 'No agents on this floor in the log.' : 'Click “+ Hire” on any desk to hire onto this floor.'}</small></div>}
      </div>
      <div className="scene-hint"><div><span className="hint-icon"><Move size={12} /></span>Drag to orbit <span className="hint-divider" /> <kbd>scroll</kbd> to zoom <span className="hint-divider" /> Select an agent to inspect</div><span className="view-type"><span className="cube-mark">◇</span> PERSPECTIVE VIEW</span></div>
    </div>
  );
}

function Inspector({ agent }) {
  const { setSelectedId, openModal, openWorkspace, now, demo } = useApp();
  const started = agent.currentTask?.started_at ? Date.parse(agent.currentTask.started_at) : null;
  return (
    <div className="inspector-card">
      <div className="side-card-head"><div><span className="section-eyebrow">AGENT PROFILE</span><h2>Teammate details</h2></div><button className="dots-button" aria-label="Close profile" onClick={() => setSelectedId(null)}><X size={14} /></button></div>
      <div className="inspector-identity"><AgentAvatar agent={agent} size="large" /><div><h3>{agent.name}</h3><p>{agent.role}</p><span className={`profile-state ${agent.status}`}><i />{STATUS_LABEL[agent.status]}</span></div></div>
      <div className="profile-task"><span className="section-eyebrow">CURRENT TASK</span><b>{agent.task}</b><div className="task-meta"><span><i />{agent.currentTask ? agent.currentTask.status ?? 'running' : 'No task'}</span><span>{started ? `Started ${timeAgo(started, now)}` : ''}</span></div></div>
      <div className="profile-details">
        <div><span>MODEL</span><b>{agent.model || '—'}</b></div>
        <div><span>TOKENS TODAY</span><b>{agent.usage}</b></div>
        <div><span>SPENT TODAY</span><b>{formatUsd(agent.spentToday)} of {formatUsd(agent.limits?.max_cost_usd_per_day ?? 0)}</b></div>
        <div><span>TASKS DONE / FAILED</span><b>{agent.tasksDone} / {agent.tasksFailed}</b></div>
      </div>
      {agent.state === 'blocked' && !demo && <button className="profile-action alert" onClick={() => openModal('approval', { agentId: agent.id })}><ShieldAlert size={13} /> Review approval</button>}
      {!demo && <button className="profile-action" onClick={() => openWorkspace(agent.id)}>Open full workspace <ArrowUpRight size={13} /></button>}
      {!demo && <button className="assign-agent" onClick={() => openModal('task', { agentId: agent.id })}><Plus size={13} /> Assign a task</button>}
    </div>
  );
}

export function VirtualOffice() {
  const { office, selectedId, openModal, demo, isOwner, store } = useApp();
  const selected = selectedId ? office.agents.find((a) => a.id === selectedId) : null;
  return (
    <>
      <PageHeading eyebrow="AGENTROOM / HEADQUARTERS" title="The office," accent="at work." text="A live view of your AI workforce. Step in and see what’s moving.">
        {!demo && isOwner && <button className="button quiet-button" onClick={() => openModal('invite')}><UserPlus size={14} /> Invite teammate</button>}
        {!demo && <button className="button primary-button" onClick={() => openModal('task')}><Plus size={15} /> Assign a task</button>}
      </PageHeading>
      <MetricsRow />
      {demo && store.replay && <ReplayControls controller={store.replay} demo />}
      <section className="work-grid">
        <OfficeCard />
        <aside className="side-stack">
          {selected ? <Inspector agent={selected} /> : <ActivityCard />}
          <ApprovalsCard />
        </aside>
      </section>
      <RosterCard />
    </>
  );
}
