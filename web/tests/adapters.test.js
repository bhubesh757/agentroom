import { describe, expect, it } from 'vitest';
import {
  PALETTE, assignSlots, colorsFor, computeOverview, firstNameOf, floorCounts, formatTokens, formatUsd, hash32, initialsOf,
  mergeAgents, paletteIndex, slotOfDesk, statusOf, toUiAgent, agentsFromWorld, tasksFromWorld, approvalsFromWorld,
} from '../lib/adapters.js';
import { FLOORS, floorIdOf, floorNameFor } from '../lib/floors.js';
import { emptyWorld, replay } from '../lib/office/reducer';
import { coreAgent, ev, resetIds } from './helpers/fixtures.js';

describe('status mapping (contract state -> his status)', () => {
  it.each([
    ['thinking', 'active'], ['acting', 'active'], ['idle', 'idle'], ['on_break', 'away'],
    ['blocked', 'blocked'], ['in_meeting', 'meeting'], ['fired', 'fired'], ['something_new', 'idle'], [undefined, 'idle'],
  ])('%s -> %s', (state, status) => expect(statusOf(state)).toBe(status));
});

describe('colours and avatars', () => {
  it('hash32 is stable FNV-1a', () => {
    expect(hash32('')).toBe(0x811c9dc5);
    expect(hash32('ag_1')).toBe(hash32('ag_1'));
    expect(hash32('ag_1')).not.toBe(hash32('ag_2'));
  });
  it('bot-N picks palette entry N, other avatars hash deterministically', () => {
    expect(paletteIndex('bot-3')).toBe(3);
    expect(paletteIndex('bot-15')).toBe(15 % PALETTE.length);
    expect(paletteIndex('dev-1', 'x')).toBe(paletteIndex('dev-1', 'y'));
    expect(paletteIndex('', 'ag_9')).toBe(hash32('ag_9') % PALETTE.length);
  });
  it('colorsFor returns his accent and a gradient', () => {
    const c = colorsFor('bot-0');
    expect(c.color).toBe('#b9a4ff');
    expect(c.avatar).toBe('linear-gradient(140deg,#b399fa,#654fa5)');
    expect(colorsFor('dev-2', 'a')).toEqual(colorsFor('dev-2', 'a'));
  });
});

describe('names, numbers, desks, floors', () => {
  it('initials and first names', () => {
    expect(initialsOf('Nila Kapoor')).toBe('NK');
    expect(initialsOf('Claude')).toBe('CL');
    expect(initialsOf('  ')).toBe('?');
    expect(firstNameOf('Priya Shah')).toBe('Priya');
  });
  it('formats tokens and dollars', () => {
    expect(formatTokens(950)).toBe('950');
    expect(formatTokens(42800)).toBe('42.8k');
    expect(formatTokens(2_500_000)).toBe('2.50M');
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(0.004)).toBe('$0.0040');
    expect(formatUsd(18.421)).toBe('$18.42');
  });
  it('core desk 1..6 -> slot 0..5, anything else null', () => {
    expect(slotOfDesk(1)).toBe(0);
    expect(slotOfDesk(6)).toBe(5);
    expect(slotOfDesk(0)).toBeNull();
    expect(slotOfDesk(7)).toBeNull();
    expect(slotOfDesk(null)).toBeNull();
  });
  it('floor names map to floors 1..4, with aliases and office-order fallback', () => {
    expect(FLOORS.map((f) => f.name)).toEqual(['AI Lab', 'Engineering', 'Business', 'Command']);
    expect(floorIdOf('AI Lab')).toBe(1);
    expect(floorIdOf('engineering')).toBe(2);
    expect(floorIdOf('Research')).toBe(1);
    expect(floorIdOf('Operations')).toBe(3);
    expect(floorIdOf('Command')).toBe(4);
    expect(floorIdOf('Moon base', ['Lobby', 'Moon base'])).toBe(2);
    expect(floorNameFor(3, ['AI Lab', 'Engineering', 'Business', 'Command'])).toBe('Business');
    expect(floorNameFor(3, [])).toBe('Business');
  });
});

describe('toUiAgent / mergeAgents', () => {
  it('maps a core agent into his shape', () => {
    const a = toUiAgent(coreAgent('ag_1', { name: 'Priya Shah', desk: 3, floor: 'Command', status: 'acting', tokens_today: 42800, spent_today_usd: 0.12, current_task: { id: 't1', title: 'Ship it', status: 'running' } }), null);
    expect(a).toMatchObject({ id: 'ag_1', first: 'Priya', initials: 'PS', status: 'active', floor: 4, slot: 2, model: 'mock/mock-1', usage: '42.8k', task: 'Ship it', spentToday: 0.12 });
  });
  it('event state wins over the REST snapshot', () => {
    const view = { id: 'ag_1', state: 'blocked', pendingApprovals: ['ap_9'], tokensIn: 1, tokensOut: 2 };
    const a = toUiAgent(coreAgent('ag_1', { status: 'idle' }), view);
    expect(a.status).toBe('blocked');
    expect(a.task).toBe('Waiting for your approval');
  });
  it('drops fired agents, keeps just-hired agents only the log knows', () => {
    resetIds(1);
    const world = replay([ev('agent.hired', 'ag_new', { name: 'Kavya', role: 'Lawyer', floor: 'Business', desk: 2, llm: { provider: 'mock', model: 'm' } }), ev('speech', 'ag_ghost', { text: 'hi' })]);
    const out = mergeAgents([coreAgent('ag_1'), coreAgent('ag_x', { status: 'fired', fired_at: '2026-12-25T00:00:00Z' })], world);
    expect(out.map((a) => a.id)).toEqual(['ag_1', 'ag_new']);
    expect(out[1]).toMatchObject({ floor: 3, slot: 1, role: 'Lawyer' });
  });
  it('assignSlots gives desk-less agents unique free slots on their floor', () => {
    const base = { floor: 2 };
    const out = assignSlots([{ id: 'a', slot: 0, ...base }, { id: 'b', slot: null, ...base }, { id: 'c', slot: null, ...base }, { id: 'd', slot: null, floor: 1 }]);
    expect(out.map((a) => a.slot)).toEqual([0, 1, 2, 0]);
  });
  it('floorCounts counts per floor', () => {
    expect(floorCounts([{ floor: 1 }, { floor: 2 }, { floor: 2 }])).toEqual({ 1: 1, 2: 2, 3: 0, 4: 0 });
  });
});

describe('computeOverview (offline demo + fallback when core has no /api/overview)', () => {
  it('counts agents, tasks of today by hour, spend and limit', () => {
    const now = Date.UTC(2026, 11, 25, 18);
    const agents = [{ status: 'active', limits: { max_cost_usd_per_day: 1 } }, { status: 'blocked', limits: { max_cost_usd_per_day: 0.5 } }, { status: 'away' }];
    const tasks = [
      { status: 'done', updated_at: '2026-12-25T14:10:00Z' }, { status: 'done', updated_at: '2026-12-24T14:10:00Z' },
      { status: 'failed', updated_at: '2026-12-25T15:00:00Z' }, { status: 'running' }, { status: 'queued' },
    ];
    const o = computeOverview({ agents, tasks, approvals: [{}], usage: { agents: [{ spent_usd: 0.25, tokens_in: 10, tokens_out: 5 }] }, nowMs: now });
    expect(o.agents).toEqual({ total: 3, active: 1, idle: 0, away: 1, blocked: 1, in_meeting: 0 });
    expect(o.tasks).toMatchObject({ done_today: 1, failed_today: 1, running: 1, queued: 1, total: 5 });
    expect(o.done_by_hour[14]).toBe(1);
    expect(o.spend_today_usd).toBe(0.25);
    expect(o.tokens_today).toBe(15);
    expect(o.daily_limit_usd).toBe(1.5);
    expect(o.approvals_pending).toBe(1);
  });
  it('world helpers shape demo data like the REST API', () => {
    resetIds(1);
    const w = replay([
      ev('agent.hired', 'a1', { name: 'P', role: 'Coder', floor: 'Engineering', desk: 1, llm: { provider: 'mock', model: 'm' } }),
      ev('task.created', 'a1', { task_id: 't1', title: 'T', assignees: ['a1'] }),
      ev('task.started', 'a1', { task_id: 't1' }),
      ev('approval.requested', 'a1', { approval_id: 'ap1', tool: 'send_email' }),
    ]);
    expect(agentsFromWorld(w)[0]).toMatchObject({ id: 'a1', status: 'blocked', desk: 1, pending_approval_id: 'ap1' });
    expect(tasksFromWorld(w)[0]).toMatchObject({ id: 't1', status: 'running' });
    expect(approvalsFromWorld(w)).toEqual([{ id: 'ap1', agent_id: 'a1', tool: 'send_email', args: '', status: 'pending' }]);
    expect(agentsFromWorld(emptyWorld())).toEqual([]);
  });
});
