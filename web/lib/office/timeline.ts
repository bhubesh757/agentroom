// Replay timeline for recorded logs: real gaps between events, but long idle gaps are
// shortened so a replay of a day-long log stays watchable, and bursts are spread out. Pure.
import type { AREvent } from '../types';

export const MAX_GAP_MS = 4000;

/** Real runtimes emit bursts of events within milliseconds. Give each event a minimum share of
 *  replay time so walks and bubbles are visible: moves get time to walk, bubbles time to read. */
export function minGapFor(type: string): number {
  if (type === 'agent.state' || type === 'agent.hired' || type === 'agent.fired' || type === 'meeting.started' || type === 'meeting.ended') return 1200;
  if (type === 'speech' || type === 'meeting.message' || type === 'approval.requested' || type === 'approval.decided') return 800;
  return 150;
}

/** Timeline ms for each event, starting at 0. */
export function buildTimeline(events: AREvent[], maxGap = MAX_GAP_MS): number[] {
  const out: number[] = [];
  let t = 0;
  let prev = NaN;
  for (const e of events) {
    const ms = Date.parse(e.ts);
    if (out.length && Number.isFinite(ms) && Number.isFinite(prev)) t += Math.min(maxGap, Math.max(minGapFor(e.type), ms - prev));
    else if (out.length) t += Math.max(500, minGapFor(e.type));
    out.push(t);
    if (Number.isFinite(ms)) prev = ms;
  }
  return out;
}

/** Sort by id and drop anything that isn't shaped like a contract event. */
export function normalizeEvents(raw: unknown): AREvent[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as { events?: unknown }).events) ? (raw as { events: unknown[] }).events : [];
  const seen = new Set<number>();
  return (list as AREvent[])
    .filter((e) => e && typeof e === 'object' && typeof e.type === 'string' && typeof e.id === 'number')
    .sort((a, b) => a.id - b.id)
    .filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)))
    .map((e) => ({ ...e, data: e.data && typeof e.data === 'object' ? e.data : {} }));
}

/** Index of the last event with timeline time <= t (or -1). */
export function indexAt(timeline: number[], t: number): number {
  let lo = 0;
  let hi = timeline.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (timeline[mid] <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}
