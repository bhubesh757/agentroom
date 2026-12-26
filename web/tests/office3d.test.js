import { describe, expect, it } from 'vitest';
import { DESK_W, SLOTS, deskRect, floorLayout, seatOfSlot } from '../lib/office3d/layout.js';
import { arc, pathLength, planRoute, pointAlong, shortestHubs, spotKey } from '../lib/office3d/paths.js';
import { assignSpots, diffRobots, effectFor, entryRoute, versionOf } from '../lib/office3d/lifecycle.js';

const overlap = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.z0 < b.z1 && b.z0 < a.z1;
const inRect = (p, r, m = 0) => p.x > r.x0 - m && p.x < r.x1 + m && p.z > r.z0 - m && p.z < r.z1 + m;
function crosses(p, q, w) {
  const d = (a, b, c) => (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
  const a = { x: w.x1, z: w.z1 }, b = { x: w.x2, z: w.z2 };
  return d(a, b, p) * d(a, b, q) < 0 && d(p, q, a) * d(p, q, b) < 0;
}
function hitsRect(p, q, r) {
  for (let i = 0; i <= 50; i++) { const k = i / 50; if (inRect({ x: p.x + (q.x - p.x) * k, z: p.z + (q.z - p.z) * k }, r)) return true; }
  return false;
}
const ALL_SPOTS = [...[0, 1, 2, 3, 4, 5].map((slot) => ({ kind: 'desk', slot })), ...[0, 1, 2, 3, 4, 5].map((seat) => ({ kind: 'meeting', seat })), ...[0, 1, 2, 3].map((seat) => ({ kind: 'break', seat })), { kind: 'door' }];

describe('floor layout', () => {
  it('has 6 unique desk slots that do not overlap each other', () => {
    expect(SLOTS).toHaveLength(6);
    expect(new Set(SLOTS.map((s) => `${s.x},${s.z}`)).size).toBe(6);
    for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) expect(overlap(deskRect(i), deskRect(j))).toBe(false);
    expect(deskRect(0).x1 - deskRect(0).x0).toBeCloseTo(DESK_W + 0.04);
  });
  it.each([1, 2, 3, 4])('floor %i: desks clear of his meeting table, the lounge and the glass walls', (f) => {
    const L = floorLayout(f);
    const furniture = L.obstacles.filter((o) => !o.what.startsWith('desk'));
    for (let i = 0; i < 6; i++) {
      for (const o of furniture) expect(overlap(deskRect(i), o), `desk ${i + 1} vs ${o.what}`).toBe(false);
      const r = deskRect(i);
      for (const w of L.partitions) {
        const corners = [[r.x0, r.z0, r.x1, r.z0], [r.x1, r.z0, r.x1, r.z1], [r.x1, r.z1, r.x0, r.z1], [r.x0, r.z1, r.x0, r.z0]];
        for (const [x0, z0, x1, z1] of corners) expect(crosses({ x: x0, z: z0 }, { x: x1, z: z1 }, w)).toBe(false);
      }
    }
  });
  it.each([1, 2, 3, 4])('floor %i: every seat (desk, meeting, lounge) stands on free floor', (f) => {
    const L = floorLayout(f);
    const seats = [...SLOTS.map((_, i) => seatOfSlot(i)), ...L.meeting.seats, ...L.lounge.seats];
    for (const s of seats) for (const o of L.obstacles) expect(inRect(s, o), `${JSON.stringify(s)} in ${o.what}`).toBe(false);
    expect(L.meeting.seats).toHaveLength(6);
    expect(L.lounge.seats).toHaveLength(4);
  });
  it('floor 2 keeps his conference table on the left; the Command floor has the CEO corner', () => {
    expect(floorLayout(2).meeting.table.x).toBeLessThan(0);
    expect(floorLayout(1).meeting.table.x).toBeGreaterThan(0);
    expect(floorLayout(4).ceo).toBe(true);
    expect(floorLayout(2).ceo).toBe(false);
  });
});

describe('path planner', () => {
  it.each([1, 2, 3, 4])('floor %i: all 289 routes between spots avoid walls and furniture', (f) => {
    const L = floorLayout(f);
    let n = 0;
    for (const a of ALL_SPOTS) for (const b of ALL_SPOTS) {
      const r = planRoute(f, a, b);
      n++;
      for (let i = 1; i < r.length; i++) {
        for (const w of L.partitions) expect(crosses(r[i - 1], r[i], w), `${spotKey(a)}->${spotKey(b)} crosses a wall`).toBe(false);
        for (const o of L.obstacles) expect(hitsRect(r[i - 1], r[i], o), `${spotKey(a)}->${spotKey(b)} hits ${o.what}`).toBe(false);
      }
    }
    expect(n).toBe(289);
  });
  it('routes start at the origin spot and end at the target spot', () => {
    const r = planRoute(2, { kind: 'desk', slot: 0 }, { kind: 'break', seat: 0 });
    expect(r[0]).toEqual(seatOfSlot(0));
    expect(r[r.length - 1]).toEqual({ x: floorLayout(2).lounge.seats[0].x, z: floorLayout(2).lounge.seats[0].z });
    expect(planRoute(1, { kind: 'door' }, { kind: 'door' })).toHaveLength(1);
  });
  it('shortestHubs crosses the back wall gap to get from left to right', () => {
    expect(shortestHubs('BL', 'BR')).toEqual(['BL', 'XBL', 'XB', 'XBR', 'BR']);
    expect(shortestHubs('FL', 'DOOR')[0]).toBe('FL');
    expect(shortestHubs('FCR', 'FCR')).toEqual(['FCR']);
  });
  it('pointAlong walks the polyline and reports heading', () => {
    const path = [{ x: 0, z: 0 }, { x: 0, z: 2 }, { x: 3, z: 2 }];
    expect(pathLength(path)).toBe(5);
    expect(pointAlong(path, 1)).toMatchObject({ x: 0, z: 1, done: false });
    expect(pointAlong(path, 1).heading).toBeCloseTo(0);
    expect(pointAlong(path, 3.5)).toMatchObject({ x: 1.5, z: 2 });
    expect(pointAlong(path, 3.5).heading).toBeCloseTo(Math.PI / 2);
    expect(pointAlong(path, 99)).toMatchObject({ x: 3, z: 2, done: true });
  });
  it('arc goes the short way round the table', () => {
    const o = { x: 0, z: 0, rx: 1, rz: 1 };
    const pts = arc(o, 0.1, -0.1);
    expect(pts.length).toBe(2);
    expect(Math.hypot(pts[1].x - Math.cos(-0.1), pts[1].z - Math.sin(-0.1))).toBeLessThan(1e-9);
  });
});

describe('robot lifecycle', () => {
  const ag = (id, over = {}) => ({ id, state: 'idle', status: 'idle', slot: 0, name: id, color: '#fff', cue: null, ...over });
  it('assignSpots: desk by slot, shared meeting/lounge seats, fired at the door', () => {
    const s = assignSpots([ag('b', { state: 'in_meeting' }), ag('a', { state: 'in_meeting' }), ag('c', { state: 'on_break' }), ag('d', { slot: 4 }), ag('e', { state: 'fired' })]);
    expect(s).toEqual({ a: { kind: 'meeting', seat: 0 }, b: { kind: 'meeting', seat: 1 }, c: { kind: 'break', seat: 0 }, d: { kind: 'desk', slot: 4 }, e: { kind: 'door' } });
  });
  it('diffRobots: add new, update moved/changed, remove gone', () => {
    const existing = new Map([['a', { spotKey: 'desk:0', version: versionOf(ag('a')) }], ['b', { spotKey: 'desk:1', version: versionOf(ag('b', { slot: 1 })) }], ['gone', { spotKey: 'desk:2', version: 'x' }]]);
    const d = diffRobots(existing, [ag('a'), ag('b', { slot: 1, state: 'on_break' }), ag('new', { slot: 3 })]);
    expect(d.add.map((x) => x.agent.id)).toEqual(['new']);
    expect(d.update).toEqual([expect.objectContaining({ moved: true, spot: { kind: 'break', seat: 0 } })]);
    expect(d.remove).toEqual(['gone']);
  });
  it('a new cue re-versions the robot even without moving', () => {
    const v1 = versionOf(ag('a', { cue: { seq: 1 } }));
    const d = diffRobots(new Map([['a', { spotKey: 'desk:0', version: v1 }]]), [ag('a', { cue: { seq: 2, cue: 'celebrate' } })]);
    expect(d.update[0]).toMatchObject({ moved: false });
    expect(diffRobots(new Map([['a', { spotKey: 'desk:0', version: v1 }]]), [ag('a', { cue: { seq: 1 } })]).update).toEqual([]);
  });
  it('freshly hired agents walk in from the door; others are placed', () => {
    const spot = { kind: 'desk', slot: 2 };
    const hired = entryRoute(2, ag('a', { cue: { cue: 'entering', seq: 5 } }), spot, 4);
    expect(hired.entering).toBe(true);
    expect(hired.route[0]).toEqual(floorLayout(2).door);
    const old = entryRoute(2, ag('a', { cue: { cue: 'entering', seq: 5 } }), spot, 5);
    expect(old.entering).toBe(false);
    expect(old.route).toEqual([seatOfSlot(2)]);
  });
  it('effectFor plays one-shot effects only for newer cues', () => {
    expect(effectFor(1, { cue: 'celebrate', seq: 2 })).toMatchObject({ kind: 'celebrate' });
    expect(effectFor(1, { cue: 'error', seq: 2 })).toMatchObject({ kind: 'error' });
    expect(effectFor(1, { cue: 'approval_alert', seq: 2 })).toMatchObject({ kind: 'alert' });
    expect(effectFor(2, { cue: 'celebrate', seq: 2 })).toBeNull();
    expect(effectFor(0, { cue: 'thinking', seq: 2 })).toBeNull();
    expect(effectFor(0, null)).toBeNull();
  });
});
