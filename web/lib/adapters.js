// Pure adapters: core API objects + the replayed event world -> the shapes Bhubesh's UI uses.
// No I/O, no clock. The backend stays the source of truth; nothing here invents behaviour.
import { DESKS_PER_FLOOR, floorIdOf } from './floors.js';

/** His palette: accent colour + avatar gradient pairs. */
export const PALETTE = [
  { color: '#b9a4ff', grad: ['#b399fa', '#654fa5'] },
  { color: '#95e5c0', grad: ['#78d7ad', '#365f55'] },
  { color: '#8eb9ff', grad: ['#7eafea', '#40577e'] },
  { color: '#ffc294', grad: ['#e7a77c', '#765147'] },
  { color: '#b3b6c2', grad: ['#949caf', '#4b5368'] },
  { color: '#f0a7c1', grad: ['#ee9db8', '#7c4665'] },
  { color: '#f2c58a', grad: ['#e6ba7b', '#785a39'] },
  { color: '#f1a88f', grad: ['#f0a98d', '#794d48'] },
  { color: '#a9d5ff', grad: ['#a5d2f3', '#456c89'] },
  { color: '#e9a7d0', grad: ['#de9dc9', '#754e73'] },
  { color: '#a4d9ba', grad: ['#89c9a6', '#3a6c57'] },
  { color: '#d6b1ff', grad: ['#c5a1ec', '#674c81'] },
];

/** FNV-1a 32-bit, deterministic across runs and machines. */
export function hash32(text) {
  let h = 0x811c9dc5;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Palette index for an avatar id: "bot-3" picks colour 3; anything else hashes (avatar, else id). */
export function paletteIndex(avatar, id = '') {
  const m = /^bot-(\d+)$/.exec(String(avatar ?? ''));
  if (m) return Number(m[1]) % PALETTE.length;
  return hash32(avatar || id) % PALETTE.length;
}

export function colorsFor(avatar, id = '') {
  const p = PALETTE[paletteIndex(avatar, id)];
  return { color: p.color, avatar: `linear-gradient(140deg,${p.grad[0]},${p.grad[1]})` };
}

export function initialsOf(name) {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export function firstNameOf(name) {
  return String(name ?? '').trim().split(/\s+/)[0] || 'Agent';
}

/** Contract state -> his status vocabulary (active|idle|away|blocked|meeting|fired). */
export function statusOf(state) {
  switch (state) {
    case 'thinking':
    case 'acting':
      return 'active';
    case 'on_break':
      return 'away';
    case 'blocked':
      return 'blocked';
    case 'in_meeting':
      return 'meeting';
    case 'fired':
      return 'fired';
    default:
      return 'idle';
  }
}

export const STATUS_LABEL = {
  active: 'Working',
  idle: 'Available',
  away: 'On break',
  blocked: 'Needs approval',
  meeting: 'In a meeting',
  fired: 'Left',
};

const STATE_TASK = {
  idle: 'Available for a new task',
  on_break: 'On a short break',
  in_meeting: 'In a meeting',
  blocked: 'Waiting for your approval',
  thinking: 'Thinking',
  acting: 'Working',
  fired: 'Left the company',
};

export function formatTokens(n) {
  const v = Number(n) || 0;
  if (v < 1000) return String(Math.round(v));
  if (v < 1e6) return `${(v / 1000).toFixed(1)}k`;
  return `${(v / 1e6).toFixed(2)}M`;
}

export function formatUsd(v) {
  const n = Number(v) || 0;
  if (n === 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

/** 1-based core desk -> 0-based slot (null when unknown or out of range). */
export function slotOfDesk(desk) {
  const d = Number(desk);
  if (!Number.isFinite(d) || d < 1 || d > DESKS_PER_FLOOR) return null;
  return Math.floor(d) - 1;
}

/**
 * One agent in his UI shape. `core` is a GET /api/agents row (may be null for an agent only the
 * event log knows yet); `view` is the reducer's AgentView (may be null before any event).
 */
export function toUiAgent(core, view, ctx = {}) {
  const id = core?.id ?? view?.id;
  const name = core?.name ?? view?.name ?? id;
  const avatarId = core?.avatar ?? view?.avatar ?? '';
  // Events are newer than the last REST snapshot, so the event state wins when we have one.
  const state = view?.state ?? core?.status ?? 'idle';
  const status = statusOf(state);
  const llm = core?.llm ?? view?.llm ?? {};
  const floorName = core?.floor ?? view?.floor ?? '';
  const tokens = core?.tokens_today ?? ((view?.tokensIn ?? 0) + (view?.tokensOut ?? 0));
  const taskTitle =
    core?.current_task?.title ??
    (view?.currentTask ? ctx.taskTitles?.[view.currentTask] ?? null : null) ??
    STATE_TASK[state] ??
    'Available for a new task';
  const { color, avatar } = colorsFor(avatarId, id);
  return {
    id,
    name,
    first: firstNameOf(name),
    initials: initialsOf(name),
    role: core?.role ?? view?.role ?? '',
    state,
    status,
    color,
    avatar,
    avatarId,
    task: taskTitle,
    currentTask: core?.current_task ?? null,
    floor: floorIdOf(floorName, ctx.floorNames),
    floorName,
    slot: slotOfDesk(core?.desk ?? view?.desk),
    provider: llm.provider ?? '',
    model: llm.model ? `${llm.provider ? llm.provider + '/' : ''}${llm.model}` : llm.provider ?? '',
    usage: formatTokens(tokens),
    tokensToday: Number(tokens) || 0,
    spentToday: Number(core?.spent_today_usd ?? view?.costUsd ?? 0) || 0,
    callsToday: Number(core?.calls_today ?? view?.llmCalls ?? 0) || 0,
    pendingApprovalId: core?.pending_approval_id ?? view?.pendingApprovals?.[0] ?? null,
    tasksDone: Number(core?.tasks_done ?? 0) || 0,
    tasksFailed: Number(core?.tasks_failed ?? 0) || 0,
    skills: core?.skills ?? [],
    tools: core?.tools ?? [],
    connectors: core?.connectors ?? [],
    limits: core?.limits ?? { max_cost_usd_per_day: 1, needs_approval_for: [] },
    raw: core ?? null,
  };
}

/** Give agents without a usable desk the first free slot of their floor (stable by id). */
export function assignSlots(agents) {
  const taken = {};
  for (const a of agents) if (a.slot !== null) (taken[a.floor] ??= new Set()).add(a.slot);
  const out = [];
  for (const a of [...agents].sort((x, y) => String(x.id).localeCompare(String(y.id)))) {
    if (a.slot !== null) {
      out.push(a);
      continue;
    }
    const used = (taken[a.floor] ??= new Set());
    let slot = null;
    for (let s = 0; s < DESKS_PER_FLOOR; s++) if (!used.has(s)) { slot = s; break; }
    if (slot !== null) used.add(slot);
    out.push({ ...a, slot });
  }
  const order = new Map(agents.map((a, i) => [a.id, i]));
  return out.sort((x, y) => order.get(x.id) - order.get(y.id));
}

/**
 * Merge the REST roster with the event world. Fired agents are dropped; agents the log knows
 * about before the roster refreshes (just hired) are included so they can walk in at once.
 */
export function mergeAgents(coreAgents = [], world = null, ctx = {}) {
  const views = world?.agents ?? {};
  const taskTitles = { ...(ctx.taskTitles ?? {}) };
  for (const t of Object.values(world?.tasks ?? {})) taskTitles[t.id] ??= t.title;
  const c = { ...ctx, taskTitles };
  const seen = new Set();
  const out = [];
  for (const core of coreAgents) {
    if (!core?.id) continue;
    seen.add(core.id);
    const ui = toUiAgent(core, views[core.id] ?? null, c);
    if (ui.state === 'fired' || core.status === 'fired' || core.fired_at) continue;
    out.push(ui);
  }
  for (const id of world?.order ?? []) {
    if (seen.has(id)) continue;
    const v = views[id];
    // placeholders (log started mid-way, no agent.hired seen) wait for the roster
    if (!v || v.state === 'fired' || (v.name === v.id && !v.role)) continue;
    out.push(toUiAgent(null, v, c));
  }
  return assignSlots(out);
}

/** Agents per floor id, e.g. {1: 2, 2: 4, 3: 0, 4: 1}. */
export function floorCounts(agents) {
  const out = { 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const a of agents) out[a.floor] = (out[a.floor] ?? 0) + 1;
  return out;
}

const DAY_MS = 86400000;

function utcDay(ms) {
  return Math.floor(ms / DAY_MS);
}

/**
 * The §7 overview computed from local data. Used by the offline demo (from replayed events) and
 * as an honest fallback when the core has no /api/overview yet. `nowMs` is passed in (pure).
 */
export function computeOverview({ agents = [], tasks = [], approvals = [], usage = null, world = null, plan = '', nowMs = 0, limitUsd = null }) {
  const counts = { total: agents.length, active: 0, idle: 0, away: 0, blocked: 0, in_meeting: 0 };
  for (const a of agents) {
    if (a.status === 'active') counts.active++;
    else if (a.status === 'away') counts.away++;
    else if (a.status === 'blocked') counts.blocked++;
    else if (a.status === 'meeting') counts.in_meeting++;
    else counts.idle++;
  }
  const today = utcDay(nowMs);
  const byHour = new Array(24).fill(0);
  const t = { queued: 0, running: 0, done_today: 0, failed_today: 0, total: tasks.length };
  for (const task of tasks) {
    const st = task.status;
    const ms = Date.parse(task.updated_at ?? task.created_at ?? '') || 0;
    const isToday = !nowMs || utcDay(ms) === today;
    if (st === 'queued' || st === 'created' || st === 'meeting') t.queued++;
    else if (st === 'running' || st === 'started') t.running++;
    else if (st === 'done' && isToday) {
      t.done_today++;
      if (ms) byHour[new Date(ms).getUTCHours()]++;
    } else if (st === 'failed' && isToday) t.failed_today++;
  }
  let spend = 0;
  let tokens = 0;
  if (usage?.agents?.length) {
    for (const r of usage.agents) {
      spend += Number(r.spent_usd) || 0;
      tokens += (Number(r.tokens_in) || 0) + (Number(r.tokens_out) || 0);
    }
  } else if (world) {
    for (const v of Object.values(world.agents)) {
      spend += v.costUsd;
      tokens += v.tokensIn + v.tokensOut;
    }
  }
  const limit = limitUsd ?? agents.reduce((s, a) => s + (Number(a.limits?.max_cost_usd_per_day) || 0), 0);
  return {
    agents: counts,
    tasks: t,
    done_by_hour: byHour,
    spend_today_usd: spend,
    daily_limit_usd: limit,
    tokens_today: tokens,
    approvals_pending: approvals.length,
    plan,
    health: { core: true, gateway: null, relay: null },
    computed: true,
  };
}

/** Tasks from the replayed world, shaped like GET /api/tasks rows (for the offline demo). */
export function tasksFromWorld(world, tsOf = () => null) {
  return Object.values(world?.tasks ?? {}).map((t) => ({
    id: t.id,
    title: t.title,
    description: '',
    assignees: t.assignees,
    status: t.status === 'started' ? 'running' : t.status === 'created' ? 'queued' : t.status,
    result: t.result,
    error: t.error,
    created_at: tsOf(t.createdAt),
    updated_at: tsOf(t.createdAt),
  }));
}

/** Pending approvals from the world, shaped like GET /api/approvals rows. */
export function approvalsFromWorld(world) {
  return Object.values(world?.approvals ?? {})
    .filter((a) => a.status === 'pending')
    .sort((a, b) => a.eventId - b.eventId)
    .map((a) => ({ id: a.id, agent_id: a.agentId, tool: a.tool, args: a.argsPreview, status: 'pending' }));
}

/** Core-shaped agent rows from the world (offline demo). */
export function agentsFromWorld(world) {
  return (world?.order ?? []).map((id) => {
    const v = world.agents[id];
    return {
      id,
      name: v.name,
      role: v.role,
      avatar: v.avatar,
      floor: v.floor,
      desk: v.desk,
      llm: v.llm,
      status: v.state,
      fired_at: v.firedAt !== null ? 'fired' : null,
      tokens_today: v.tokensIn + v.tokensOut,
      spent_today_usd: v.costUsd,
      calls_today: v.llmCalls,
      pending_approval_id: v.pendingApprovals[0] ?? null,
      limits: { max_cost_usd_per_day: 1, needs_approval_for: [] },
      skills: [],
      tools: v.lastTool ? [v.lastTool] : [],
      connectors: [],
    };
  });
}

/** Meetings from the world, shaped like GET /api/meetings rows plus transcript. */
export function meetingsFromWorld(world) {
  return (world?.meetingOrder ?? []).map((id) => {
    const m = world.meetings[id];
    return {
      id,
      topic: m.topic,
      attendees: m.attendees,
      status: m.endedAt !== null ? 'done' : 'running',
      summary: m.summary,
      transcript: m.messages.map((x) => ({ agent_id: x.agentId, text: x.text })),
      action_items: [],
    };
  });
}
