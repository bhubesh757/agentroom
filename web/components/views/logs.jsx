'use client';

import { useMemo, useState, useSyncExternalStore } from 'react';
import { Play, Radio, ScrollText } from 'lucide-react';
import { useApp } from '../context.js';
import { EmptyState, InlineError, PageHeading, Panel, shortTime } from '../ui.jsx';
import { OfficeCard } from './office.jsx';
import { argsText } from './shared.jsx';
import { createReplayController } from '@/lib/replay.js';
import { ReplayControls, fmtClock } from './replay-controls.jsx';
import { errorText } from '@/lib/api';

export const TYPE_GROUPS = {
  all: null,
  agents: ['agent.hired', 'agent.updated', 'agent.fired', 'agent.state', 'speech'],
  tasks: ['task.created', 'task.started', 'task.done', 'task.failed'],
  llm: ['llm.call', 'llm.refused'],
  tools: ['tool.call', 'tool.result'],
  approvals: ['approval.requested', 'approval.decided'],
  meetings: ['meeting.started', 'meeting.message', 'meeting.ended'],
};

/** Filter the event log. Pure. */
export function filterEvents(events, { group = 'all', agentId = '', text = '' } = {}) {
  const types = TYPE_GROUPS[group] ?? null;
  const q = text.trim().toLowerCase();
  return events.filter((e) => (!types || types.includes(e.type)) && (!agentId || e.agent_id === agentId) && (!q || `${e.type} ${JSON.stringify(e.data ?? {})}`.toLowerCase().includes(q)));
}

export { fmtClock };

/** Fetch the whole log from core, page by page (bounded). */
export async function fetchAllEvents(api, { pageSize = 1000, maxPages = 20 } = {}) {
  const out = [];
  let since = 0;
  for (let i = 0; i < maxPages; i++) {
    const page = await api.events(since, pageSize);
    out.push(...page);
    if (page.length < pageSize) break;
    since = page[page.length - 1].id;
  }
  return out;
}

const noop = () => () => {};

export function LogsReplay() {
  const { st, agents, store, replay, setReplay, demo, notify } = useApp();
  const [group, setGroup] = useState('all');
  const [agentId, setAgentId] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const controller = demo ? store.replay : replay;
  const rs = useSyncExternalStore(controller ? controller.subscribe : noop, controller ? controller.getState : () => null, controller ? controller.getState : () => null);
  // While replaying, the log shows the replayed events up to the play head.
  const source = rs ? rs.events.slice(0, rs.index + 1) : st.recent;
  const list = useMemo(() => filterEvents(source, { group, agentId, text }).slice(-200).reverse(), [source, group, agentId, text]);
  async function startReplay() {
    setBusy(true); setError('');
    try {
      const events = await fetchAllEvents(store.api);
      if (!events.length) { notify('Nothing to replay yet', 'warn'); return; }
      const c = createReplayController(events);
      setReplay(c);
      c.play();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  function goLive() {
    replay?.dispose();
    setReplay(null);
  }
  const nameOf = (id) => agents.find((a) => a.id === id)?.name ?? st.world.agents[id]?.name ?? (id ? 'former agent' : '—');
  return (
    <>
      <PageHeading eyebrow="AGENTROOM / LOGS & REPLAY" title="Every event," accent="replayable." text="The office is a replay of this log. Play it back through the same 3D office, pause, scrub, speed up, then return to live.">
        {!demo && !replay && <button className="button primary-button" disabled={busy} onClick={startReplay}><Play size={14} /> {busy ? 'Loading log…' : 'Replay the log'}</button>}
        {!demo && replay && <button className="button quiet-button" onClick={goLive}><Radio size={14} /> Back to live</button>}
      </PageHeading>
      <InlineError text={error} />
      {controller && <ReplayControls controller={controller} onLive={goLive} demo={demo} />}
      <OfficeCard compact />
      <Panel eyebrow="EVENT STREAM" title={rs ? 'Replayed events' : `${st.recent.length} recent events`} className="spaced">
        <div className="filter-row">
          {Object.keys(TYPE_GROUPS).map((g) => <button key={g} className={`filter-chip ${group === g ? 'on' : ''}`} aria-pressed={group === g} onClick={() => setGroup(g)}>{g}</button>)}
          <select className="field small" aria-label="Filter by agent" value={agentId} onChange={(e) => setAgentId(e.target.value)}><option value="">All agents</option>{Object.values(st.world.agents).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
          <input className="field small" aria-label="Search events" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search…" />
        </div>
        {list.length === 0 ? <EmptyState icon={ScrollText} title="No events" text="Nothing matches, or nothing has happened yet." /> : (
          <table className="data-table compact events" aria-label="Events">
            <thead><tr><th>#</th><th>Time</th><th>Agent</th><th>Type</th><th>Data</th></tr></thead>
            <tbody>{list.map((e) => <tr key={e.id}><td className="mono">{e.id}</td><td className="mono">{shortTime(e.ts)}</td><td>{nameOf(e.agent_id)}</td><td><code>{e.type}</code></td><td className="muted-cell mono">{argsText(e.data).slice(0, 140)}</td></tr>)}</tbody>
          </table>
        )}
      </Panel>
    </>
  );
}
