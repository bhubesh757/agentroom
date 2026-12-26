// @vitest-environment jsdom
// Builds the real Three.js scene graph (no WebGL renderer needed) and ticks the animations.
import { describe, expect, it } from 'vitest';
import { createOfficeWorld } from '../lib/office3d/world3d.js';
import { floorLayout, seatOfSlot } from '../lib/office3d/layout.js';

const ag = (id, over = {}) => ({ id, name: id, first: id, state: 'idle', status: 'idle', color: '#b9a4ff', floor: 2, slot: 0, cue: null, ...over });
const near = (s, p) => { expect(s.x).toBeCloseTo(p.x, 6); expect(s.z).toBeCloseTo(p.z, 6); };
const run = (w, seconds) => { for (let i = 0; i < seconds * 30; i++) w.tick(1 / 30); };

describe('3D office world', () => {
  it.each([1, 2, 3, 4])('builds floor %i with 6 desks and no errors', (f) => {
    const w = createOfficeWorld(f, { onHire: () => {} });
    expect(w.desks).toHaveLength(6);
    expect(w.scene.children.length).toBeGreaterThan(3);
    w.tick(0.016);
    w.dispose();
  });
  it('places existing agents at their desks and hides the Hire label there', () => {
    const w = createOfficeWorld(2, { onHire: () => {} });
    w.syncAgents([ag('a', { slot: 1 })], { snap: true, baselineSeq: 0 });
    const s = w.robotState('a');
    expect(s).toMatchObject({ x: seatOfSlot(1).x, z: seatOfSlot(1).z, walking: false });
    expect(w.desks[1].hire.el.style.display).toBe('none');
    expect(w.desks[0].hire.el.style.display).toBe('');
    expect(w.pickTargets).toHaveLength(1);
    w.dispose();
  });
  it('Hire label click calls onHire(floor, slot)', () => {
    const calls = [];
    const w = createOfficeWorld(3, { onHire: (f, s) => calls.push([f, s]) });
    w.desks[4].hire.el.querySelector('button').click();
    expect(calls).toEqual([[3, 4]]);
    w.dispose();
  });
  it('a hired agent walks in from the door and reaches the desk', () => {
    const w = createOfficeWorld(2, { onHire: () => {} });
    w.syncAgents([ag('a', { slot: 3, cue: { cue: 'entering', seq: 1 } })], { baselineSeq: 0 });
    const door = floorLayout(2).door;
    expect(w.robotState('a')).toMatchObject({ x: door.x, z: door.z, walking: true });
    run(w, 12);
    near(w.robotState('a'), seatOfSlot(3));
    expect(w.robotState('a').walking).toBe(false);
    w.dispose();
  });
  it('break / meeting moves the robot without rebuilding it', () => {
    const w = createOfficeWorld(1, {});
    w.syncAgents([ag('a', { floor: 1 })], { snap: true });
    const before = w.robots.get('a').group;
    w.syncAgents([ag('a', { floor: 1, state: 'on_break', status: 'away' })]);
    expect(w.robotState('a').walking).toBe(true);
    run(w, 15);
    const seat = floorLayout(1).lounge.seats[0];
    near(w.robotState('a'), seat);
    expect(w.robotState('a').spot).toBe('break:0');
    expect(w.robots.get('a').group).toBe(before);
    w.dispose();
  });
  it('states drive the look: thinking orb, blocked alert, celebrate and error effects', () => {
    const w = createOfficeWorld(2, { onApproval: () => {} });
    w.syncAgents([ag('a')], { snap: true });
    w.syncAgents([ag('a', { state: 'thinking', status: 'active', cue: { cue: 'thinking', seq: 1 } })]);
    w.tick(0.05);
    expect(w.robotState('a').orb).toBe(true);
    w.syncAgents([ag('a', { state: 'blocked', status: 'blocked', cue: { cue: 'approval_alert', seq: 2 } })]);
    w.tick(0.05);
    expect(w.robotState('a')).toMatchObject({ alert: true, effect: 'alert', orb: false });
    expect(w.robots.get('a').alertTag.el.style.display).toBe('');
    w.syncAgents([ag('a', { state: 'idle', cue: { cue: 'celebrate', seq: 3 } })]);
    w.tick(0.05);
    expect(w.robotState('a').effect).toBe('celebrate');
    run(w, 2);
    expect(w.robotState('a').effect).toBeNull();
    w.syncAgents([ag('a', { cue: { cue: 'error', seq: 4 } })]);
    w.tick(0.05);
    expect(w.robotState('a').effect).toBe('error');
    w.dispose();
  });
  it('a fired agent walks to the door, fades out and frees the desk', () => {
    const w = createOfficeWorld(2, { onHire: () => {} });
    w.syncAgents([ag('a', { slot: 5 })], { snap: true });
    w.syncAgents([]);
    expect(w.robotState('a')).toMatchObject({ removing: true, walking: true });
    expect(w.desks[5].hire.el.style.display).toBe('');
    run(w, 15);
    expect(w.robotState('a')).toBeNull();
    expect(w.pickTargets).toHaveLength(0);
    w.dispose();
  });
  it('snap (replay scrub) places robots instantly and removes without walking', () => {
    const w = createOfficeWorld(2, {});
    w.syncAgents([ag('a', { slot: 0 })], { snap: true });
    w.syncAgents([ag('a', { slot: 0, state: 'in_meeting', status: 'meeting' })], { snap: true });
    const seat = floorLayout(2).meeting.seats[0];
    near(w.robotState('a'), seat);
    expect(w.robotState('a').walking).toBe(false);
    w.syncAgents([], { snap: true });
    expect(w.robotState('a')).toBeNull();
    w.dispose();
  });
});
