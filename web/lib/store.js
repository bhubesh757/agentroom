// The app's one store (useSyncExternalStore). Live mode: REST snapshots from core + the event
// stream (relay WS, polling fallback) reduced with the tested reducer, plus the spec cue layer.
// Demo mode: the same state shape, built from a replayed event log with no backend.
import { useSyncExternalStore } from 'react';
import { api as defaultApi, CORE_URL, errorText, getToken, goToLogin } from './api';
import { LiveFeed } from './live';
import { emptyWorld, reduce } from './office/reducer';
import { applyCues, mapEvent, noticeFor } from './office/spec-events.js';
import { agentsFromWorld, approvalsFromWorld, computeOverview, mergeAgents, meetingsFromWorld, tasksFromWorld } from './adapters.js';
import { createReplayController, replayNow } from './replay.js';

export const SNAPSHOT_KEYS = ['me', 'overview', 'agents', 'offices', 'tasks', 'approvals', 'meetings', 'usage', 'missions'];
export const RECENT_LIMIT = 1500;
export const NOTICE_LIMIT = 4;

/** Which REST snapshots go stale after an event of this type. */
export function refreshKeysFor(type) {
  const t = String(type ?? '');
  if (t.startsWith('mission.')) return ['missions'];
  if (t.startsWith('agent.')) return ['agents', 'overview', 'offices'];
  if (t.startsWith('task.')) return ['tasks', 'agents', 'overview'];
  if (t.startsWith('approval.')) return ['approvals', 'agents', 'overview'];
  if (t.startsWith('meeting.')) return ['meetings', 'tasks', 'agents'];
  if (t === 'llm.call' || t === 'llm.refused') return ['usage', 'overview', 'agents'];
  return [];
}

export function initialState(mode = 'live') {
  return {
    mode,
    phase: 'idle', // idle | loading | ready | error
    error: null,
    me: null,
    overview: null,
    overviewMissing: false,
    agents: [],
    offices: [],
    tasks: [],
    approvals: [],
    meetings: [],
    missions: [],
    usage: { agents: [] },
    world: emptyWorld(),
    cues: {},
    cueSeq: 0,
    recent: [],
    notices: [],
    noticeSeq: 0,
    liveMode: 'stopped',
    lastEventAt: null,
    historyDone: false,
    replay: null,
  };
}

/** Pure: apply a batch of events to the store state. History (catch-up) events animate nothing. */
export function applyEventsToState(st, events, { history = false, now = 0 } = {}) {
  let { world, cues, cueSeq, notices, noticeSeq } = st;
  const fresh = [];
  const keys = new Set();
  for (const ev of events) {
    if (!ev || typeof ev.id !== 'number' || ev.id <= world.lastId) continue; // dedupe
    if (!history) ({ cues, seq: cueSeq } = applyCues(cues, mapEvent(ev, world), cueSeq));
    world = reduce(world, ev);
    fresh.push(ev);
    if (!history) {
      for (const k of refreshKeysFor(ev.type)) keys.add(k);
      const n = noticeFor(ev, (id) => world.agents[id]?.name ?? 'Someone');
      if (n && n.kind !== 'good') notices = [...notices, { ...n, id: ++noticeSeq }].slice(-NOTICE_LIMIT);
    }
  }
  if (!fresh.length) return { state: st, keys: [] };
  const recent = [...st.recent, ...fresh].slice(-RECENT_LIMIT);
  return {
    state: { ...st, world, cues, cueSeq, notices, noticeSeq, recent, lastEventAt: history ? st.lastEventAt : now },
    keys: [...keys],
  };
}

function baseStore(initial) {
  let st = initial;
  const listeners = new Set();
  return {
    getState: () => st,
    setState(patch) {
      st = typeof patch === 'function' ? patch(st) : { ...st, ...patch };
      listeners.forEach((l) => l());
    },
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

/**
 * Live store. Everything external is injectable for tests:
 * api, createFeed(opts) -> {start, stop}, timers, now.
 */
export function createLiveStore(deps = {}) {
  const api = deps.api ?? defaultApi;
  const debounceMs = deps.debounceMs ?? 400;
  const setT = deps.setTimeout ?? ((f, ms) => setTimeout(f, ms));
  const clearT = deps.clearTimeout ?? ((h) => clearTimeout(h));
  const now = deps.now ?? (() => Date.now());
  const createFeed =
    deps.createFeed ??
    ((opts) => new LiveFeed({ baseUrl: CORE_URL, getToken, onUnauthorized: goToLogin, ...opts }));
  const s = baseStore(initialState('live'));
  const fetchers = {
    me: () => api.me(),
    overview: () => api.overview(),
    agents: () => api.agents(),
    offices: () => api.offices(),
    tasks: () => api.tasks(),
    approvals: () => api.approvals('pending'),
    meetings: () => api.meetings(),
    usage: () => api.usage(),
    missions: () => (api.missions ? api.missions() : Promise.resolve([])),
  };
  let pending = new Set();
  let timer = null;
  let feed = null;
  let started = false;
  let generation = 0; // bumped by stop(): a start() still awaiting its load gives up

  async function refresh(keys) {
    const list = [...new Set(keys)].filter((k) => fetchers[k]);
    const results = await Promise.allSettled(list.map((k) => fetchers[k]()));
    const patch = {};
    list.forEach((k, i) => {
      const r = results[i];
      if (r.status === 'fulfilled') {
        patch[k] = r.value;
        if (k === 'overview') patch.overviewMissing = false;
      } else if (k === 'overview') {
        patch.overview = null;
        patch.overviewMissing = true;
      }
    });
    s.setState(patch);
    return results;
  }

  function scheduleRefresh(keys) {
    if (!keys.length) return;
    keys.forEach((k) => pending.add(k));
    if (timer !== null) clearT(timer);
    timer = setT(() => {
      timer = null;
      const ks = [...pending];
      pending = new Set();
      void refresh(ks);
    }, debounceMs);
  }

  function applyEvents(events, opts = {}) {
    const { state, keys } = applyEventsToState(s.getState(), events, { history: opts.history, now: now() });
    if (state !== s.getState()) s.setState(() => state);
    if (!opts.history) scheduleRefresh(keys);
  }

  async function load() {
    s.setState({ phase: 'loading', error: null });
    const results = await refresh(SNAPSHOT_KEYS);
    const me = results[SNAPSHOT_KEYS.indexOf('me')];
    if (me.status === 'rejected') {
      s.setState({ phase: 'error', error: errorText(me.reason) });
      return false;
    }
    s.setState({ phase: 'ready' });
    return true;
  }

  async function start() {
    if (started) return;
    started = true;
    const gen = ++generation;
    const ok = await load();
    if (gen !== generation) return; // stopped (or restarted) while loading
    if (!ok) {
      started = false;
      return;
    }
    feed = createFeed({
      since: 0,
      onEvents: (evs) => applyEvents(evs, { history: !s.getState().historyDone }),
      onMode: (m) => s.setState({ liveMode: m }),
    });
    const mine = feed;
    await mine.start();
    if (gen === generation) s.setState({ historyDone: true });
  }

  function stop() {
    generation++;
    started = false;
    feed?.stop();
    feed = null;
    if (timer !== null) clearT(timer);
    timer = null;
  }

  const after = (keys) => async (p) => {
    const out = await p;
    await refresh(keys);
    return out;
  };

  return {
    ...s,
    start,
    stop,
    load,
    refresh,
    applyEvents,
    dismissNotice: (id) => s.setState((st) => ({ ...st, notices: st.notices.filter((n) => n.id !== id) })),
    notify: (kind, text) => s.setState((st) => ({ ...st, notices: [...st.notices, { kind, text, id: st.noticeSeq + 1 }].slice(-NOTICE_LIMIT), noticeSeq: st.noticeSeq + 1 })),
    hire: (body) => after(['agents', 'offices', 'overview'])(api.hire(body)),
    updateAgent: (id, body) => after(['agents'])(api.updateAgent(id, body)),
    fire: (id, reason) => after(['agents', 'offices', 'overview'])(api.fire(id, reason)),
    createTask: (body) => after(['tasks', 'agents', 'overview', 'meetings'])(api.createTask(body)),
    decide: (id, decision) => after(['approvals', 'agents', 'overview'])(api.decide(id, decision)),
    startMeeting: (body) => after(['meetings', 'agents'])(api.startMeeting(body)),
    setPlan: (plan) => after(['me', 'overview'])(api.setPlan(plan)),
    createMission: (body) => after(['missions', 'tasks'])(api.createMission(body)),
    cancelMission: (id) => after(['missions', 'tasks'])(api.cancelMission(id)),
    api,
  };
}

const DEMO_MESSAGE = 'This is the offline demo: start the AgentRoom core to hire, assign or approve.';

/** Offline demo store: same state shape, everything derived from a replayed log. */
export function createDemoStore(events, opts = {}) {
  const replay = opts.replay ?? createReplayController(events, opts);
  const s = baseStore({ ...initialState('demo'), phase: 'ready', liveMode: 'replay' });
  let seen = null;
  const derive = () => {
    const r = replay.getState();
    // The clock moves every frame; only re-derive when events were applied or the player changed.
    const key = `${r.index}|${r.snapKey}|${r.playing}|${r.speed}|${r.events.length}`;
    if (key === seen) return;
    seen = key;
    const world = r.world;
    const usageRows = world.order.map((id) => {
      const v = world.agents[id];
      return { agent_id: id, name: v.name, spent_usd: v.costUsd, tokens_in: v.tokensIn, tokens_out: v.tokensOut, calls: v.llmCalls };
    });
    s.setState((st) => ({
      ...st,
      me: { user: { id: 'demo', email: 'offline demo (no sign-in)', role: 'owner' }, org: { id: 'demo', name: 'AgentRoom demo', plan: 'solo' }, plan: 'solo', limits: {}, usage_today_usd: 0 },
      agents: agentsFromWorld(world),
      tasks: tasksFromWorld(world, () => (r.events[r.index] ? r.events[r.index].ts : null)),
      approvals: approvalsFromWorld(world),
      meetings: meetingsFromWorld(world),
      usage: { agents: usageRows },
      offices: [{ id: 'demo', name: 'HQ', floors: [] }],
      overview: null,
      world,
      cues: r.cues,
      cueSeq: r.cueSeq,
      recent: r.events.slice(0, r.index + 1).slice(-RECENT_LIMIT),
      notices: r.notices,
      replay: r,
      demoNow: replayNow(r),
      lastEventAt: r.index >= 0 ? replayNow(r) : null,
    }));
  };
  derive();
  replay.subscribe(derive);
  const refuse = () => Promise.reject(new Error(DEMO_MESSAGE));
  return {
    ...s,
    replay,
    start: () => replay.play(),
    stop: () => replay.pause(),
    load: async () => true,
    refresh: async () => [],
    applyEvents: () => {},
    dismissNotice: () => {},
    notify: () => {},
    hire: refuse,
    updateAgent: refuse,
    fire: refuse,
    createTask: refuse,
    decide: refuse,
    startMeeting: refuse,
    setPlan: refuse,
    createMission: refuse,
    cancelMission: refuse,
    api: null,
  };
}

export function useStore(store) {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}

// ---------- selectors (memoised on input identity) ----------
let agentsMemo = { a: null, w: null, t: null, o: null, out: [] };
export function selectUiAgents(st) {
  if (agentsMemo.a === st.agents && agentsMemo.w === st.world && agentsMemo.t === st.tasks && agentsMemo.o === st.offices) return agentsMemo.out;
  const floorNames = (st.offices?.[0]?.floors ?? []).map((f) => f.name);
  const taskTitles = Object.fromEntries((st.tasks ?? []).map((t) => [t.id, t.title]));
  const out = mergeAgents(st.agents, st.world, { floorNames, taskTitles }).map((a) => ({ ...a, cue: st.cues[a.id] ?? null }));
  agentsMemo = { a: st.agents, w: st.world, t: st.tasks, o: st.offices, out };
  return out;
}

/** Overview from core, or computed honestly from local data when core has no /api/overview. */
export function selectOverview(st, uiAgents, nowMs) {
  if (st.overview && st.mode === 'live') return st.overview;
  return computeOverview({
    agents: uiAgents,
    tasks: st.tasks,
    approvals: st.approvals,
    usage: st.usage,
    world: st.world,
    plan: st.me?.plan ?? '',
    nowMs: st.mode === 'demo' ? st.demoNow : nowMs,
  });
}
