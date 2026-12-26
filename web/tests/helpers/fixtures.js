// Shared fixtures for the v1.1 tests: contract events and a fake core API (in memory, spied).
import { vi } from 'vitest';

let nextId = 1;
export function ev(type, agent_id, data = {}, extra = {}) {
  const id = extra.id ?? nextId++;
  return { id, tenant_id: 'org_t', office_id: 'off_1', ts: extra.ts ?? new Date(Date.UTC(2026, 11, 25, 14, 0, id)).toISOString(), agent_id, type, data };
}
export function resetIds(n = 1) {
  nextId = n;
}

export function coreAgent(id, over = {}) {
  return {
    id, name: over.name ?? `Agent ${id}`, role: over.role ?? 'Coder', avatar: over.avatar ?? 'bot-1', office_id: 'off_1', floor: over.floor ?? 'Engineering', desk: over.desk ?? 1,
    llm: over.llm ?? { provider: 'mock', model: 'mock-1' }, skills: [], tools: over.tools ?? ['write_file', 'run_tests'], connectors: [],
    limits: over.limits ?? { max_cost_usd_per_day: 1, needs_approval_for: [] }, status: over.status ?? 'idle', fired_at: over.fired_at ?? null,
    current_task: over.current_task ?? null, spent_today_usd: over.spent_today_usd ?? 0, calls_today: 0, tokens_today: over.tokens_today ?? 0,
    pending_approval_id: over.pending_approval_id ?? null, tasks_done: over.tasks_done ?? 0, tasks_failed: 0,
  };
}

export const OVERVIEW = {
  agents: { total: 2, active: 1, idle: 1, away: 0, blocked: 0, in_meeting: 0 },
  tasks: { queued: 1, running: 1, done_today: 3, failed_today: 1, total: 6 },
  done_by_hour: Array.from({ length: 24 }, (_, i) => (i === 14 ? 3 : 0)),
  spend_today_usd: 0.42, daily_limit_usd: 2, tokens_today: 12345, approvals_pending: 1, plan: 'solo',
  health: { core: true, gateway: true, relay: false },
};

export function fakeApi(over = {}) {
  const state = {
    me: { user: { id: 'u1', email: 'bhubesh@example.com', role: 'owner' }, org: { id: 'org_t', name: 'Nova Labs', plan: 'solo' }, plan: 'solo', limits: { providers: ['ollama', 'mock'], connectors: false, agents: 3 }, usage_today_usd: 0 },
    overview: OVERVIEW,
    agents: [coreAgent('ag_1', { name: 'Priya Shah', desk: 1, status: 'acting' }), coreAgent('ag_2', { name: 'Ravi', desk: 2, role: 'Researcher', floor: 'AI Lab' })],
    offices: [{ id: 'off_1', name: 'HQ', floors: [{ name: 'AI Lab', desks: 6 }, { name: 'Engineering', desks: 6 }, { name: 'Business', desks: 6 }, { name: 'Command', desks: 6 }] }],
    tasks: [{ id: 't1', title: 'Write hello.py', assignees: ['ag_1'], status: 'running', created_at: '2026-12-25T14:00:00Z' }],
    approvals: [{ id: 'ap_1', agent_id: 'ag_1', tool: 'send_email', args: { to: 'team@example.com' }, status: 'pending' }],
    meetings: [],
    usage: { day: '2026-12-25', agents: [{ agent_id: 'ag_1', spent_usd: 0.4, tokens_in: 100, tokens_out: 50, calls: 3 }] },
    events: [],
    ...over,
  };
  const api = {
    state,
    me: vi.fn(async () => state.me),
    overview: vi.fn(async () => state.overview),
    agents: vi.fn(async () => state.agents),
    offices: vi.fn(async () => state.offices),
    tasks: vi.fn(async () => state.tasks),
    approvals: vi.fn(async () => state.approvals),
    meetings: vi.fn(async () => state.meetings),
    usage: vi.fn(async () => state.usage),
    events: vi.fn(async (since = 0, limit = 500, filter = {}) => state.events.filter((e) => e.id > since && (!filter.agent_id || e.agent_id === filter.agent_id)).slice(0, limit)),
    hire: vi.fn(async (b) => ({ id: 'ag_new', ...b })),
    updateAgent: vi.fn(async (id, b) => ({ id, ...b })),
    fire: vi.fn(async (id) => ({ id, status: 'fired' })),
    createTask: vi.fn(async (b) => ({ id: 't_new', ...b, status: 'queued' })),
    decide: vi.fn(async (id, decision) => ({ id, status: decision })),
    startMeeting: vi.fn(async (b) => ({ id: 'm_new', ...b })),
    setPlan: vi.fn(async () => ({})),
    invite: vi.fn(async () => ({ invite_code: 'INV-123', expires_at: '2027-01-01T00:00:00Z' })),
    members: vi.fn(async () => [{ id: 'u1', email: 'bhubesh@example.com', role: 'owner' }]),
    tools: vi.fn(async () => [{ name: 'write_file', kind: 'builtin' }, { name: 'run_tests', kind: 'builtin' }, { name: 'send_email', kind: 'builtin' }]),
    skills: vi.fn(async () => []),
    connectors: vi.fn(async () => []),
    keys: vi.fn(async () => []),
    addTool: vi.fn(async (b) => b),
    addConnector: vi.fn(async (b) => b),
    workspace: vi.fn(async () => [{ path: 'hello.py', size: 40 }]),
    workspaceFile: vi.fn(async (id, path) => ({ path, content: 'def add(a, b):\n    return a + b\n' })),
    memory: vi.fn(async () => ({ matches: [{ kind: 'task', text: 'Wrote hello.py with add()', score: 0.9 }] })),
    plans: vi.fn(async () => []),
    ...(over.methods ?? {}),
  };
  return api;
}

/** A feed stub: start() delivers `history` (catch-up), then lets the test push live events. */
export function fakeFeedFactory(history = []) {
  const feeds = [];
  const factory = (opts) => {
    const f = {
      opts,
      started: false,
      async start() { f.started = true; opts.onMode?.('connecting'); if (history.length) opts.onEvents(history); opts.onMode?.('ws'); },
      stop: vi.fn(),
      push(evs) { opts.onEvents(evs); },
    };
    feeds.push(f);
    return f;
  };
  factory.feeds = feeds;
  return factory;
}
