import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyWorld, reduce, replay, pendingApprovals, spotFor, type World } from '../lib/office/reducer';
import type { AREvent } from '../lib/types';

const events: AREvent[] = JSON.parse(readFileSync(join(__dirname, 'sample-events.json'), 'utf8'));
const idx = (pred: (e: AREvent) => boolean) => events.findIndex(pred);
const upTo = (pred: (e: AREvent) => boolean) => replay(events, undefined, idx(pred) + 1);

describe('reducer over the sample scenario', () => {
  it('covers every contract event type', () => {
    const types = new Set(events.map((e) => e.type));
    for (const t of [
      'agent.hired', 'agent.updated', 'agent.fired', 'agent.state', 'speech', 'task.created', 'task.started', 'task.done',
      'llm.call', 'llm.refused', 'tool.call', 'tool.result', 'approval.requested', 'approval.decided',
      'meeting.started', 'meeting.message', 'meeting.ended',
    ])
      expect(types, t).toContain(t);
  });

  it('hires three agents on two floors with desks and LLMs', () => {
    const w = upTo((e) => e.type === 'agent.hired' && e.agent_id === 'ag_meera');
    expect(w.order).toEqual(['ag_asha', 'ag_ravi', 'ag_meera']);
    expect(w.floors).toEqual(['Engineering', 'Research']);
    expect(w.agents.ag_asha).toMatchObject({ name: 'Asha', role: 'Coder', desk: 0, state: 'idle', spot: 'desk', prevSpot: 'exit' });
    expect(w.agents.ag_meera.llm).toEqual({ provider: 'openai', model: 'gpt-4o-mini' });
    expect(w.feed.at(-1)?.text).toMatch(/Meera \(Writer\) was hired on Research, desk 1/);
  });

  it('meeting: started, messages, ended with summary; attendees walk to the table and back', () => {
    let w = upTo((e) => e.type === 'meeting.started');
    expect(Object.values(w.agents).every((a) => a.state === 'in_meeting' && a.spot === 'meeting')).toBe(true);
    w = upTo((e) => e.type === 'meeting.message' && e.agent_id === 'ag_meera');
    expect(w.meetings.m_1.messages).toHaveLength(3);
    expect(w.agents.ag_meera.bubble?.kind).toBe('meeting');
    w = upTo((e) => e.type === 'meeting.ended');
    expect(w.meetings.m_1.summary).toMatch(/Asha writes add/);
    expect(w.meetings.m_1.endedAt).not.toBeNull();
    // reducer sends attendees back even before the runtime's agent.state events
    expect(Object.values(w.agents).every((a) => a.state === 'idle' && a.spot === 'desk' && a.prevSpot === 'meeting')).toBe(true);
  });

  it('states: thinking, acting, break', () => {
    let w = upTo((e) => e.type === 'agent.state' && e.agent_id === 'ag_asha' && e.data.to === 'acting');
    expect(w.agents.ag_asha.state).toBe('acting');
    expect(w.agents.ag_asha.currentTask).toBe('t_1');
    w = upTo((e) => e.type === 'agent.state' && e.data.to === 'on_break');
    expect(w.agents.ag_asha).toMatchObject({ state: 'on_break', spot: 'break', prevSpot: 'desk' });
    expect(w.feed.at(-1)?.text).toBe('Asha went on a coffee break (idle 60s).');
  });

  it('approvals: requested blocks the agent, decided approve / deny unblocks', () => {
    let w = upTo((e) => e.type === 'approval.requested' && e.data.approval_id === 'ap_1');
    expect(pendingApprovals(w).map((a) => a.id)).toEqual(['ap_2', 'ap_1']);
    expect(w.agents.ag_meera.state).toBe('blocked');
    expect(w.agents.ag_meera.pendingApprovals).toEqual(['ap_1']);
    w = upTo((e) => e.type === 'approval.decided' && e.data.approval_id === 'ap_2');
    expect(w.approvals.ap_2).toMatchObject({ status: 'deny', by: 'owner@demo.example' });
    expect(w.agents.ag_ravi.state).not.toBe('blocked');
    expect(w.feed.at(-1)?.text).toBe("Ravi's send_email was denied by owner@demo.example.");
    w = upTo((e) => e.type === 'approval.decided' && e.data.approval_id === 'ap_1');
    expect(w.approvals.ap_1.status).toBe('approve');
    expect(pendingApprovals(w)).toHaveLength(0);
    expect(w.agents.ag_meera.pendingApprovals).toEqual([]);
  });

  it('costs add up from llm.call; cost cap refusal is recorded', () => {
    const w = replay(events);
    const sum = events.filter((e) => e.type === 'llm.call' && e.agent_id === 'ag_meera').reduce((s, e) => s + e.data.cost_usd, 0);
    expect(w.agents.ag_meera.costUsd).toBeCloseTo(sum, 10);
    expect(w.agents.ag_asha.costUsd).toBe(0);
    expect(w.agents.ag_meera.refusals).toBe(1);
    expect(w.agents.ag_meera.lastRefusal).toBe('cost_cap');
    expect(w.totalCostUsd).toBeGreaterThan(0);
    expect(w.feed.some((f) => /refused: its daily cost cap is reached/.test(f.text))).toBe(true);
  });

  it('fire: agent walks to the exit, stays fired, connectors listed', () => {
    const w = replay(events);
    expect(w.agents.ag_ravi).toMatchObject({ state: 'fired', spot: 'exit' });
    expect(w.agents.ag_ravi.firedAt).not.toBeNull();
    expect(w.feed.some((f) => f.text === 'Ravi was fired (role merged into Coder). Connector access revoked: github.')).toBe(true);
    // fired is terminal
    const after = reduce(w, { id: 9999, tenant_id: 'x', office_id: 'off_1', ts: new Date().toISOString(), agent_id: 'ag_ravi', type: 'agent.state', data: { from: 'fired', to: 'thinking' } });
    expect(after.agents.ag_ravi.state).toBe('fired');
    expect(w.tasks.t_1.status).toBe('done');
  });
});

describe('reducer properties', () => {
  it('is pure: never mutates the input world', () => {
    const frozen = (o: unknown): unknown => {
      if (o && typeof o === 'object') {
        Object.freeze(o);
        Object.values(o).forEach(frozen);
      }
      return o;
    };
    let w: World = emptyWorld();
    for (const e of events) {
      frozen(w);
      w = reduce(w, e); // throws in strict mode if it mutates a frozen object
    }
    expect(w.lastId).toBe(events.at(-1)!.id);
  });

  it('is deterministic and drops duplicates (WS + polling overlap)', () => {
    const a = replay(events);
    const b = replay([...events, ...events.slice(10, 20)]);
    expect(b).toEqual(a);
  });

  it('tolerates unknown types, missing fields and a log that starts mid-way', () => {
    let w = emptyWorld();
    w = reduce(w, { id: 5, tenant_id: 't', office_id: 'o', ts: '2026-12-25T00:00:00Z', agent_id: 'ag_x', type: 'agent.state', data: { to: 'thinking' } });
    expect(w.agents.ag_x.state).toBe('thinking');
    w = reduce(w, { id: 6, tenant_id: 't', office_id: 'o', ts: '2026-12-25T00:00:01Z', agent_id: null, type: 'something.new', data: {} });
    w = reduce(w, { id: 7, tenant_id: 't', office_id: 'o', ts: 'bad', agent_id: 'ag_x', type: 'llm.call', data: {} });
    expect(w.agents.ag_x.llmCalls).toBe(1);
    expect(w.feed).toHaveLength(3);
  });

  it('maps states to spots', () => {
    expect(spotFor('on_break')).toBe('break');
    expect(spotFor('in_meeting')).toBe('meeting');
    expect(spotFor('fired')).toBe('exit');
    expect(spotFor('blocked')).toBe('desk');
  });
});
