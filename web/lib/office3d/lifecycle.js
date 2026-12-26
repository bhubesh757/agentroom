// Pure robot lifecycle for the 3D scene: which robots to add / update / remove when the agent
// list changes, and which spot each agent should stand on. No Three.js here.
import { planRoute, spotKey } from './paths.js';

/** Spot for every agent on a floor. Meeting and lounge seats are shared out in a stable order. */
export function assignSpots(agents) {
  const out = {};
  const sorted = [...agents].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  let meet = 0;
  let rest = 0;
  for (const a of sorted) {
    if (a.state === 'fired' || a.leaving) out[a.id] = { kind: 'door' };
    else if (a.state === 'in_meeting') out[a.id] = { kind: 'meeting', seat: meet++ };
    else if (a.state === 'on_break') out[a.id] = { kind: 'break', seat: rest++ };
    else out[a.id] = { kind: 'desk', slot: a.slot ?? 0 };
  }
  return out;
}

/**
 * Diff the robots in the scene against the agents that should be on this floor.
 * `existing` is a Map id -> {spotKey, version}; `agents` are UI agents (already filtered to the floor).
 */
export function diffRobots(existing, agents) {
  const spots = assignSpots(agents);
  const want = new Map(agents.map((a) => [a.id, a]));
  const add = [];
  const update = [];
  const remove = [];
  for (const a of agents) {
    const spot = spots[a.id];
    const prev = existing.get(a.id);
    if (!prev) add.push({ agent: a, spot });
    else if (prev.spotKey !== spotKey(spot) || prev.version !== versionOf(a)) update.push({ agent: a, spot, moved: prev.spotKey !== spotKey(spot) });
  }
  for (const id of existing.keys()) if (!want.has(id)) remove.push(id);
  return { add, update, remove };
}

/** What about an agent changes its look (spot changes are tracked separately). */
export function versionOf(a) {
  return [a.state, a.status, a.name, a.color, a.slot, a.cue?.seq ?? 0, a.pendingApprovalId ?? ''].join('|');
}

/**
 * Starting point and route for a robot that appears. Freshly hired agents (cue 'entering' newer
 * than the scene's baseline) walk in from the door; everyone else is placed directly.
 */
export function entryRoute(floorId, agent, spot, baselineSeq) {
  const entering = agent.cue?.cue === 'entering' && (agent.cue?.seq ?? 0) > baselineSeq;
  if (!entering) return { route: planRoute(floorId, spot, spot), entering: false };
  return { route: planRoute(floorId, { kind: 'door' }, spot), entering: true };
}

/** Route for a robot whose spot changed. Fired agents walk to the door and fade out there. */
export function moveRoute(floorId, fromSpot, toSpot) {
  return planRoute(floorId, fromSpot, toSpot);
}

/** One-shot effect to play when an agent's cue sequence changes (null = nothing to play). */
export function effectFor(prevSeq, cue) {
  if (!cue || (cue.seq ?? 0) <= (prevSeq ?? 0)) return null;
  if (cue.cue === 'celebrate') return { kind: 'celebrate', ms: 1400 };
  if (cue.cue === 'error') return { kind: 'error', ms: 1400 };
  if (cue.cue === 'approval_alert') return { kind: 'alert', ms: 1600 };
  return null;
}
