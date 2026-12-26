'use client';
import { meetingsNewestFirst, nameOf, type World } from '../lib/office/reducer';

export default function Meetings({ world }: { world: World }) {
  const list = meetingsNewestFirst(world).slice(0, 10);
  return (
    <section className="card" aria-labelledby="meetings-title">
      <div className="card-head">
        <h2 id="meetings-title">Meetings</h2>
      </div>
      {list.length === 0 ? (
        <p className="muted">No meetings yet.</p>
      ) : (
        <ul className="meeting-list">
          {list.map((m) => (
            <li key={m.id}>
              <p className="meeting-topic">
                {m.topic} <span className={`badge ${m.endedAt ? '' : 'badge-purple'}`}>{m.endedAt ? 'ended' : 'in progress'}</span>
              </p>
              <p className="muted small">With {m.attendees.map((a) => nameOf(world, a)).join(', ') || 'nobody'}</p>
              {m.summary ? <p className="summary">{m.summary}</p> : <p className="muted small">{m.messages.length} messages so far</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
