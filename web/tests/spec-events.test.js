import { describe, expect, it } from 'vitest';
import { CUES, ONE_SHOT, SPEC_TABLE, applyCues, mapEvent, noticeFor } from '../lib/office/spec-events.js';
import { replay } from '../lib/office/reducer';
import { ev, resetIds } from './helpers/fixtures.js';

const cues = (e, w) => mapEvent(e, w).map((m) => [m.agentId, m.cue, m.spec]);

describe('spec event -> animation table (every row)', () => {
  it('the table has the 10 spec rows and uses every cue', () => {
    expect(SPEC_TABLE.map((r) => r.spec)).toEqual(['agent.hired', 'task.assigned', 'llm.call', 'tool.call', 'meeting.started', 'agent.break_started', 'task.completed', 'task.failed', 'approval.required', 'agent.fired']);
    expect(new Set(SPEC_TABLE.map((r) => r.cue))).toEqual(new Set(CUES.filter((c) => c !== 'to_desk').concat('to_desk')));
    expect([...ONE_SHOT]).toEqual(['celebrate', 'error', 'approval_alert']);
  });
  it('agent.hired -> entering', () => expect(cues(ev('agent.hired', 'a', {}))).toEqual([['a', 'entering', 'agent.hired']]));
  it('task.assigned: task.created -> to_desk for every assignee', () => expect(cues(ev('task.created', 'a', { task_id: 't', assignees: ['a', 'b'] }))).toEqual([['a', 'to_desk', 'task.assigned'], ['b', 'to_desk', 'task.assigned']]));
  it('task.assigned: task.started -> to_desk', () => expect(cues(ev('task.started', 'a', { task_id: 't' }))).toEqual([['a', 'to_desk', 'task.assigned']]));
  it('llm.call -> thinking (from llm.call and state thinking)', () => {
    expect(cues(ev('llm.call', 'a', {}))).toEqual([['a', 'thinking', 'llm.call']]);
    expect(cues(ev('agent.state', 'a', { from: 'idle', to: 'thinking' }))).toEqual([['a', 'thinking', 'llm.call']]);
  });
  it('tool.call -> at_terminal (from tool.call and state acting)', () => {
    expect(cues(ev('tool.call', 'a', { tool: 'write_file' }))).toEqual([['a', 'at_terminal', 'tool.call']]);
    expect(cues(ev('agent.state', 'a', { to: 'acting' }))).toEqual([['a', 'at_terminal', 'tool.call']]);
  });
  it('meeting.started -> to_meeting for each attendee', () => expect(cues(ev('meeting.started', null, { meeting_id: 'm', attendees: ['a', 'b'] }))).toEqual([['a', 'to_meeting', 'meeting.started'], ['b', 'to_meeting', 'meeting.started']]));
  it('agent.break_started (state on_break) -> to_break', () => expect(cues(ev('agent.state', 'a', { from: 'idle', to: 'on_break' }))).toEqual([['a', 'to_break', 'agent.break_started']]));
  it('task.completed (task.done) -> celebrate', () => expect(cues(ev('task.done', 'a', { task_id: 't' }))).toEqual([['a', 'celebrate', 'task.completed']]));
  it('task.failed -> error', () => expect(cues(ev('task.failed', 'a', { task_id: 't' }))).toEqual([['a', 'error', 'task.failed']]));
  it('approval.required (approval.requested / state blocked) -> approval_alert', () => {
    expect(cues(ev('approval.requested', 'a', { approval_id: 'p', tool: 'x' }))).toEqual([['a', 'approval_alert', 'approval.required']]);
    expect(cues(ev('agent.state', 'a', { to: 'blocked' }))).toEqual([['a', 'approval_alert', 'approval.required']]);
  });
  it('agent.fired -> exiting', () => expect(cues(ev('agent.fired', 'a', { reason: 'x' }))).toEqual([['a', 'exiting', 'agent.fired']]));
  it('back from break or meeting -> to_desk; plain idle -> nothing; unknown -> nothing', () => {
    expect(cues(ev('agent.state', 'a', { from: 'on_break', to: 'idle' }))).toEqual([['a', 'to_desk', 'agent.returned']]);
    expect(cues(ev('agent.state', 'a', { from: 'acting', to: 'idle' }))).toEqual([]);
    expect(cues(ev('speech', 'a', { text: 'hi' }))).toEqual([]);
    expect(mapEvent(null)).toEqual([]);
  });
  it('meeting.ended sends the attendees (from the world) back to their desks', () => {
    resetIds(1);
    const w = replay([ev('meeting.started', null, { meeting_id: 'm1', topic: 'Plan', attendees: ['a', 'b'] })]);
    expect(cues(ev('meeting.ended', null, { meeting_id: 'm1', summary: 's' }), w)).toEqual([['a', 'to_desk', 'meeting.ended'], ['b', 'to_desk', 'meeting.ended']]);
  });
  it('cues carry the event timestamp and id', () => {
    const e = ev('task.done', 'a', { task_id: 't' }, { id: 77, ts: '2026-12-25T10:00:00.000Z' });
    expect(mapEvent(e)[0]).toMatchObject({ at: Date.parse('2026-12-25T10:00:00.000Z'), eventId: 77, type: 'task.done' });
  });
});

describe('applyCues / noticeFor', () => {
  it('applyCues keeps the latest cue per agent with increasing seq, pure', () => {
    const start = {};
    const r1 = applyCues(start, [{ agentId: 'a', cue: 'thinking', spec: 'llm.call', at: 1, eventId: 1 }, { agentId: 'b', cue: 'to_desk', spec: 's', at: 1, eventId: 1 }], 0);
    const r2 = applyCues(r1.cues, [{ agentId: 'a', cue: 'celebrate', spec: 'task.completed', at: 2, eventId: 2 }], r1.seq);
    expect(start).toEqual({});
    expect(r2.seq).toBe(3);
    expect(r2.cues.a).toMatchObject({ cue: 'celebrate', seq: 3 });
    expect(r2.cues.b.seq).toBe(2);
    expect(applyCues(r2.cues, [], r2.seq).cues).toBe(r2.cues);
  });
  it('noticeFor raises toasts for failures, approvals and cost caps only', () => {
    const name = () => 'Priya';
    expect(noticeFor(ev('task.failed', 'a', { error: 'boom' }), name)).toMatchObject({ kind: 'error', text: 'Priya failed a task: boom' });
    expect(noticeFor(ev('approval.requested', 'a', { approval_id: 'p', tool: 'send_email' }), name)).toMatchObject({ kind: 'approval', approvalId: 'p' });
    expect(noticeFor(ev('llm.refused', 'a', { reason: 'cost_cap' }), name)).toMatchObject({ kind: 'warn' });
    expect(noticeFor(ev('llm.refused', 'a', { reason: 'upstream' }), name)).toBeNull();
    expect(noticeFor(ev('speech', 'a', {}), name)).toBeNull();
  });
});
