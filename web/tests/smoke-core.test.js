// @vitest-environment jsdom
// Smoke test against a REAL running core (skipped unless AGENTROOM_SMOKE_URL is set):
//   AGENTROOM_SMOKE_URL=http://127.0.0.1:8400 npx vitest run tests/smoke-core.test.js
// Uses the same api.ts, adapters, store and hire-form code as the UI.
import { describe, expect, it } from 'vitest';

const URL_ = process.env.AGENTROOM_SMOKE_URL;
const d = URL_ ? describe : describe.skip;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

d('smoke against the real core', () => {
  it('signup → hire 2 → assign → overview/agents match the adapters', async () => {
    process.env.NEXT_PUBLIC_CORE_URL = URL_;
    const { api, setToken, ApiError } = await import('../lib/api');
    const { mergeAgents } = await import('../lib/adapters.js');
    const { hireBody } = await import('../components/dialogs.jsx');
    const { createLiveStore, selectUiAgents, selectOverview } = await import('../lib/store.js');
    const { LiveFeed } = await import('../lib/live');
    const email = `smoke-${Date.now()}@example.com`;
    const auth = await api.signup({ email, password: 'smoke-pass-123', org_name: 'Smoke Labs' });
    setToken(auth.token);
    const me = await api.me();
    expect(me.org.name).toBe('Smoke Labs');
    expect(me.user.role).toBe('owner');
    expect(me.limits.providers).toContain('mock');

    const offices = await api.offices();
    const floorNames = offices[0].floors.map((f) => f.name);
    expect([...floorNames].sort()).toEqual(['AI Lab', 'Business', 'Command', 'Engineering']);
    expect(offices[0].floors.every((f) => f.desks === 6)).toBe(true);

    const form = (name, role, floor) => ({ name, role, floor, color: 3, provider: 'mock', model: 'mock-1', keyId: '', skills: [], tools: ['write_file', 'read_file', 'list_files'], connectors: [], needsApproval: [], cap: '1' });
    const priya = await api.hire(hireBody(form('Priya Shah', 'Coder', 2), floorNames));
    const ravi = await api.hire(hireBody(form('Ravi Menon', 'Researcher', 1), floorNames));
    expect(priya).toMatchObject({ floor: 'Engineering', desk: 1, avatar: 'bot-3' });
    expect(ravi).toMatchObject({ floor: 'AI Lab', desk: 1 });

    const task = await api.createTask({ title: 'Write hello.py', description: 'add(a, b)', assignees: [priya.id] });
    expect(task.status).toBeTruthy();
    let events = [];
    for (let i = 0; i < 60; i++) {
      events = await api.events(0, 1000);
      if (events.some((e) => e.type === 'task.done' || e.type === 'task.failed')) break;
      await sleep(250);
    }
    expect(events.some((e) => e.type === 'task.done')).toBe(true);
    const onlyPriya = await api.events(0, 1000, { agent_id: priya.id });
    expect(onlyPriya.length).toBeGreaterThan(0);
    expect(onlyPriya.every((e) => e.agent_id === priya.id)).toBe(true);
    const onlyTools = await api.events(0, 1000, { type: 'tool.call,tool.result' });
    expect(onlyTools.every((e) => e.type.startsWith('tool.'))).toBe(true);

    const o = await api.overview();
    expect(o.agents).toMatchObject({ total: 2 });
    for (const k of ['active', 'idle', 'away', 'blocked', 'in_meeting']) expect(typeof o.agents[k]).toBe('number');
    for (const k of ['queued', 'running', 'done_today', 'failed_today', 'total']) expect(typeof o.tasks[k]).toBe('number');
    expect(o.tasks.done_today).toBe(1);
    expect(o.done_by_hour).toHaveLength(24);
    expect(o.done_by_hour.reduce((a, b) => a + b, 0)).toBe(1);
    expect(o.daily_limit_usd).toBe(2);
    expect(typeof o.spend_today_usd).toBe('number');
    expect(typeof o.tokens_today).toBe('number');
    expect(o.tokens_today).toBeGreaterThan(0);
    expect(o.health.core).toBe(true);
    expect(o.plan).toBe('solo');

    const agents = await api.agents();
    for (const a of agents) for (const k of ['current_task', 'spent_today_usd', 'calls_today', 'tokens_today', 'pending_approval_id', 'tasks_done', 'tasks_failed']) expect(a).toHaveProperty(k);
    const ui = mergeAgents(agents, null, { floorNames });
    expect(ui.map((a) => [a.name, a.floor, a.slot, a.initials])).toEqual([['Priya Shah', 2, 0, 'PS'], ['Ravi Menon', 1, 0, 'RM']]);
    expect(ui[0].tasksDone).toBe(1);
    expect(ui[0].tokensToday).toBeGreaterThan(0);

    const files = await api.workspace(priya.id);
    expect(files.map((f) => f.path)).toContain('hello.py');
    expect((await api.workspaceFile(priya.id, 'hello.py')).content).toContain('def add');
    await expect(api.workspaceFile(priya.id, '../x')).rejects.toMatchObject({ status: 404 });

    // The real store with the real LiveFeed (relay not configured here -> polling fallback)
    const store = createLiveStore({ createFeed: (opts) => new LiveFeed({ baseUrl: URL_, getToken: () => auth.token, pollMs: 300, ...opts }) });
    await store.start();
    const st = store.getState();
    expect(st.phase).toBe('ready');
    expect(Object.keys(st.world.agents).sort()).toEqual([priya.id, ravi.id].sort());
    const uiAgents = selectUiAgents(st);
    expect(uiAgents).toHaveLength(2);
    expect(selectOverview(st, uiAgents, Date.now()).computed).toBeUndefined();
    // a live event arrives through polling and becomes a cue
    await api.startMeeting({ topic: 'Plan v2', attendees: [priya.id, ravi.id], create_tasks: true });
    for (let i = 0; i < 60 && !store.getState().world.meetingOrder.length; i++) await sleep(200);
    expect(store.getState().liveMode).toBe('polling');
    expect(store.getState().world.meetingOrder.length).toBe(1);
    expect(['to_meeting', 'thinking', 'to_desk', 'at_terminal', 'celebrate']).toContain(store.getState().cues[priya.id]?.cue);
    let ended = null;
    for (let i = 0; i < 60 && !ended; i++) { ended = (await api.events(0, 1000, { type: 'meeting.ended' }))[0]; if (!ended) await sleep(250); }
    expect(ended.data.action_items).toHaveLength(2);
    expect(ended.data.transcript.length).toBeGreaterThan(0);
    store.stop();

    // invite -> member -> member cannot fire (403)
    const mateEmail = `mate-${Date.now()}@example.com`;
    const inv = await api.invite(mateEmail);
    expect(inv.invite_code).toBeTruthy();
    const mate = await api.signup({ email: mateEmail, password: 'smoke-pass-123', org_name: 'ignored', invite_code: inv.invite_code });
    setToken(mate.token);
    const me2 = await api.me();
    expect(me2.org.name).toBe('Smoke Labs');
    expect(me2.user.role).toBe('member');
    await expect(api.fire(ravi.id)).rejects.toBeInstanceOf(ApiError);
    await expect(api.fire(ravi.id)).rejects.toMatchObject({ status: 403 });
    expect((await api.members()).length).toBe(2);
    setToken(auth.token);
    // plan limit: solo allows 3 agents -> the 4th hire is a 402
    await api.hire(hireBody(form('Third', 'Writer', 3), floorNames));
    await expect(api.hire(hireBody(form('Fourth', 'Writer', 3), floorNames))).rejects.toMatchObject({ status: 402 });
    await api.fire(ravi.id, 'smoke');
    const after = mergeAgents(await api.agents(), null, { floorNames });
    expect(after.map((a) => a.name)).not.toContain('Ravi Menon');
  }, 60000);
});
