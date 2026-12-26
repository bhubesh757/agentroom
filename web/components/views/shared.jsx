'use client';

// Cards shared by Command center and Virtual office: his metric row, live activity, roster,
// approvals (replaces the old hard-coded "Engineering sprint" card).
import { useState } from 'react';
import {
  Activity, ArrowRight, ArrowUpRight, CalendarDays, Check, ChevronDown, CircleDollarSign, Gauge, MoreHorizontal, Radio,
  ShieldAlert, ShieldCheck, Sparkles, Terminal, UserMinus, UserPlus, Users, X, Zap,
} from 'lucide-react';
import { useApp } from '../context.js';
import { AgentAvatar, EmptyState, Metric, timeAgo } from '../ui.jsx';
import { STATUS_LABEL, formatTokens, formatUsd } from '@/lib/adapters.js';
import { pct, sparkPath } from '@/lib/charts.js';
import { errorText } from '@/lib/api';

const pad = (n) => String(n ?? 0).padStart(2, '0');

export function MetricsRow({ extended = false }) {
  const { overview: o, agents } = useApp();
  const spark = sparkPath(o.done_by_hour ?? []);
  const running = o.tasks.running ?? 0;
  const queued = o.tasks.queued ?? 0;
  const limit = o.daily_limit_usd ?? 0;
  const h = o.health ?? {};
  return (
    <>
      <section className="metrics-grid" aria-label="Workspace overview">
        <Metric icon={Users} label="TEAM ONLINE" value={`${pad(o.agents.active)} / ${pad(o.agents.total)}`} change={o.agents.blocked ? `${o.agents.blocked} need approval` : o.agents.in_meeting ? `${o.agents.in_meeting} in a meeting` : null} accent="violet">
          {agents.length > 0 && <div className="avatar-stack">{agents.slice(0, 5).map((a) => <AgentAvatar key={a.id} agent={a} size="tiny" />)}{agents.length > 5 && <span>+{agents.length - 5}</span>}</div>}
        </Metric>
        <Metric icon={Activity} label="TASKS IN FLIGHT" value={running + queued} accent="blue">
          <div className="metric-bar"><span style={{ width: `${pct(running, running + queued)}%` }} /></div>
          <div className="metric-foot"><span>{running} active</span><span>{queued} queued</span></div>
        </Metric>
        <Metric icon={Check} label="COMPLETED TODAY" value={o.tasks.done_today} change={o.tasks.failed_today ? `${o.tasks.failed_today} failed` : null} changeTone={o.tasks.failed_today ? 'bad' : ''} accent="green">
          <div className="mini-chart" title="Tasks done per hour today (UTC)"><svg viewBox="0 0 146 29" preserveAspectRatio="none"><path className="chart-fill" d={spark.fill} /><path d={spark.line} /></svg></div>
        </Metric>
        <Metric icon={CircleDollarSign} label="AI SPEND TODAY" value={formatUsd(o.spend_today_usd)} accent="amber">
          <div className="spend-limit"><span>Daily limit <b>{formatUsd(limit)}</b></span><div className="limit-track"><i style={{ width: `${pct(o.spend_today_usd, limit)}%` }} /></div></div>
        </Metric>
      </section>
      {extended && (
        <section className="metrics-grid second-row" aria-label="Workspace health">
          <Metric icon={X} label="FAILED TODAY" value={o.tasks.failed_today} accent="amber"><div className="metric-foot single"><span>{o.tasks.total} tasks in total</span></div></Metric>
          <Metric icon={Zap} label="TOKENS TODAY" value={formatTokens(o.tokens_today)} accent="blue"><div className="metric-foot single"><span>in + out, all agents</span></div></Metric>
          <Metric icon={ShieldAlert} label="PENDING APPROVALS" value={o.approvals_pending} accent="violet"><div className="metric-foot single"><span>{o.approvals_pending ? 'agents are waiting for you' : 'nothing waiting'}</span></div></Metric>
          <Metric icon={Gauge} label="SYSTEM HEALTH" value={o.computed ? '—' : h.core && h.gateway !== false && h.relay !== false ? 'OK' : 'Check'} accent="green">
            <div className="health-dots">
              <span className={h.core === false ? 'bad' : 'ok'}>core</span>
              <span className={h.gateway === false ? 'bad' : h.gateway ? 'ok' : 'unknown'}>gateway</span>
              <span className={h.relay === false ? 'bad' : h.relay ? 'ok' : 'unknown'}>relay</span>
            </div>
          </Metric>
        </section>
      )}
    </>
  );
}

const GLYPH = {
  hire: [UserPlus, 'green'], fire: [UserMinus, 'amber'], task: [Check, 'green'], approval: [ShieldAlert, 'amber'], meeting: [CalendarDays, 'violet'],
  tool: [Terminal, 'violet'], llm: [Sparkles, 'violet'], refusal: [ShieldAlert, 'amber'], state: [Activity, 'violet'], speech: [Sparkles, 'violet'], update: [Activity, 'violet'],
};

export function FeedText({ item, world }) {
  const name = item.agentId ? world.agents[item.agentId]?.name : null;
  if (name && item.text.startsWith(name)) return <p><b>{name}</b>{item.text.slice(name.length)}</p>;
  return <p>{item.text}</p>;
}

export function ActivityCard({ limit = 5 }) {
  const { office, now, go, st } = useApp();
  const [filter, setFilter] = useState('Agent events');
  const world = office.world;
  const items = world.feed.filter((f) => filter === 'All activity' || !f.detail).slice(-limit).reverse();
  const mode = office.replaying ? 'replay' : st.liveMode;
  const conn = {
    ws: ['Runtime connected', 'Events arriving in real time'],
    polling: ['Polling the core', 'Relay unavailable, checking every 2 s'],
    connecting: ['Connecting', 'Catching up on events'],
    replay: ['Replaying a log', 'Not live: press Live to return'],
    stopped: ['Not connected', 'Waiting for the core'],
  }[mode] ?? ['Not connected', 'Waiting for the core'];
  return (
    <div className="activity-card">
      <div className="side-card-head"><div><span className="section-eyebrow">WHAT’S HAPPENING</span><h2>Live activity <span className="live-chip"><i /> {office.replaying || st.mode === 'demo' ? 'REPLAY' : 'LIVE'}</span></h2></div><button className="dots-button" aria-label="Activity settings" onClick={() => setFilter(filter === 'All activity' ? 'Agent events' : 'All activity')}><MoreHorizontal size={17} /></button></div>
      <div className="activity-filter"><span>Latest updates</span><button onClick={() => setFilter(filter === 'All activity' ? 'Agent events' : 'All activity')}>{filter}<ChevronDown size={11} /></button></div>
      <div className="activity-feed">
        {items.length === 0 && <EmptyState icon={Radio} title="No events yet" text="Hire an agent or assign a task and you will see it here." />}
        {items.map((item) => {
          const [Icon, tone] = item.tone === 'bad' ? [X, 'amber'] : GLYPH[item.kind] ?? [Sparkles, 'violet'];
          return (
            <div className="activity-row" key={`${item.id}-${item.text.length}`}>
              <div className={`activity-glyph ${tone}`}><Icon size={13} /></div>
              <div className="activity-event"><FeedText item={item} world={world} /><span>{st.mode === 'demo' || office.replaying ? new Date(item.ts).toLocaleTimeString() : timeAgo(Date.parse(item.ts), now)}</span></div>
              <span className="activity-line" />
            </div>
          );
        })}
      </div>
      <button className="activity-link" onClick={() => go('logs')}>Open event stream <ArrowRight size={13} /></button>
      <div className="connection-status"><div className="connection-icon"><Radio size={13} /></div><div><b>{conn[0]}</b><span>{conn[1]}</span></div><span className={`connection-dot ${mode === 'ws' || mode === 'replay' ? '' : 'warn'}`} /></div>
    </div>
  );
}

export function RosterCard() {
  const { agents, search, selectedId, selectAgent, go, openModal, demo } = useApp();
  const list = agents.filter((a) => `${a.name} ${a.role}`.toLowerCase().includes(search.toLowerCase()));
  const active = agents.filter((a) => a.status === 'active').length;
  return (
    <section className="roster-card">
      <div className="roster-heading">
        <div><div className="roster-title"><h2>People in your company</h2><span className="roster-count">{agents.length}</span><span className="roster-live"><i /> {active} active</span></div><p>{agents.length ? 'Meet the agents making things happen.' : 'Nobody works here yet.'}</p></div>
        <div className="roster-actions">{!demo && <button className="roster-view" onClick={() => openModal('hire', {})}><UserPlus size={12} /> Hire</button>}<button className="roster-view" onClick={() => go('employees')}>View directory <ArrowUpRight size={12} /></button></div>
      </div>
      {list.length === 0 ? (
        <EmptyState icon={Users} title={agents.length ? 'No one matches your search' : 'Hire your first AI employee'} text={agents.length ? 'Try another name or role.' : 'Pick a desk on any floor; they walk in through the door.'} />
      ) : (
        <div className="roster-list">
          {list.slice(0, 8).map((agent) => (
            <button key={agent.id} className={`roster-person ${selectedId === agent.id ? 'chosen' : ''}`} onClick={() => { selectAgent(agent); go('office'); }}>
              <AgentAvatar agent={agent} /><div className="roster-person-info"><b>{agent.name}</b><span>{agent.role}</span></div><i className={`roster-state ${agent.status}`} /><span className="roster-state-label">{STATUS_LABEL[agent.status]}</span><ArrowUpRight className="roster-arrow" size={13} />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

export function argsText(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v); } catch { return String(v); }
}

export function ApprovalRow({ approval, compact = false }) {
  const { store, agents, notify } = useApp();
  const [busy, setBusy] = useState('');
  const agent = agents.find((a) => a.id === approval.agent_id);
  async function decide(decision) {
    setBusy(decision);
    try {
      await store.decide(approval.id, decision);
      notify(decision === 'deny' ? 'Denied. The agent will carry on without it.' : 'Approved. The agent continues.');
    } catch (e) {
      notify(errorText(e), 'error');
    } finally {
      setBusy('');
    }
  }
  return (
    <div className={`approval-row ${compact ? 'compact' : ''}`} data-testid="approval-row">
      {agent ? <AgentAvatar agent={agent} size="tiny" /> : <div className="agent-avatar tiny ghost"><span>?</span></div>}
      <div className="approval-copy">
        <p><b>{agent?.name ?? 'An agent'}</b> wants to run <code>{approval.tool}</code></p>
        {argsText(approval.args ?? approval.args_preview) && <span className="approval-args">{argsText(approval.args ?? approval.args_preview).slice(0, 160)}</span>}
      </div>
      <div className="approval-actions">
        <button className="mini-button good" disabled={!!busy} onClick={() => decide('approve')}>{busy === 'approve' ? '…' : 'Approve'}</button>
        <button className="mini-button" disabled={!!busy} onClick={() => decide('deny')}>{busy === 'deny' ? '…' : 'Deny'}</button>
        {!compact && <button className="mini-button ghost" disabled={!!busy} title="Approve and don’t ask again for this tool" onClick={() => decide('approve_remember')}>Always</button>}
      </div>
    </div>
  );
}

export function ApprovalsCard() {
  const { st, demo } = useApp();
  const list = st.approvals;
  return (
    <div className="focus-card approvals-card">
      <div className="focus-head"><div><span className="section-eyebrow">APPROVAL INBOX</span><h2>Waiting for you {list.length > 0 && <span className="roster-count alert">{list.length}</span>}</h2></div></div>
      {list.length === 0 ? (
        <div className="approvals-empty"><ShieldCheck size={15} /><span>No approvals waiting. Agents ask here before running tools you marked “needs approval”.</span></div>
      ) : (
        <div className="approval-list">{list.slice(0, 4).map((a) => (demo ? <div key={a.id} className="approval-row compact"><p><b>{a.tool}</b> waiting (demo is read-only)</p></div> : <ApprovalRow key={a.id} approval={a} compact />))}</div>
      )}
    </div>
  );
}
