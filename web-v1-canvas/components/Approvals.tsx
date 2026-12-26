'use client';
import type { ApprovalDecision } from '../lib/types';

export interface PendingApproval {
  id: string;
  agentName: string;
  tool: string;
  argsPreview: string;
}

/** Approvals inbox: blocked agents wait here until a person decides. */
export default function Approvals({
  items,
  onDecide,
  busy,
  error,
}: {
  items: PendingApproval[];
  onDecide: (id: string, d: ApprovalDecision) => void;
  busy: Set<string>;
  error?: string | null;
}) {
  return (
    <section className="card" aria-labelledby="approvals-title">
      <div className="card-head">
        <h2 id="approvals-title">
          Approvals {items.length > 0 && <span className="badge badge-red">{items.length}</span>}
        </h2>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {items.length === 0 ? (
        <p className="muted">No agent is waiting for you.</p>
      ) : (
        <ul className="approval-list">
          {items.map((a) => (
            <li key={a.id} className="approval">
              <p>
                <strong>{a.agentName}</strong> wants to run <code>{a.tool}</code>
                {a.argsPreview && <span className="args">{a.argsPreview}</span>}
              </p>
              <div className="btn-row">
                <button type="button" className="btn btn-primary" disabled={busy.has(a.id)} onClick={() => onDecide(a.id, 'approve')}>
                  Approve
                </button>
                <button type="button" className="btn btn-danger" disabled={busy.has(a.id)} onClick={() => onDecide(a.id, 'deny')}>
                  Deny
                </button>
                <button type="button" className="btn" disabled={busy.has(a.id)} onClick={() => onDecide(a.id, 'approve_remember')}>
                  Approve and remember
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
