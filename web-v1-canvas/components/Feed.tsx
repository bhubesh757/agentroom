'use client';
import { useState } from 'react';
import type { FeedItem } from '../lib/office/reducer';

function time(ts: string): string {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** The office in plain words: newest first. The canvas is optional; this is not. */
export default function Feed({ items, max = 200 }: { items: FeedItem[]; max?: number }) {
  const [details, setDetails] = useState(false);
  const shown = items.filter((f) => details || !f.detail).slice(-max).reverse();
  return (
    <section className="card feed" aria-labelledby="feed-title">
      <div className="card-head">
        <h2 id="feed-title">Live feed</h2>
        <label className="toggle">
          <input type="checkbox" checked={details} onChange={(e) => setDetails(e.target.checked)} /> Show details
        </label>
      </div>
      {shown.length === 0 ? (
        <p className="muted">Nothing has happened yet.</p>
      ) : (
        <ol className="feed-list" role="log" aria-live="polite" aria-relevant="additions">
          {shown.map((f, i) => (
            <li key={`${f.id}-${i}`} className={`feed-item tone-${f.tone}`}>
              <time dateTime={f.ts}>{time(f.ts)}</time>
              <span>{f.text}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
