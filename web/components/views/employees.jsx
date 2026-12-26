'use client';

import { useState } from 'react';
import { ArrowUpRight, Pencil, UserMinus, UserPlus, Users } from 'lucide-react';
import { useApp } from '../context.js';
import { AgentAvatar, EmptyState, PageHeading } from '../ui.jsx';
import { FLOORS, floorById } from '@/lib/floors.js';
import { STATUS_LABEL, formatUsd } from '@/lib/adapters.js';

export function Employees() {
  const { agents, search, openModal, openWorkspace, selectAgent, go, demo, isOwner } = useApp();
  const [floorFilter, setFloorFilter] = useState(0);
  const list = agents.filter((a) => (!floorFilter || a.floor === floorFilter) && `${a.name} ${a.role}`.toLowerCase().includes(search.toLowerCase()));
  return (
    <>
      <PageHeading eyebrow="AGENTROOM / AI EMPLOYEES" title="Your team," accent="by name." text="Hire, configure and fire agents. Each one has a desk, a model, tools, a workspace and an approval policy.">
        {!demo && <button className="button primary-button" onClick={() => openModal('hire', {})}><UserPlus size={15} /> Hire an agent</button>}
      </PageHeading>
      <section className="panel">
        <div className="filter-row" role="tablist" aria-label="Floor filter">
          <button role="tab" aria-selected={floorFilter === 0} className={`filter-chip ${floorFilter === 0 ? 'on' : ''}`} onClick={() => setFloorFilter(0)}>All floors <em>{agents.length}</em></button>
          {FLOORS.map((f) => <button key={f.id} role="tab" aria-selected={floorFilter === f.id} className={`filter-chip ${floorFilter === f.id ? 'on' : ''}`} onClick={() => setFloorFilter(f.id)}>{f.code} {f.name} <em>{agents.filter((a) => a.floor === f.id).length}</em></button>)}
        </div>
        {list.length === 0 ? (
          <EmptyState icon={Users} title={agents.length ? 'Nobody here' : 'No AI employees yet'} text={agents.length ? 'Try another floor or search.' : 'Hire your first agent: pick a role, a model and the tools they may use.'}>
            {!agents.length && !demo && <button className="button primary-button" onClick={() => openModal('hire', {})}><UserPlus size={14} /> Hire an agent</button>}
          </EmptyState>
        ) : (
          <table className="data-table" aria-label="AI employees">
            <thead><tr><th>Agent</th><th>Floor · desk</th><th>Status</th><th>Model</th><th>Today</th><th>Done / failed</th><th /></tr></thead>
            <tbody>
              {list.map((a) => (
                <tr key={a.id}>
                  <td><button className="person-cell" onClick={() => { selectAgent(a); go('office'); }}><AgentAvatar agent={a} /><span><b>{a.name}</b><small>{a.role}</small></span></button></td>
                  <td>{floorById(a.floor).name} · {a.slot !== null ? `desk ${a.slot + 1}` : '—'}</td>
                  <td><span className={`profile-state ${a.status}`}><i />{STATUS_LABEL[a.status]}</span></td>
                  <td className="mono">{a.model || '—'}</td>
                  <td className="mono">{a.usage} tok · {formatUsd(a.spentToday)}</td>
                  <td className="mono">{a.tasksDone} / {a.tasksFailed}</td>
                  <td className="row-actions">
                    {!demo && <button className="mini-button" onClick={() => openWorkspace(a.id)}>Workspace <ArrowUpRight size={11} /></button>}
                    {!demo && <button className="mini-button" aria-label={`Edit ${a.name}`} onClick={() => openModal('hire', { agent: a })}><Pencil size={11} /> Edit</button>}
                    {!demo && <button className="mini-button danger" aria-label={`Fire ${a.name}`} disabled={!isOwner} title={isOwner ? '' : 'Only the workspace owner can fire agents'} onClick={() => openModal('fire', { agent: a })}><UserMinus size={11} /> Fire</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
