import { describe, expect, it } from 'vitest';
import { SPEEDS, advance, createReplayController, createReplayState, replayNow, seek, setPlaying, setSpeed } from '../lib/replay.js';
import { ev, resetIds } from './helpers/fixtures.js';

function log() {
  resetIds(1);
  return [
    ev('agent.hired', 'a', { name: 'Priya', role: 'Coder', floor: 'Engineering', desk: 1 }),
    ev('agent.state', 'a', { from: 'idle', to: 'thinking' }),
    ev('tool.call', 'a', { tool: 'write_file' }),
    ev('task.done', 'a', { task_id: 't' }),
  ];
}

describe('replay state', () => {
  it('builds a timeline with the min-gap rule and starts paused at 0', () => {
    const st = createReplayState(log());
    expect(st.events).toHaveLength(4);
    expect(st.timeline[0]).toBe(0);
    expect(st.timeline[1]).toBeGreaterThanOrEqual(1200);
    expect(st).toMatchObject({ index: -1, t: 0, playing: false, speed: 1 });
  });
  it('advance applies events whose time has come, with cues, at the chosen speed', () => {
    let st = setPlaying(createReplayState(log()), true);
    st = advance(st, 0);
    expect(st.index).toBe(0);
    expect(st.cues.a.cue).toBe('entering');
    st = advance(setSpeed(st, 4), 400);
    expect(st.t).toBe(1600);
    expect(st.world.agents.a.state).toBe('thinking');
    expect(advance(setPlaying(st, false), 1000)).toEqual(setPlaying(st, false));
  });
  it('reaches the end and stops; play again restarts from 0', () => {
    let st = setPlaying(createReplayState(log()), true);
    st = advance(setSpeed(st, 16), 100000);
    expect(st.index).toBe(3);
    expect(st.playing).toBe(false);
    expect(st.cues.a.cue).toBe('celebrate');
    const again = setPlaying(st, true);
    expect(again.t).toBe(0);
    expect(again.playing).toBe(true);
  });
  it('seek rebuilds the world without animations and bumps snapKey', () => {
    const st = createReplayState(log());
    const s2 = seek(st, st.timeline[2]);
    expect(s2.index).toBe(2);
    expect(s2.world.agents.a.lastTool).toBe('write_file');
    expect(s2.cues).toEqual({});
    expect(s2.snapKey).toBe(st.snapKey + 1);
    expect(seek(s2, 0).index).toBe(0);
    expect(replayNow(s2)).toBe(Date.parse(s2.events[2].ts));
  });
  it('only 1x / 4x / 16x speeds', () => {
    expect(SPEEDS).toEqual([1, 4, 16]);
    expect(setSpeed(createReplayState([]), 3).speed).toBe(1);
  });
  it('controller drives the state with requestAnimationFrame and notifies subscribers', () => {
    const frames = [];
    const c = createReplayController(log(), { requestAnimationFrame: (f) => { frames.push(f); return frames.length; }, cancelAnimationFrame: () => {} });
    let calls = 0;
    c.subscribe(() => calls++);
    c.setSpeed(16);
    c.play();
    let ts = 0;
    while (frames.length && c.getState().playing && ts < 10000) { const f = frames.shift(); ts += 100; f(ts); }
    expect(c.getState().index).toBe(3);
    expect(calls).toBeGreaterThan(2);
    c.seek(0);
    expect(c.getState().index).toBe(0);
    c.dispose();
  });
});
