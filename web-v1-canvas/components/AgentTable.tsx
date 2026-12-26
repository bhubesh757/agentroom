'use client';
import { formatUsd, type World } from '../lib/office/reducer';
import { STATE_COLORS, STATE_LABELS } from '../lib/office/painter';

/** Text view of the office: who is where, doing what, at what cost. */
export default function AgentTable({ world }: { world: World }) {
  const agents = world.order.map((id) => world.agents[id]);
  return (
    <section className="card" aria-labelledby="agents-now-title">
      <div className="card-head">
        <h2 id="agents-now-title">Agents right now</h2>
        <span className="muted small">Total today: {formatUsd(world.totalCostUsd)}</span>
      </div>
      {agents.length === 0 ? (
        <p className="muted">No agents yet. Hire one in the Console.</p>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Agent</th>
                <th scope="col">State</th>
                <th scope="col">Where</th>
                <th scope="col">LLM</th>
                <th scope="col" className="num">Cost</th>
              </tr>
            </thead>
            <tbody>
              {agents.map((a) => (
                <tr key={a.id} className={a.state === 'fired' ? 'row-fired' : ''}>
                  <td>
                    <strong>{a.name}</strong>
                    {a.role && <span className="muted small"> · {a.role}</span>}
                  </td>
                  <td>
                    <span className="dot" style={{ background: STATE_COLORS[a.state] }} aria-hidden="true" />
                    {STATE_LABELS[a.state]}
                    {a.state === 'blocked' && ' (needs approval)'}
                  </td>
                  <td>{a.spot === 'desk' ? `${a.floor} desk` : a.spot === 'break' ? 'Break room' : a.spot === 'meeting' ? 'Meeting room' : 'Leaving'}</td>
                  <td className="small">{a.llm.provider ? `${a.llm.provider}/${a.llm.model}` : '—'}</td>
                  <td className="num">{formatUsd(a.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
