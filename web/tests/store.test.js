import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEventsToState, createDemoStore, createLiveStore, initialState, refreshKeysFor, selectOverview, selectUiAgents } from '../lib/store.js';
import { OVERVIEW, ev, fakeApi, fakeFeedFactory, resetIds } from './helpers/fixtures.js';
import { ApiError } from '../lib/api';

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('refreshKeysFor / applyEventsToState (pure)', () => {
  beforeEach(() => resetIds(1));
  it('maps event families to the snapshots they make stale', () => {
    expect(refreshKeysFor('agent.hired')).toEqual(['agents', 'overview', 'offices']);
    expect(refreshKeysFor('task.done')).toEqual(['tasks', 'agents', 'overview']);
    expect(refreshKeysFor('approval.requested')).toEqual(['approvals', 'agents', 'overview']);
    expect(refreshKeysFor('meeting.ended')).toContain('meetings');
    expect(refreshKeysFor('llm.call')).toContain('usage');
    expect(refreshKeysFor('speech')).toEqual([]);
  });
  it('live events produce cues, notices and refresh keys; duplicates are dropped', () => {
    const e1 = ev('agent.hired', 'a', { name: 'Priya', role: 'Coder', floor: 'Engineering', desk: 1 });
    const e2 = ev('task.failed', 'a', { task_id: 't', error: 'boom' });
    const { state, keys } = applyEventsToState(initialState(), [e1, e2, e1], { now: 123 });
    expect(state.world.lastId).toBe(e2.id);
    expect(state.cues.a).toMatchObject({ cue: 'error', seq: 2 });
    expect(state.notices).toEqual([expect.objectContaining({ kind: 'error', text: 'Priya failed a task: boom' })]);
    expect(state.recent).toHaveLength(2);
    expect(state.lastEventAt).toBe(123);
    expect(keys.sort()).toEqual(['agents', 'offices', 'overview', 'tasks']);
    const again = applyEventsToState(state, [e1, e2]);
    expect(again.state).toBe(state);
  });
  it('history (catch-up) events update the world but animate and notify nothing', () => {
    const { state, keys } = applyEventsToState(initialState(), [ev('agent.hired', 'a', { name: 'P' }), ev('task.failed', 'a', { task_id: 't' })], { history: true, now: 5 });
    expect(Object.keys(state.world.agents)).toEqual(['a']);
    expect(state.cues).toEqual({});
    expect(state.notices).toEqual([]);
    expect(state.lastEventAt).toBeNull();
    expect(keys).toEqual([]);
  });
});

describe('live store', () => {
  afterEach(() => vi.useRealTimers());
  it('loads every snapshot and becomes ready', async () => {
    const api = fakeApi();
    const s = createLiveStore({ api, createFeed: fakeFeedFactory() });
    expect(await s.load()).toBe(true);
    const st = s.getState();
    expect(st.phase).toBe('ready');
    expect(st.me.org.name).toBe('Nova Labs');
    expect(st.agents).toHaveLength(2);
    expect(st.overview).toEqual(OVERVIEW);
    for (const k of ['me', 'overview', 'agents', 'offices', 'tasks', 'approvals', 'meetings', 'usage']) expect(api[k]).toHaveBeenCalledTimes(1);
    expect(api.approvals).toHaveBeenCalledWith('pending');
  });
  it('falls back honestly when the core has no /api/overview (404)', async () => {
    const api = fakeApi({ methods: { overview: vi.fn(async () => { throw new ApiError(404, 'Not Found'); }) } });
    const s = createLiveStore({ api, createFeed: fakeFeedFactory() });
    await s.load();
    const st = s.getState();
    expect(st.overviewMissing).toBe(true);
    const o = selectOverview(st, selectUiAgents(st), Date.UTC(2026, 11, 25));
    expect(o.computed).toBe(true);
    expect(o.agents.total).toBe(2);
    expect(o.approvals_pending).toBe(1);
  });
  it('a failing /api/me puts the store in the error phase', async () => {
    const api = fakeApi({ methods: { me: vi.fn(async () => { throw new ApiError(0, 'network error'); }) } });
    const s = createLiveStore({ api, createFeed: fakeFeedFactory() });
    expect(await s.load()).toBe(false);
    expect(s.getState()).toMatchObject({ phase: 'error' });
    expect(s.getState().error).toMatch(/Could not reach/);
  });
  it('start(): catch-up is history, later events are live and refresh snapshots once (debounced)', async () => {
    resetIds(100);
    const history = [ev('agent.hired', 'ag_1', { name: 'Priya Shah', role: 'Coder', floor: 'Engineering', desk: 1 })];
    const feed = fakeFeedFactory(history);
    const api = fakeApi();
    const timers = [];
    const s = createLiveStore({ api, createFeed: feed, debounceMs: 400, setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimeout: () => {} });
    await s.start();
    expect(s.getState().historyDone).toBe(true);
    expect(s.getState().cues).toEqual({});
    expect(s.getState().liveMode).toBe('ws');
    api.agents.mockClear(); api.tasks.mockClear(); api.overview.mockClear();
    feed.feeds[0].push([ev('task.started', 'ag_1', { task_id: 't1' }), ev('task.done', 'ag_1', { task_id: 't1' })]);
    expect(s.getState().cues.ag_1).toMatchObject({ cue: 'celebrate' });
    expect(api.tasks).not.toHaveBeenCalled();
    expect(timers.at(-1).ms).toBe(400);
    timers.at(-1).f();
    await flush();
    expect(api.tasks).toHaveBeenCalledTimes(1);
    expect(api.agents).toHaveBeenCalledTimes(1);
    expect(api.overview).toHaveBeenCalledTimes(1);
  });
  it('mutations call the API then refresh what they changed', async () => {
    const api = fakeApi();
    const s = createLiveStore({ api, createFeed: fakeFeedFactory() });
    await s.load();
    api.agents.mockClear(); api.approvals.mockClear();
    await s.hire({ name: 'X' });
    expect(api.hire).toHaveBeenCalledWith({ name: 'X' });
    expect(api.agents).toHaveBeenCalledTimes(1);
    await s.decide('ap_1', 'approve');
    expect(api.decide).toHaveBeenCalledWith('ap_1', 'approve');
    expect(api.approvals).toHaveBeenCalledTimes(1);
    await s.createTask({ title: 'T', assignees: ['ag_1', 'ag_2'] });
    expect(api.createTask).toHaveBeenCalledWith({ title: 'T', assignees: ['ag_1', 'ag_2'] });
    await s.fire('ag_2', 'bye');
    expect(api.fire).toHaveBeenCalledWith('ag_2', 'bye');
  });
  it('a failed mutation rejects with the API error (for the UI toast)', async () => {
    const api = fakeApi({ methods: { hire: vi.fn(async () => { throw new ApiError(402, 'The solo plan allows 3 agents'); }) } });
    const s = createLiveStore({ api, createFeed: fakeFeedFactory() });
    await expect(s.hire({})).rejects.toMatchObject({ status: 402 });
  });
  it('selectUiAgents merges roster + events and is memoised', async () => {
    const s = createLiveStore({ api: fakeApi(), createFeed: fakeFeedFactory() });
    await s.load();
    const a1 = selectUiAgents(s.getState());
    expect(a1.map((a) => [a.name, a.floor, a.slot, a.status])).toEqual([['Priya Shah', 2, 0, 'active'], ['Ravi', 1, 1, 'idle']]);
    expect(selectUiAgents(s.getState())).toBe(a1);
    resetIds(500);
    s.applyEvents([ev('agent.state', 'ag_2', { from: 'idle', to: 'on_break' })]);
    const a2 = selectUiAgents(s.getState());
    expect(a2).not.toBe(a1);
    expect(a2[1]).toMatchObject({ status: 'away', cue: expect.objectContaining({ cue: 'to_break' }) });
  });
  it('notify / dismissNotice manage the toast queue (max 4)', () => {
    const s = createLiveStore({ api: fakeApi(), createFeed: fakeFeedFactory() });
    for (let i = 0; i < 6; i++) s.notify('warn', `n${i}`);
    expect(s.getState().notices.map((n) => n.text)).toEqual(['n2', 'n3', 'n4', 'n5']);
    s.dismissNotice(s.getState().notices[0].id);
    expect(s.getState().notices).toHaveLength(3);
  });
});

describe('demo store (offline replay, same state shape)', () => {
  it('derives agents, tasks and metrics from the replayed log and refuses writes', async () => {
    resetIds(1);
    const events = [
      ev('agent.hired', 'a1', { name: 'Priya', role: 'Coder', floor: 'Engineering', desk: 1, llm: { provider: 'mock', model: 'm' } }),
      ev('task.created', 'a1', { task_id: 't1', title: 'Hello', assignees: ['a1'] }),
      ev('llm.call', 'a1', { provider: 'mock', model: 'm', tokens_in: 10, tokens_out: 5, cost_usd: 0.01 }),
      ev('task.done', 'a1', { task_id: 't1', result: 'ok' }),
    ];
    const s = createDemoStore(events, { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} });
    expect(s.getState()).toMatchObject({ mode: 'demo', phase: 'ready', agents: [] });
    s.replay.seek(1e9);
    const st = s.getState();
    expect(st.agents.map((a) => a.name)).toEqual(['Priya']);
    expect(st.tasks[0]).toMatchObject({ id: 't1', status: 'done' });
    const o = selectOverview(st, selectUiAgents(st), 0);
    expect(o).toMatchObject({ tasks: expect.objectContaining({ done_today: 1 }), tokens_today: 15 });
    expect(o.spend_today_usd).toBeCloseTo(0.01);
    await expect(s.hire({})).rejects.toThrow(/offline demo/);
  });
});

describe('live store start/stop races (React StrictMode mounts twice)', () => {
  it('stop() during the initial load prevents a second feed', async () => {
    const feed = fakeFeedFactory();
    const s = createLiveStore({ api: fakeApi(), createFeed: feed });
    const first = s.start();
    s.stop();
    const second = s.start();
    await Promise.all([first, second]);
    expect(feed.feeds).toHaveLength(1);
    expect(s.getState().historyDone).toBe(true);
  });
});
