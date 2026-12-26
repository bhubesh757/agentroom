// Event-log replay: drives the SAME 3D office from a recorded log (Logs & Replay view and the
// offline demo). Pure state functions + a small controller that ticks them with rAF.
import { emptyWorld, reduce } from './office/reducer';
import { buildTimeline, indexAt, normalizeEvents } from './office/timeline';
import { applyCues, mapEvent, noticeFor } from './office/spec-events.js';

export const SPEEDS = [1, 4, 16];

export function createReplayState(raw) {
  const events = normalizeEvents(raw);
  const timeline = buildTimeline(events);
  return {
    events,
    timeline,
    duration: timeline.length ? timeline[timeline.length - 1] : 0,
    index: -1, // last applied event
    t: 0,
    playing: false,
    speed: 1,
    world: emptyWorld(),
    cues: {},
    cueSeq: 0,
    snapKey: 0,
    notices: [],
    noticeSeq: 0,
  };
}

function applyUpTo(st, idx, withCues) {
  let { world, cues, cueSeq, notices, noticeSeq } = st;
  for (let i = st.index + 1; i <= idx; i++) {
    const ev = st.events[i];
    if (withCues) {
      ({ cues, seq: cueSeq } = applyCues(cues, mapEvent(ev, world), cueSeq));
    }
    world = reduce(world, ev);
    if (withCues) {
      const n = noticeFor(ev, (id) => world.agents[id]?.name ?? 'Someone');
      if (n) notices = [...notices, { ...n, id: ++noticeSeq }].slice(-4);
    }
  }
  return { ...st, world, cues, cueSeq, notices, noticeSeq, index: Math.max(st.index, idx) };
}

/** Move the replay clock forward by dtMs (wall time) at the current speed. */
export function advance(st, dtMs) {
  if (!st.playing || !st.events.length) return st;
  const t = Math.min(st.duration, st.t + Math.max(0, dtMs) * st.speed);
  const idx = indexAt(st.timeline, t);
  const next = idx > st.index ? applyUpTo(st, idx, true) : st;
  return { ...next, t, playing: t < st.duration };
}

/** Jump to time t: rebuild the world without animations; robots snap into place. */
export function seek(st, t) {
  const tt = Math.max(0, Math.min(st.duration, t));
  const idx = indexAt(st.timeline, tt);
  const fresh = { ...st, world: emptyWorld(), cues: {}, index: -1, notices: [] };
  const built = applyUpTo(fresh, idx, false);
  return { ...built, t: tt, cueSeq: st.cueSeq + 1, snapKey: st.snapKey + 1 };
}

export function setPlaying(st, playing) {
  if (playing && st.t >= st.duration) return { ...seek(st, 0), playing: true };
  return { ...st, playing };
}

export function setSpeed(st, speed) {
  return { ...st, speed: SPEEDS.includes(speed) ? speed : 1 };
}

/** The last real event timestamp applied (ms), for "today" in metrics. */
export function replayNow(st) {
  const ev = st.events[st.index];
  return ev ? Date.parse(ev.ts) || 0 : st.events[0] ? Date.parse(st.events[0].ts) || 0 : 0;
}

/** Controller: owns a replay state and a rAF loop; React reads it with useSyncExternalStore. */
export function createReplayController(raw, opts = {}) {
  const raf = opts.requestAnimationFrame ?? ((f) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(f) : setTimeout(() => f(Date.now()), 16)));
  const caf = opts.cancelAnimationFrame ?? ((h) => (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(h) : clearTimeout(h)));
  let st = createReplayState(raw);
  const listeners = new Set();
  let handle = null;
  let last = null;
  const emit = () => listeners.forEach((l) => l());
  const set = (next) => {
    if (next === st) return;
    st = next;
    emit();
  };
  const loop = (ts) => {
    handle = null;
    const now = typeof ts === 'number' ? ts : Date.now();
    const dt = last === null ? 16 : Math.min(250, now - last);
    last = now;
    set(advance(st, dt));
    if (st.playing) handle = raf(loop);
  };
  const ensureLoop = () => {
    if (st.playing && handle === null) {
      last = null;
      handle = raf(loop);
    }
  };
  return {
    getState: () => st,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    play() {
      set(setPlaying(st, true));
      ensureLoop();
    },
    pause() {
      set(setPlaying(st, false));
    },
    toggle() {
      if (st.playing) this.pause();
      else this.play();
    },
    setSpeed(s) {
      set(setSpeed(st, s));
    },
    seek(t) {
      set(seek(st, t));
    },
    load(raw2) {
      if (handle !== null) caf(handle);
      handle = null;
      st = createReplayState(raw2);
      emit();
    },
    dispose() {
      if (handle !== null) caf(handle);
      handle = null;
      listeners.clear();
    },
  };
}
