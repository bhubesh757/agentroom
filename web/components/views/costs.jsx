'use client';

import { CircleDollarSign } from 'lucide-react';
import { useApp } from '../context.js';
import { AgentAvatar, EmptyState, PageHeading, Panel } from '../ui.jsx';
import { formatTokens, formatUsd } from '@/lib/adapters.js';
import { pct } from '@/lib/charts.js';

/** Join usage rows with agents and their caps. Pure. */
export function usageRows(usage, agents) {
  const rows = (usage?.agents ?? []).map((r) => {
    const a = agents.find((x) => x.id === r.agent_id);
    const cap = Number(a?.limits?.max_cost_usd_per_day ?? 0);
    return { ...r, agent: a ?? null, name: a?.name ?? r.name ?? 'Former agent', cap, pct: pct(r.spent_usd, cap), tokens: (Number(r.tokens_in) || 0) + (Number(r.tokens_out) || 0) };
  });
  return rows.sort((x, y) => (y.spent_usd ?? 0) - (x.spent_usd ?? 0));
}

export function Costs() {
  const { st, agents, overview } = useApp();
  const rows = usageRows(st.usage, agents);
  const total = rows.reduce((s, r) => s + (Number(r.spent_usd) || 0), 0);
  return (
    <>
      <PageHeading eyebrow="AGENTROOM / COSTS & USAGE" title="Spend," accent="capped." text={`Today (UTC${st.usage?.day ? `, ${st.usage.day}` : ''}). The gateway refuses a call before it would cross an agent’s daily cap.`} />
      <section className="metrics-grid three">
        <article className="metric-card amber"><div className="metric-top"><span className="metric-label">SPENT TODAY</span></div><div className="metric-reading"><strong>{formatUsd(total)}</strong></div><div className="metric-foot single"><span>of {formatUsd(overview.daily_limit_usd)} total caps</span></div></article>
        <article className="metric-card blue"><div className="metric-top"><span className="metric-label">TOKENS TODAY</span></div><div className="metric-reading"><strong>{formatTokens(rows.reduce((s, r) => s + r.tokens, 0))}</strong></div></article>
        <article className="metric-card violet"><div className="metric-top"><span className="metric-label">MODEL CALLS</span></div><div className="metric-reading"><strong>{rows.reduce((s, r) => s + (Number(r.calls) || 0), 0)}</strong></div></article>
      </section>
      <Panel eyebrow="PER AGENT" title="Usage and caps">
        {rows.length === 0 ? <EmptyState icon={CircleDollarSign} title="No model calls today" text="Costs show up after an agent’s first call. Ollama and mock models are free." /> : (
          <table className="data-table" aria-label="Usage per agent">
            <thead><tr><th>Agent</th><th>Calls</th><th>Tokens in / out</th><th>Spent</th><th>Daily cap</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.agent_id}>
                <td>{r.agent ? <span className="person-cell static"><AgentAvatar agent={r.agent} size="tiny" /><span><b>{r.name}</b></span></span> : r.name}</td>
                <td className="mono">{r.calls}</td>
                <td className="mono">{formatTokens(r.tokens_in)} / {formatTokens(r.tokens_out)}</td>
                <td className="mono">{formatUsd(r.spent_usd)}</td>
                <td><div className="cap-bar" title={`${r.pct}% of cap`}><i className={r.pct >= 90 ? 'hot' : ''} style={{ width: `${r.pct}%` }} /></div><small className="mono">{r.cap ? `${r.pct}% of ${formatUsd(r.cap)}` : 'no cap'}</small></td>
              </tr>))}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}
