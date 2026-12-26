'use client';

import { useState } from 'react';
import { ArrowRight, Workflow } from 'lucide-react';
import { useApp } from '../context.js';
import { AgentAvatar, EmptyState, InlineError, PageHeading, Panel } from '../ui.jsx';
import { errorText } from '@/lib/api';

export const BUILT_IN_FLOW = [
  { step: 'Task created', note: 'You (or Claude Code via MCP) assign it' },
  { step: 'Kickoff meeting', note: 'Only with 2+ assignees: each speaks, summary + action items' },
  { step: 'Recall memory', note: 'Top 3 memories of the role go into the prompt' },
  { step: 'Think → act loop', note: 'One tool per model reply; cost cap checked before every call' },
  { step: 'Approval gate', note: 'Tools in “needs approval” pause until you decide' },
  { step: 'Done or failed', note: 'Result saved, memory written, robot celebrates or flashes red' },
];

function PolicyRow({ agent }) {
  const { store, notify, demo } = useApp();
  const [needs, setNeeds] = useState(agent.limits?.needs_approval_for ?? []);
  const [error, setError] = useState('');
  const dirty = JSON.stringify([...needs].sort()) !== JSON.stringify([...(agent.limits?.needs_approval_for ?? [])].sort());
  async function save() {
    try {
      await store.updateAgent(agent.id, { limits: { max_cost_usd_per_day: agent.limits?.max_cost_usd_per_day ?? 1, needs_approval_for: needs } });
      notify(`${agent.first}’s approval policy saved`);
    } catch (e) { setError(errorText(e)); }
  }
  return (
    <tr>
      <td><span className="person-cell static"><AgentAvatar agent={agent} size="tiny" /><span><b>{agent.name}</b><small>{agent.role}</small></span></span></td>
      <td>
        <div className="check-grid">{agent.tools.length ? agent.tools.map((t) => <label key={t} className={`check-chip ${needs.includes(t) ? 'on' : ''}`}><input type="checkbox" disabled={demo} checked={needs.includes(t)} onChange={(e) => setNeeds(e.target.checked ? [...needs, t] : needs.filter((x) => x !== t))} />{t}</label>) : <span className="muted-cell">no tools</span>}</div>
        <InlineError text={error} />
      </td>
      <td><button className="mini-button" disabled={!dirty || demo} onClick={save}>Save</button></td>
    </tr>
  );
}

export function Workflows() {
  const { agents } = useApp();
  return (
    <>
      <PageHeading eyebrow="AGENTROOM / WORKFLOWS" title="How work flows," accent="honestly." text="v1 has one built-in workflow, run by the core for every task. A visual workflow builder is planned for v2; it is not in this version." />
      <Panel eyebrow="BUILT-IN FLOW · V1" title="Every task follows these steps">
        <ol className="flow">{BUILT_IN_FLOW.map((s, i) => <li key={s.step}><span className="flow-num">{String(i + 1).padStart(2, '0')}</span><b>{s.step}</b><small>{s.note}</small>{i < BUILT_IN_FLOW.length - 1 && <ArrowRight className="flow-arrow" size={13} />}</li>)}</ol>
      </Panel>
      <Panel eyebrow="APPROVAL POLICIES" title="Which tools need your yes" className="spaced">
        {agents.length === 0 ? <EmptyState icon={Workflow} title="No agents yet" text="Hire an agent to set its approval policy." /> : (
          <table className="data-table"><thead><tr><th>Agent</th><th>Ask me before running</th><th /></tr></thead><tbody>{agents.map((a) => <PolicyRow key={a.id} agent={a} />)}</tbody></table>
        )}
      </Panel>
    </>
  );
}
