'use client';

import { BarChart3, Plus, UserPlus } from 'lucide-react';
import { useApp } from '../context.js';
import { PageHeading } from '../ui.jsx';
import { ActivityCard, ApprovalsCard, MetricsRow, RosterCard } from './shared.jsx';
import { barHeights } from '@/lib/charts.js';

export function DoneTodayCard() {
  const { overview: o } = useApp();
  const values = o.done_by_hour ?? new Array(24).fill(0);
  const heights = barHeights(values);
  const total = values.reduce((s, v) => s + v, 0);
  const nowHour = new Date().getUTCHours();
  return (
    <section className="panel done-card" aria-label="Tasks done today by hour">
      <div className="side-card-head panel-head"><div><span className="section-eyebrow">DONE TODAY · UTC HOURS</span><h2><BarChart3 size={13} /> {total} task{total === 1 ? '' : 's'} completed</h2></div></div>
      <div className="hour-bars">
        {heights.map((h, i) => (
          <div key={i} className={`hour-bar ${i === nowHour ? 'now' : ''}`} title={`${String(i).padStart(2, '0')}:00 UTC · ${values[i]} done`}>
            <i style={{ height: `${Math.max(h, values[i] ? 6 : 2)}%` }} />
            {i % 6 === 0 && <span>{String(i).padStart(2, '0')}</span>}
          </div>
        ))}
      </div>
      {total === 0 && <p className="panel-note">Nothing finished yet today. Completed tasks show up here by the hour they finished.</p>}
    </section>
  );
}

export function CommandCenter() {
  const { openModal, demo } = useApp();
  return (
    <>
      <PageHeading eyebrow="AGENTROOM / COMMAND CENTER" title="Your company," accent="at a glance." text="Live numbers from the runtime: who is working, what finished, what it cost.">
        {!demo && <button className="button quiet-button" onClick={() => openModal('hire', {})}><UserPlus size={14} /> Hire an agent</button>}
        {!demo && <button className="button primary-button" onClick={() => openModal('task')}><Plus size={15} /> Assign a task</button>}
      </PageHeading>
      <MetricsRow extended />
      <section className="work-grid command-grid">
        <div className="command-main"><DoneTodayCard /></div>
        <aside className="side-stack"><ApprovalsCard /></aside>
      </section>
      <section className="work-grid command-grid">
        <RosterCard />
        <aside className="side-stack"><ActivityCard limit={6} /></aside>
      </section>
    </>
  );
}
