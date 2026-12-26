// Pure path planning between named spots on a floor: desk <-> meeting <-> break <-> door.
// Shortest path over the corridor graph (Dijkstra), with arcs around the meeting table.
import { EDGES, HUBS, floorLayout, seatOfSlot } from './layout.js';

export function dist(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/** Shortest hub-to-hub route as a list of hub names (inclusive). */
export function shortestHubs(from, to) {
  if (from === to) return [from];
  const adj = {};
  for (const [a, b] of EDGES) {
    (adj[a] ??= []).push(b);
    (adj[b] ??= []).push(a);
  }
  const best = { [from]: 0 };
  const prev = {};
  const open = new Set([from]);
  while (open.size) {
    let cur = null;
    for (const n of open) if (cur === null || best[n] < best[cur]) cur = n;
    open.delete(cur);
    if (cur === to) break;
    for (const n of adj[cur] ?? []) {
      const d = best[cur] + dist(HUBS[cur], HUBS[n]);
      if (best[n] === undefined || d < best[n]) {
        best[n] = d;
        prev[n] = cur;
        open.add(n);
      }
    }
  }
  if (best[to] === undefined) return [from, to];
  const out = [to];
  while (out[0] !== from) out.unshift(prev[out[0]]);
  return out;
}

/** Points along the ellipse around the table from angle a0 to a1, the short way round. */
export function arc(orbit, a0, a1, step = Math.PI / 6) {
  let delta = a1 - a0;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  const n = Math.max(1, Math.ceil(Math.abs(delta) / step));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (delta * i) / n;
    out.push({ x: orbit.x + Math.cos(a) * orbit.rx, z: orbit.z + Math.sin(a) * orbit.rz });
  }
  return out;
}

/** spot: {kind:'desk',slot} | {kind:'meeting',seat} | {kind:'break',seat} | {kind:'door'} */
export function spotKey(spot) {
  if (!spot) return 'none';
  if (spot.kind === 'desk') return `desk:${spot.slot}`;
  if (spot.kind === 'meeting' || spot.kind === 'break') return `${spot.kind}:${spot.seat}`;
  return spot.kind;
}

/** Where a spot is, which hub it hangs off, and the approach points from that hub to it. */
export function spotInfo(layout, spot) {
  switch (spot?.kind) {
    case 'desk': {
      const slot = Math.max(0, Math.min(5, spot.slot ?? 0));
      return { point: seatOfSlot(slot), hub: ['BL', 'BL', 'BR', 'BR', 'FCL', 'FCR'][slot], via: [] };
    }
    case 'meeting': {
      const m = layout.meeting;
      const seat = m.seats[(spot.seat ?? 0) % m.seats.length];
      const hub = HUBS[m.hub];
      const o = m.orbit;
      const entry = Math.atan2((hub.z - o.z) / o.rz, (hub.x - o.x) / o.rx);
      const target = Math.atan2((seat.z - o.z) / o.rz, (seat.x - o.x) / o.rx);
      return { point: { x: seat.x, z: seat.z }, hub: m.hub, via: arc(o, entry, target) };
    }
    case 'break': {
      const l = layout.lounge;
      const seat = l.seats[(spot.seat ?? 0) % l.seats.length];
      return { point: { x: seat.x, z: seat.z }, hub: l.hub, via: seat.via ?? [] };
    }
    default:
      return { point: { ...layout.door }, hub: 'DOOR', via: [] };
  }
}

/** Waypoints from one spot to another on a floor (first point = from, last = to). */
export function planRoute(floorId, from, to) {
  const layout = floorLayout(floorId);
  const a = spotInfo(layout, from);
  const b = spotInfo(layout, to);
  if (spotKey(from) === spotKey(to)) return [a.point];
  const hubs = shortestHubs(a.hub, b.hub).map((h) => ({ ...HUBS[h] }));
  const pts = [a.point, ...[...a.via].reverse(), ...hubs, ...b.via, b.point];
  // drop consecutive duplicates
  return pts.filter((p, i) => i === 0 || dist(p, pts[i - 1]) > 1e-6);
}

export function pathLength(path) {
  let s = 0;
  for (let i = 1; i < path.length; i++) s += dist(path[i - 1], path[i]);
  return s;
}

/** Point and heading after walking `d` units along `path`. heading = atan2(dx, dz). */
export function pointAlong(path, d) {
  if (!path.length) return { x: 0, z: 0, heading: 0, done: true };
  let left = Math.max(0, d);
  for (let i = 1; i < path.length; i++) {
    const p = path[i - 1];
    const q = path[i];
    const seg = dist(p, q);
    if (left <= seg && seg > 0) {
      const k = left / seg;
      return { x: p.x + (q.x - p.x) * k, z: p.z + (q.z - p.z) * k, heading: Math.atan2(q.x - p.x, q.z - p.z), done: false };
    }
    left -= seg;
  }
  const last = path[path.length - 1];
  const prev = path.length > 1 ? path[path.length - 2] : last;
  return { x: last.x, z: last.z, heading: Math.atan2(last.x - prev.x, last.z - prev.z), done: true };
}
