// Spec event names -> contract events -> 3D animation cues (CONTRACTS.md §7 mapping table).
// The backend event names never change; this layer only decides how the office *shows* them.
// Pure: same events in, same cues out. Timestamps come from the events themselves.

/** The product spec's event -> animation table, and which contract events feed each row. */
export const SPEC_TABLE = [
  { spec: 'agent.hired', contract: ['agent.hired'], cue: 'entering' },
  { spec: 'task.assigned', contract: ['task.created', 'task.started'], cue: 'to_desk' },
  { spec: 'llm.call', contract: ['llm.call', 'agent.state→thinking'], cue: 'thinking' },
  { spec: 'tool.call', contract: ['tool.call', 'agent.state→acting'], cue: 'at_terminal' },
  { spec: 'meeting.started', contract: ['meeting.started', 'agent.state→in_meeting'], cue: 'to_meeting' },
  { spec: 'agent.break_started', contract: ['agent.state→on_break'], cue: 'to_break' },
  { spec: 'task.completed', contract: ['task.done'], cue: 'celebrate' },
  { spec: 'task.failed', contract: ['task.failed'], cue: 'error' },
  { spec: 'approval.required', contract: ['approval.requested', 'agent.state→blocked'], cue: 'approval_alert' },
  { spec: 'agent.fired', contract: ['agent.fired', 'agent.state→fired'], cue: 'exiting' },
];

export const CUES = ['entering', 'to_desk', 'thinking', 'at_terminal', 'to_meeting', 'to_break', 'celebrate', 'error', 'approval_alert', 'exiting'];

/** Cues that are one-shot effects (the rest follow from the agent's state/spot). */
export const ONE_SHOT = new Set(['celebrate', 'error', 'approval_alert']);

function ids(v) {
  return Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean) : [];
}

/**
 * Cues for one contract event. `world` (the reducer's world *before* this event) is optional and
 * only used to find a meeting's attendees when it ends.
 * @returns {{agentId:string, cue:string, spec:string, type:string, at:number, eventId:number}[]}
 */
export function mapEvent(ev, world = null) {
  if (!ev || typeof ev !== 'object') return [];
  const d = ev.data ?? {};
  const aid = ev.agent_id ?? null;
  const at = Date.parse(ev.ts) || 0;
  const base = { type: ev.type, at, eventId: Number(ev.id) || 0 };
  const one = (agentId, cue, spec) => (agentId ? [{ ...base, agentId, cue, spec }] : []);
  switch (ev.type) {
    case 'agent.hired':
      return one(aid, 'entering', 'agent.hired');
    case 'task.created':
      return ids(d.assignees).map((a) => ({ ...base, agentId: a, cue: 'to_desk', spec: 'task.assigned' }));
    case 'task.started':
      return one(aid, 'to_desk', 'task.assigned');
    case 'llm.call':
      return one(aid, 'thinking', 'llm.call');
    case 'tool.call':
      return one(aid, 'at_terminal', 'tool.call');
    case 'meeting.started':
      return ids(d.attendees).map((a) => ({ ...base, agentId: a, cue: 'to_meeting', spec: 'meeting.started' }));
    case 'meeting.ended': {
      const m = world?.meetings?.[String(d.meeting_id ?? '')];
      return (m?.attendees ?? []).map((a) => ({ ...base, agentId: a, cue: 'to_desk', spec: 'meeting.ended' }));
    }
    case 'task.done':
      return one(aid, 'celebrate', 'task.completed');
    case 'task.failed':
      return one(aid, 'error', 'task.failed');
    case 'approval.requested':
      return one(aid, 'approval_alert', 'approval.required');
    case 'agent.fired':
      return one(aid, 'exiting', 'agent.fired');
    case 'agent.state': {
      switch (d.to) {
        case 'thinking':
          return one(aid, 'thinking', 'llm.call');
        case 'acting':
          return one(aid, 'at_terminal', 'tool.call');
        case 'on_break':
          return one(aid, 'to_break', 'agent.break_started');
        case 'in_meeting':
          return one(aid, 'to_meeting', 'meeting.started');
        case 'blocked':
          return one(aid, 'approval_alert', 'approval.required');
        case 'fired':
          return one(aid, 'exiting', 'agent.fired');
        case 'idle':
          return d.from === 'on_break' || d.from === 'in_meeting' ? one(aid, 'to_desk', 'agent.returned') : [];
        default:
          return [];
      }
    }
    default:
      return [];
  }
}

/**
 * Fold cues into the per-agent latest cue map. Each applied cue gets the next sequence number;
 * the 3D scene plays a one-shot effect whenever an agent's seq changes. Pure.
 * @returns {{cues: Record<string, {cue,spec,at,seq,eventId}>, seq: number}}
 */
export function applyCues(cues, mapped, seq) {
  if (!mapped.length) return { cues, seq };
  const next = { ...cues };
  let s = seq;
  for (const m of mapped) {
    s += 1;
    next[m.agentId] = { cue: m.cue, spec: m.spec, at: m.at, seq: s, eventId: m.eventId };
  }
  return { cues: next, seq: s };
}

/** A toast for events a person should notice. `nameOf(id)` gives display names. */
export function noticeFor(ev, nameOf = (x) => x ?? 'Someone') {
  const d = ev?.data ?? {};
  const who = nameOf(ev?.agent_id);
  switch (ev?.type) {
    case 'task.failed':
      return { kind: 'error', text: `${who} failed a task${d.error ? `: ${String(d.error).slice(0, 90)}` : ''}` };
    case 'approval.requested':
      return { kind: 'approval', text: `${who} needs approval to run ${d.tool ?? 'a tool'}`, agentId: ev.agent_id, approvalId: d.approval_id };
    case 'llm.refused':
      return d.reason === 'cost_cap' ? { kind: 'warn', text: `${who} hit the daily cost cap` } : null;
    case 'task.done':
      return { kind: 'good', text: `${who} finished a task` };
    default:
      return null;
  }
}
