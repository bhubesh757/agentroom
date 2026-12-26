// Pure reducer: world = events.reduce(reduce, emptyWorld()).
// The office view is a replay of the event log (CONTRACTS.md §1). No model calls, no I/O,
// no Date.now(): `at` (milliseconds on the viewer's timeline) is passed in by the caller,
// so the same events always produce the same world, live or in the offline demo.

import type { AgentState, AREvent } from '../types';

/** Where an agent stands. Derived from its state; the painter walks sprites between spots. */
export type Spot = 'desk' | 'break' | 'meeting' | 'exit';

export interface Bubble {
  text: string;
  at: number; // timeline ms when it was said
  kind: 'speech' | 'meeting';
}

export interface AgentView {
  id: string;
  name: string;
  role: string;
  avatar: string;
  floor: string;
  desk: number | null;
  llm: { provider: string; model: string };
  state: AgentState;
  reason: string;
  spot: Spot;
  prevSpot: Spot;
  spotAt: number; // when it started walking to `spot`
  stateAt: number;
  hiredAt: number;
  firedAt: number | null;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  llmCalls: number;
  refusals: number;
  lastRefusal: string | null;
  currentTask: string | null;
  lastTool: string | null;
  bubble: Bubble | null;
  meetingId: string | null;
  pendingApprovals: string[];
}

export interface TaskView {
  id: string;
  title: string;
  assignees: string[];
  status: 'created' | 'started' | 'done' | 'failed';
  result: string | null;
  error: string | null;
  createdAt: number;
}

export interface ApprovalView {
  id: string;
  agentId: string | null;
  tool: string;
  argsPreview: string;
  status: 'pending' | 'approve' | 'deny' | 'approve_remember';
  by: string | null;
  requestedAt: number;
  decidedAt: number | null;
  eventId: number;
}

export interface MeetingView {
  id: string;
  topic: string;
  attendees: string[];
  messages: { agentId: string | null; text: string; at: number }[];
  summary: string | null;
  startedAt: number;
  endedAt: number | null;
}

export type FeedKind =
  | 'hire'
  | 'fire'
  | 'update'
  | 'state'
  | 'speech'
  | 'task'
  | 'llm'
  | 'refusal'
  | 'tool'
  | 'approval'
  | 'meeting'
  | 'other';

export type FeedTone = 'info' | 'good' | 'warn' | 'bad' | 'muted';

export interface FeedItem {
  id: number;
  ts: string; // original event timestamp
  at: number;
  agentId: string | null;
  kind: FeedKind;
  tone: FeedTone;
  /** true for noisy lines (model calls, tool results) the UI may hide */
  detail: boolean;
  text: string;
}

export interface World {
  agents: Record<string, AgentView>;
  order: string[]; // agent ids in hire order
  floors: string[]; // floor names in order of first appearance
  tasks: Record<string, TaskView>;
  approvals: Record<string, ApprovalView>;
  meetings: Record<string, MeetingView>;
  meetingOrder: string[];
  feed: FeedItem[];
  lastId: number;
  clock: number; // `at` of the newest applied event
  totalCostUsd: number;
  eventCount: number;
}

export const FEED_LIMIT = 500;

export function emptyWorld(): World {
  return {
    agents: {},
    order: [],
    floors: [],
    tasks: {},
    approvals: {},
    meetings: {},
    meetingOrder: [],
    feed: [],
    lastId: 0,
    clock: 0,
    totalCostUsd: 0,
    eventCount: 0,
  };
}

export function spotFor(state: AgentState): Spot {
  switch (state) {
    case 'on_break':
      return 'break';
    case 'in_meeting':
      return 'meeting';
    case 'fired':
      return 'exit';
    default:
      return 'desk';
  }
}

const KNOWN_STATES: AgentState[] = ['idle', 'thinking', 'acting', 'blocked', 'on_break', 'in_meeting', 'fired'];

function asState(v: unknown): AgentState | null {
  return typeof v === 'string' && (KNOWN_STATES as string[]).includes(v) ? (v as AgentState) : null;
}

function str(v: unknown, fallback = ''): string {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return fallback;
  }
}

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
}

function deskIndex(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.max(0, Math.floor(v));
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Math.max(0, Math.floor(Number(v)));
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return deskIndex(o.slot ?? o.index ?? o.desk);
  }
  return null;
}

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

function money(v: number): string {
  if (v === 0) return '$0';
  if (v < 0.01) return '$' + v.toFixed(4);
  return '$' + v.toFixed(2);
}

const STATE_WORDS: Record<AgentState, string> = {
  idle: 'is idle at the desk',
  thinking: 'is thinking',
  acting: 'is working',
  blocked: 'is blocked, waiting for your approval',
  on_break: 'went on a coffee break',
  in_meeting: 'joined the meeting room',
  fired: 'is leaving the office',
};

const STATE_TONE: Record<AgentState, FeedTone> = {
  idle: 'muted',
  thinking: 'info',
  acting: 'good',
  blocked: 'bad',
  on_break: 'muted',
  in_meeting: 'info',
  fired: 'warn',
};

function newAgent(id: string, at: number): AgentView {
  return {
    id,
    name: id,
    role: '',
    avatar: '',
    floor: 'Main',
    desk: null,
    llm: { provider: '', model: '' },
    state: 'idle',
    reason: '',
    spot: 'desk',
    prevSpot: 'desk',
    spotAt: at,
    stateAt: at,
    hiredAt: at,
    firedAt: null,
    costUsd: 0,
    tokensIn: 0,
    tokensOut: 0,
    llmCalls: 0,
    refusals: 0,
    lastRefusal: null,
    currentTask: null,
    lastTool: null,
    bubble: null,
    meetingId: null,
    pendingApprovals: [],
  };
}

/** Change an agent's state and, if the spot changes, start a walk. Pure. */
function withState(a: AgentView, to: AgentState, reason: string, at: number): AgentView {
  if (a.state === 'fired' && to !== 'fired') return a; // fired is terminal
  const spot = spotFor(to);
  const moved = spot !== a.spot;
  return {
    ...a,
    state: to,
    reason,
    stateAt: at,
    prevSpot: moved ? a.spot : a.prevSpot,
    spot,
    spotAt: moved ? at : a.spotAt,
    firedAt: to === 'fired' ? (a.firedAt ?? at) : a.firedAt,
  };
}

/** Display name of an agent id, for feed text. */
export function nameOf(w: World, id: string | null | undefined): string {
  if (!id) return 'Someone';
  return w.agents[id]?.name ?? id;
}

function namesOf(w: World, ids: string[]): string {
  if (ids.length === 0) return 'nobody';
  return ids.map((i) => nameOf(w, i)).join(', ');
}

function argsText(v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  return clip(str(v), 90);
}

/**
 * Apply one event. Pure: returns a new world (structurally shared), never mutates `world`.
 * @param at timeline time of this event in ms; defaults to Date.parse(event.ts).
 * Unknown event types are kept in the feed and otherwise ignored. Events with id <= lastId
 * (duplicates from a WS + polling overlap) are ignored.
 */
export function reduce(world: World, event: AREvent, at?: number): World {
  if (!event || typeof event !== 'object') return world;
  const id = num(event.id);
  if (id > 0 && id <= world.lastId) return world;
  const t = at ?? (Date.parse(event.ts) || world.clock);
  const d = (event.data ?? {}) as Record<string, unknown>;
  const aid = event.agent_id ?? null;

  let w: World = { ...world, lastId: Math.max(world.lastId, id), clock: Math.max(world.clock, t), eventCount: world.eventCount + 1 };
  const feed: Omit<FeedItem, 'id' | 'ts' | 'at' | 'agentId'>[] = [];
  const say = (kind: FeedKind, tone: FeedTone, text: string, detail = false) => feed.push({ kind, tone, text, detail });

  const getAgent = (agentId: string | null): AgentView | null => {
    if (!agentId) return null;
    return w.agents[agentId] ?? null;
  };
  const putAgent = (a: AgentView) => {
    w = { ...w, agents: { ...w.agents, [a.id]: a } };
    if (!w.order.includes(a.id)) w = { ...w, order: [...w.order, a.id] };
    if (!w.floors.includes(a.floor)) w = { ...w, floors: [...w.floors, a.floor] };
  };
  /** Agent for this event; creates a placeholder if the log starts mid-way (relay buffer). */
  const ensureAgent = (agentId: string | null): AgentView | null => {
    if (!agentId) return null;
    const existing = getAgent(agentId);
    if (existing) return existing;
    const a = newAgent(agentId, t);
    putAgent(a);
    return a;
  };
  const who = (agentId: string | null = aid) => nameOf(w, agentId);

  switch (event.type) {
    case 'agent.hired': {
      if (!aid) break;
      const llm = (d.llm ?? {}) as Record<string, unknown>;
      const base = getAgent(aid) ?? newAgent(aid, t);
      const a: AgentView = {
        ...base,
        name: str(d.name, aid) || aid,
        role: str(d.role),
        avatar: str(d.avatar),
        floor: str(d.floor, 'Main') || 'Main',
        desk: deskIndex(d.desk),
        llm: { provider: str(llm.provider), model: str(llm.model) },
        hiredAt: t,
        spot: 'desk',
        prevSpot: 'exit', // walks in from the door
        spotAt: t,
      };
      putAgent(a);
      const where = `${a.floor}${a.desk !== null ? `, desk ${a.desk + 1}` : ''}`;
      const brain = a.llm.provider ? ` Thinks with ${a.llm.provider}${a.llm.model ? '/' + a.llm.model : ''}.` : '';
      say('hire', 'good', `${a.name}${a.role ? ` (${a.role})` : ''} was hired on ${where}.${brain}`);
      break;
    }
    case 'agent.updated': {
      const a = ensureAgent(aid);
      if (!a) break;
      const fields = Array.isArray(d.fields) ? d.fields.map((f) => str(f)) : [];
      // The contract only names changed fields; apply values when the runtime includes them.
      const next: AgentView = { ...a };
      if (typeof d.name === 'string') next.name = d.name;
      if (typeof d.role === 'string') next.role = d.role;
      if (typeof d.avatar === 'string') next.avatar = d.avatar;
      if (typeof d.floor === 'string') next.floor = d.floor;
      if (d.desk !== undefined) next.desk = deskIndex(d.desk);
      if (d.llm && typeof d.llm === 'object') {
        const l = d.llm as Record<string, unknown>;
        next.llm = { provider: str(l.provider, a.llm.provider), model: str(l.model, a.llm.model) };
      }
      putAgent(next);
      say('update', 'info', `${who()}'s settings were updated${fields.length ? ` (${fields.join(', ')})` : ''}.`);
      break;
    }
    case 'agent.state': {
      const a = ensureAgent(aid);
      if (!a) break;
      const to = asState(d.to);
      if (!to) {
        say('state', 'muted', `${who()} changed state to "${str(d.to)}".`, true);
        break;
      }
      if (a.state === 'fired') break; // fired is terminal
      const reason = str(d.reason);
      const next = withState(a, to, reason, t);
      putAgent(next); // meetingId is kept so the painter knows which seat it walks away from
      if (a.state !== to) say('state', STATE_TONE[to], `${who()} ${STATE_WORDS[to]}${reason ? ` (${clip(reason, 80)})` : ''}.`, to === 'idle');
      break;
    }
    case 'agent.fired': {
      const a = ensureAgent(aid);
      if (!a) break;
      putAgent({ ...withState(a, 'fired', str(d.reason), t), pendingApprovals: [], bubble: null });
      const revoked = Array.isArray(d.revoked_connectors) ? d.revoked_connectors.map((c) => str(c)).filter(Boolean) : [];
      say(
        'fire',
        'warn',
        `${who()} was fired${d.reason ? ` (${clip(str(d.reason), 80)})` : ''}.${revoked.length ? ` Connector access revoked: ${revoked.join(', ')}.` : ''}`,
      );
      break;
    }
    case 'speech': {
      const a = ensureAgent(aid);
      const text = clip(str(d.text), 120);
      if (a && text) putAgent({ ...a, bubble: { text, at: t, kind: 'speech' } });
      if (text) say('speech', 'info', `${who()}: “${text}”`);
      break;
    }
    case 'task.created': {
      const taskId = str(d.task_id, `task_${id}`);
      const assignees = Array.isArray(d.assignees) ? d.assignees.map((x) => str(x)) : [];
      const task: TaskView = {
        id: taskId,
        title: str(d.title, taskId),
        assignees,
        status: 'created',
        result: null,
        error: null,
        createdAt: t,
      };
      w = { ...w, tasks: { ...w.tasks, [taskId]: task } };
      say('task', 'info', `New task “${clip(task.title, 80)}” for ${namesOf(w, assignees)}.`);
      break;
    }
    case 'task.started':
    case 'task.done':
    case 'task.failed': {
      const taskId = str(d.task_id);
      const prev = w.tasks[taskId];
      const title = prev ? `“${clip(prev.title, 60)}”` : taskId || 'a task';
      const status = event.type === 'task.started' ? 'started' : event.type === 'task.done' ? 'done' : 'failed';
      if (taskId) {
        const task: TaskView = prev ?? {
          id: taskId,
          title: taskId,
          assignees: aid ? [aid] : [],
          status: 'created',
          result: null,
          error: null,
          createdAt: t,
        };
        w = {
          ...w,
          tasks: {
            ...w.tasks,
            [taskId]: {
              ...task,
              status,
              result: d.result !== undefined ? str(d.result) : task.result,
              error: d.error !== undefined ? str(d.error) : task.error,
            },
          },
        };
      }
      const a = ensureAgent(aid);
      if (a) putAgent({ ...a, currentTask: status === 'started' ? taskId : a.currentTask === taskId ? null : a.currentTask });
      const actor = aid ? who() : 'The team';
      if (status === 'started') say('task', 'info', `${actor} started ${title}.`);
      else if (status === 'done')
        say('task', 'good', `${actor} finished ${title}${d.result ? `: ${clip(str(d.result), 100)}` : '.'}`);
      else say('task', 'bad', `${actor} failed ${title}${d.error ? `: ${clip(str(d.error), 100)}` : '.'}`);
      break;
    }
    case 'llm.call': {
      const a = ensureAgent(aid);
      const cost = num(d.cost_usd);
      const tin = num(d.tokens_in);
      const tout = num(d.tokens_out);
      if (a)
        putAgent({
          ...a,
          costUsd: a.costUsd + cost,
          tokensIn: a.tokensIn + tin,
          tokensOut: a.tokensOut + tout,
          llmCalls: a.llmCalls + 1,
        });
      w = { ...w, totalCostUsd: w.totalCostUsd + cost };
      const model = `${str(d.provider)}${d.model ? '/' + str(d.model) : ''}`;
      say(
        'llm',
        'muted',
        `${who()} asked ${model || 'the model'}: ${tin} tokens in, ${tout} out, ${money(cost)}, ${Math.round(num(d.latency_ms))} ms.`,
        true,
      );
      break;
    }
    case 'llm.refused': {
      const a = ensureAgent(aid);
      const reason = str(d.reason, 'upstream');
      const why =
        reason === 'cost_cap'
          ? 'its daily cost cap is reached'
          : reason === 'plan'
            ? 'the plan does not allow this model'
            : 'the model provider failed';
      if (a) putAgent({ ...a, refusals: a.refusals + 1, lastRefusal: reason });
      say('refusal', 'bad', `${who()}'s model call was refused: ${why}${d.detail ? ` (${clip(str(d.detail), 90)})` : ''}.`);
      break;
    }
    case 'tool.call': {
      const a = ensureAgent(aid);
      const tool = str(d.tool, 'a tool');
      if (a) putAgent({ ...a, lastTool: tool });
      const args = argsText(d.args_preview);
      say('tool', 'info', `${who()} is using ${tool}${args ? ` (${args})` : ''}.`);
      break;
    }
    case 'tool.result': {
      const tool = str(d.tool, 'tool');
      const ok = d.ok !== false;
      const prev = argsText(d.preview);
      say('tool', ok ? 'muted' : 'bad', `${tool} ${ok ? 'finished' : 'failed'} for ${who()}${prev ? `: ${prev}` : '.'}`, ok);
      break;
    }
    case 'approval.requested': {
      const apId = str(d.approval_id, `ap_${id}`);
      const ap: ApprovalView = {
        id: apId,
        agentId: aid,
        tool: str(d.tool, 'a tool'),
        argsPreview: argsText(d.args_preview),
        status: 'pending',
        by: null,
        requestedAt: t,
        decidedAt: null,
        eventId: id,
      };
      w = { ...w, approvals: { ...w.approvals, [apId]: ap } };
      const a = ensureAgent(aid);
      if (a) {
        const blocked = a.state === 'blocked' ? a : withState(a, 'blocked', `approval for ${ap.tool}`, t);
        putAgent({ ...blocked, pendingApprovals: [...a.pendingApprovals.filter((x) => x !== apId), apId] });
      }
      say('approval', 'bad', `${who()} needs your approval to run ${ap.tool}${ap.argsPreview ? ` (${ap.argsPreview})` : ''}.`);
      break;
    }
    case 'approval.decided': {
      const apId = str(d.approval_id);
      const decision = str(d.decision);
      const prev = w.approvals[apId];
      const agentId = prev?.agentId ?? aid;
      const by = d.by ? str(d.by) : null;
      if (apId) {
        const base: ApprovalView = prev ?? {
          id: apId,
          agentId,
          tool: 'a tool',
          argsPreview: '',
          status: 'pending',
          by: null,
          requestedAt: t,
          decidedAt: null,
          eventId: id,
        };
        const status: ApprovalView['status'] =
          decision === 'deny' ? 'deny' : decision === 'approve_remember' ? 'approve_remember' : 'approve';
        w = { ...w, approvals: { ...w.approvals, [apId]: { ...base, status, by, decidedAt: t } } };
      }
      const a = getAgent(agentId);
      if (a) {
        const pending = a.pendingApprovals.filter((x) => x !== apId);
        // The runtime normally follows with agent.state; this keeps the view sane if it doesn't.
        const next =
          a.state === 'blocked' && pending.length === 0
            ? withState(a, decision === 'deny' ? 'thinking' : 'acting', `approval ${decision}`, t)
            : a;
        putAgent({ ...next, pendingApprovals: pending });
      }
      const tool = prev?.tool ?? 'the tool';
      const byText = by ? ` by ${by}` : '';
      if (decision === 'deny') say('approval', 'warn', `${nameOf(w, agentId)}'s ${tool} was denied${byText}.`);
      else if (decision === 'approve_remember')
        say('approval', 'good', `${nameOf(w, agentId)}'s ${tool} was approved and remembered${byText}.`);
      else say('approval', 'good', `${nameOf(w, agentId)}'s ${tool} was approved${byText}.`);
      break;
    }
    case 'meeting.started': {
      const mId = str(d.meeting_id, `m_${id}`);
      const attendees = Array.isArray(d.attendees) ? d.attendees.map((x) => str(x)) : [];
      const m: MeetingView = {
        id: mId,
        topic: str(d.topic, 'Meeting'),
        attendees,
        messages: [],
        summary: null,
        startedAt: t,
        endedAt: null,
      };
      w = {
        ...w,
        meetings: { ...w.meetings, [mId]: m },
        meetingOrder: w.meetingOrder.includes(mId) ? w.meetingOrder : [...w.meetingOrder, mId],
      };
      for (const att of attendees) {
        const a = ensureAgent(att);
        if (!a || a.state === 'fired') continue;
        const moved = a.state === 'in_meeting' ? a : withState(a, 'in_meeting', `meeting ${mId}`, t);
        putAgent({ ...moved, meetingId: mId });
      }
      say('meeting', 'info', `Meeting “${clip(m.topic, 80)}” started with ${namesOf(w, attendees)}.`);
      break;
    }
    case 'meeting.message': {
      const mId = str(d.meeting_id);
      const text = clip(str(d.text), 120);
      const m = w.meetings[mId];
      if (m) w = { ...w, meetings: { ...w.meetings, [mId]: { ...m, messages: [...m.messages, { agentId: aid, text, at: t }] } } };
      const a = ensureAgent(aid);
      if (a && text) putAgent({ ...a, bubble: { text, at: t, kind: 'meeting' } });
      say('meeting', 'info', `${who()} in the meeting: “${text}”`);
      break;
    }
    case 'meeting.ended': {
      const mId = str(d.meeting_id);
      const m = w.meetings[mId];
      const summary = str(d.summary);
      if (m) w = { ...w, meetings: { ...w.meetings, [mId]: { ...m, summary, endedAt: t } } };
      else
        w = {
          ...w,
          meetings: {
            ...w.meetings,
            [mId]: { id: mId, topic: 'Meeting', attendees: [], messages: [], summary, startedAt: t, endedAt: t },
          },
          meetingOrder: [...w.meetingOrder, mId],
        };
      // Send attendees still in the room back to their desks (runtime usually emits agent.state too).
      for (const agentId of w.order) {
        const a = w.agents[agentId];
        if (a.state === 'in_meeting' && (a.meetingId === mId || !a.meetingId))
          putAgent(withState(a, 'idle', 'meeting ended', t));
      }
      say('meeting', 'good', `Meeting “${clip(m?.topic ?? mId, 60)}” ended.${summary ? ` Summary: ${clip(summary, 160)}` : ''}`);
      break;
    }
    default: {
      ensureAgent(aid);
      say('other', 'muted', `${aid ? who() + ': ' : ''}${str(event.type)} event.`, true);
    }
  }

  if (feed.length) {
    const items: FeedItem[] = feed.map((f) => ({ ...f, id, ts: str(event.ts), at: t, agentId: aid }));
    const merged = w.feed.length + items.length > FEED_LIMIT ? [...w.feed, ...items].slice(-FEED_LIMIT) : [...w.feed, ...items];
    w = { ...w, feed: merged };
  }
  return w;
}

/** Reduce a whole list (sorted by id). `timeline` optionally maps index -> timeline ms. */
export function replay(events: AREvent[], timeline?: number[], upTo = events.length, from: World = emptyWorld()): World {
  let w = from;
  for (let i = 0; i < Math.min(upTo, events.length); i++) w = reduce(w, events[i], timeline ? timeline[i] : undefined);
  return w;
}

export function pendingApprovals(w: World): ApprovalView[] {
  return Object.values(w.approvals)
    .filter((a) => a.status === 'pending')
    .sort((a, b) => a.eventId - b.eventId);
}

export function meetingsNewestFirst(w: World): MeetingView[] {
  return [...w.meetingOrder].reverse().map((id) => w.meetings[id]).filter(Boolean);
}

export { money as formatUsd };
