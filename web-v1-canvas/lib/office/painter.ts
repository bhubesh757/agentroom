// Canvas painter: paint(ctx, world, now) draws the office for one frame.
// Pure function of (world, now): positions are interpolated from each agent's spot change time,
// so live view, replay and scrubbing all look the same. No images, fonts or network: shapes only.
// Coordinates are logical units; the host scales the context (see measure()).

import type { AgentState } from '../types';
import type { AgentView, World } from './reducer';

export const SCENE_W = 1000;
const M = 14; // outer margin
/** Narrow (phone) scene: 3 desks per row, break + meeting rooms side by side under the floors. */
export const NARROW_W = 560;
/** Hosts switch to the narrow scene below this CSS width. */
export const NARROW_BELOW_PX = 700;
const LEFT_W = 676;
const RIGHT_X = M + LEFT_W + 14;
const RIGHT_W = SCENE_W - RIGHT_X - M;
const FLOOR_TITLE = 40;
const CELL_H = 104;
const BREAK_H = 214;
const MEET_H = 262;
const CORRIDOR_H = 46;
export const BUBBLE_MS = 4000;
const WALK_SPEED = 0.24; // logical px per ms
const FIRED_LINGER_MS = 900;
const MAX_BUBBLES = 6;
const SPRITE_SCALE = 1.3;

export const STATE_COLORS: Record<AgentState, string> = {
  idle: '#8a94a6',
  thinking: '#2f6fed',
  acting: '#1f9d55',
  blocked: '#d93636',
  on_break: '#8b5a2b',
  in_meeting: '#7b3fe4',
  fired: '#9aa0a6',
};

export const STATE_LABELS: Record<AgentState, string> = {
  idle: 'idle',
  thinking: 'thinking',
  acting: 'working',
  blocked: 'blocked',
  on_break: 'on break',
  in_meeting: 'in meeting',
  fired: 'fired',
};

export interface AvatarStyle {
  id: string;
  label: string;
  body: string;
  hair: string;
  skin: string;
}

/** Avatars offered by the hire form. Unknown avatar ids hash onto this list. */
export const AVATARS: AvatarStyle[] = [
  { id: 'dev-1', label: 'Teal', body: '#14a3a3', hair: '#2d1e12', skin: '#f1c27d' },
  { id: 'dev-2', label: 'Coral', body: '#ef6b57', hair: '#4a2a12', skin: '#e0ac69' },
  { id: 'dev-3', label: 'Indigo', body: '#4b5bd6', hair: '#151515', skin: '#c68642' },
  { id: 'dev-4', label: 'Amber', body: '#e8a317', hair: '#6b3e1e', skin: '#ffdbac' },
  { id: 'dev-5', label: 'Pine', body: '#2e8b57', hair: '#222222', skin: '#8d5524' },
  { id: 'dev-6', label: 'Rose', body: '#d6457c', hair: '#3b2414', skin: '#f1c27d' },
  { id: 'dev-7', label: 'Slate', body: '#56657a', hair: '#a0522d', skin: '#e0ac69' },
  { id: 'dev-8', label: 'Violet', body: '#8a4fd8', hair: '#1c1c1c', skin: '#c68642' },
];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function avatarStyle(avatar: string, fallbackKey = ''): AvatarStyle {
  const known = AVATARS.find((a) => a.id === avatar);
  if (known) return known;
  const base = AVATARS[hash(avatar || fallbackKey) % AVATARS.length];
  if (/^#[0-9a-f]{6}$/i.test(avatar)) return { ...base, id: avatar, body: avatar };
  return base;
}

export interface Pt {
  x: number;
  y: number;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Layout {
  width: number;
  height: number;
  floors: { name: string; rect: Rect; desks: Rect[]; agentDesk: Record<string, number> }[];
  breakRoom: Rect;
  meetingRoom: Rect;
  corridor: Rect;
  exit: Pt;
  deskOf: Record<string, { floor: number; desk: number }>;
  cellW: number;
}

export interface PaintOpts {
  narrow?: boolean;
}

export function sceneWidth(narrow = false): number {
  return narrow ? NARROW_W : SCENE_W;
}

function walkMs(from: Pt, to: Pt): number {
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  return Math.min(2600, Math.max(450, d / WALK_SPEED));
}

/** True once a fired agent has walked out of the door. */
export function isGone(a: AgentView, now: number, lay?: Layout): boolean {
  if (a.state !== 'fired' || a.firedAt === null) return false;
  const walk = lay ? walkMs(spotPoint(lay, a, a.prevSpot, now), lay.exit) : 2600;
  return now >= a.spotAt + walk + FIRED_LINGER_MS;
}

/** Compute the scene layout for a world. Cheap; recomputed each frame. */
export function layout(world: World, now: number, narrow = false): Layout {
  const W = sceneWidth(narrow);
  const floorW = narrow ? W - 2 * M : LEFT_W;
  const COLS = narrow ? 3 : 5;
  const CELL_W = floorW / COLS;
  const floorNames = world.floors.length ? world.floors : ['Main'];
  const floors: Layout['floors'] = [];
  const deskOf: Layout['deskOf'] = {};
  let y = M;
  floorNames.forEach((name, fi) => {
    const members = world.order
      .map((id) => world.agents[id])
      .filter((a) => a && a.floor === name && !isGone(a, now));
    const taken = new Set<number>();
    const assign: Record<string, number> = {};
    for (const a of members) {
      if (a.desk !== null && !taken.has(a.desk)) {
        assign[a.id] = a.desk;
        taken.add(a.desk);
      }
    }
    for (const a of members) {
      if (assign[a.id] !== undefined) continue;
      let i = 0;
      while (taken.has(i)) i++;
      assign[a.id] = i;
      taken.add(i);
    }
    const maxDesk = Math.max(COLS - 1, ...Object.values(assign));
    const count = Math.ceil((maxDesk + 1) / COLS) * COLS;
    const rows = count / COLS;
    const rect = { x: M, y, w: floorW, h: FLOOR_TITLE + rows * CELL_H + 8 };
    const desks: Rect[] = [];
    for (let i = 0; i < count; i++) {
      desks.push({ x: M + (i % COLS) * CELL_W, y: y + FLOOR_TITLE + Math.floor(i / COLS) * CELL_H, w: CELL_W, h: CELL_H });
    }
    for (const [id, desk] of Object.entries(assign)) deskOf[id] = { floor: fi, desk };
    floors.push({ name, rect, desks, agentDesk: assign });
    y += rect.h + 12;
  });
  const leftBottom = y - 12;
  const roomW = (W - 2 * M - 12) / 2;
  const breakRoom = narrow
    ? { x: M, y: leftBottom + 12, w: roomW, h: MEET_H }
    : { x: RIGHT_X, y: M, w: RIGHT_W, h: BREAK_H };
  const meetingRoom = narrow
    ? { x: M + roomW + 12, y: leftBottom + 12, w: roomW, h: MEET_H }
    : { x: RIGHT_X, y: M + BREAK_H + 12, w: RIGHT_W, h: MEET_H };
  const contentBottom = Math.max(leftBottom, meetingRoom.y + meetingRoom.h);
  const corridor = { x: M, y: contentBottom + 12, w: W - 2 * M, h: CORRIDOR_H };
  return {
    cellW: CELL_W,
    width: W,
    height: corridor.y + corridor.h + M,
    floors,
    breakRoom,
    meetingRoom,
    corridor,
    exit: { x: corridor.x + 34, y: corridor.y + 36 },
    deskOf,
  };
}

/** Logical size of the scene; host sets canvas size = size * scale * devicePixelRatio. */
export function measure(world: World, now: number, opts: PaintOpts = {}): { width: number; height: number } {
  const l = layout(world, now, opts.narrow);
  return { width: l.width, height: l.height };
}

function seatIndex(world: World | null, a: AgentView): number {
  if (!world) return 0;
  return Math.max(0, world.order.indexOf(a.id));
}

let currentWorld: World | null = null; // set during paint() so spotPoint can find seat order

/** Feet position of an agent standing at a spot. */
export function spotPoint(lay: Layout, a: AgentView, spot: AgentView['spot'], _now: number): Pt {
  switch (spot) {
    case 'desk': {
      const d = lay.deskOf[a.id];
      if (!d) return lay.exit;
      const cell = lay.floors[d.floor].desks[d.desk];
      return { x: cell.x + cell.w / 2, y: cell.y + 58 };
    }
    case 'break': {
      const r = lay.breakRoom;
      const i = seatIndex(currentWorld, a) % 12;
      const col = i % 4;
      const row = Math.floor(i / 4);
      return { x: r.x + 78 + col * ((r.w - 100) / 4) + (row % 2) * 14, y: r.y + 122 + row * 38 };
    }
    case 'meeting': {
      const r = lay.meetingRoom;
      const m = a.meetingId && currentWorld ? currentWorld.meetings[a.meetingId] : undefined;
      let i = m ? m.attendees.indexOf(a.id) : -1;
      const n = Math.max(8, m ? m.attendees.length : 0);
      if (i < 0) i = seatIndex(currentWorld, a) % n;
      const ang = -Math.PI / 2 + (i / n) * Math.PI * 2;
      const cx = r.x + r.w / 2;
      const cy = r.y + r.h / 2 + 22;
      return { x: cx + Math.cos(ang) * (r.w / 2 - 34), y: cy + Math.sin(ang) * (r.h / 2 - 58) + 10 };
    }
    default:
      return lay.exit;
  }
}

function ease(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

/** Where an agent is drawn at `now`, and whether it is walking. */
export function agentPosition(lay: Layout, a: AgentView, now: number): { p: Pt; walking: boolean; facing: number } {
  const to = spotPoint(lay, a, a.spot, now);
  if (a.prevSpot === a.spot) return { p: to, walking: false, facing: 1 };
  const from = spotPoint(lay, a, a.prevSpot, now);
  const dur = walkMs(from, to);
  const t = Math.min(1, Math.max(0, (now - a.spotAt) / dur));
  if (t >= 1) return { p: to, walking: false, facing: 1 };
  const e = ease(t);
  return { p: { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e }, walking: true, facing: to.x >= from.x ? 1 : -1 };
}

// ---------- drawing helpers ----------

type Ctx = CanvasRenderingContext2D;

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

function rr(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function roomCard(ctx: Ctx, r: Rect, fill: string, title: string, subtitle?: string) {
  ctx.save();
  ctx.shadowColor = 'rgba(20,30,50,0.08)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 2;
  rr(ctx, r.x, r.y, r.w, r.h, 10);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
  rr(ctx, r.x, r.y, r.w, r.h, 10);
  ctx.strokeStyle = '#d8dde6';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = '#1d2433';
  ctx.font = `700 13px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, r.x + 12, r.y + 16);
  if (subtitle) {
    const tw = ctx.measureText(title).width;
    ctx.fillStyle = '#6b7385';
    ctx.font = `500 11px ${FONT}`;
    ctx.fillText(fitText(ctx, subtitle, r.w - tw - 32), r.x + 20 + tw, r.y + 16);
  }
}

function fitText(ctx: Ctx, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
  return t + '…';
}

function wrap(ctx: Ctx, text: string, maxW: number, maxLines: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const test = line ? line + ' ' + word : word;
    if (ctx.measureText(test).width <= maxW) {
      line = test;
      continue;
    }
    if (line) lines.push(line);
    line = word;
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && line) lines.push(line);
  if (lines.length > maxLines) lines.length = maxLines;
  const consumed = lines.join(' ').length;
  if (consumed < text.length && lines.length) lines[lines.length - 1] = fitText(ctx, lines[lines.length - 1] + '…', maxW);
  return lines.map((l) => fitText(ctx, l, maxW));
}

function drawDesk(ctx: Ctx, cell: Rect, occupant: AgentView | null) {
  const cx = cell.x + cell.w / 2;
  const top = cell.y + 50;
  // chair behind
  ctx.fillStyle = occupant ? '#4a5263' : '#c3c9d4';
  rr(ctx, cx - 12, cell.y + 30, 24, 20, 5);
  ctx.fill();
  // desk top
  ctx.fillStyle = occupant ? '#c79a6b' : '#e3d6c6';
  rr(ctx, cx - 40, top, 80, 22, 4);
  ctx.fill();
  ctx.fillStyle = occupant ? '#a67c52' : '#d6c6b2';
  ctx.fillRect(cx - 40, top + 18, 80, 4);
  // monitor
  const screen =
    occupant?.state === 'acting'
      ? '#47d16c'
      : occupant?.state === 'thinking'
        ? '#6aa1ff'
        : occupant?.state === 'blocked'
          ? '#ff7a7a'
          : occupant
            ? '#3a4256'
            : '#cfd5df';
  ctx.fillStyle = '#2b2f3a';
  ctx.fillRect(cx + 10, top - 10, 22, 15);
  ctx.fillStyle = screen;
  ctx.fillRect(cx + 12, top - 8, 18, 11);
  ctx.fillStyle = '#2b2f3a';
  ctx.fillRect(cx + 19, top + 4, 4, 3);
}

function drawBreakRoom(ctx: Ctx, r: Rect, now: number, count: number) {
  roomCard(ctx, r, '#f3f7fa', 'Break room', count ? `${count} on break` : 'empty');
  // tile pattern
  ctx.strokeStyle = 'rgba(120,140,160,0.07)';
  ctx.lineWidth = 1;
  for (let x = r.x + 24; x < r.x + r.w; x += 24) {
    ctx.beginPath();
    ctx.moveTo(x, r.y + 32);
    ctx.lineTo(x, r.y + r.h - 6);
    ctx.stroke();
  }
  for (let y = r.y + 56; y < r.y + r.h; y += 24) {
    ctx.beginPath();
    ctx.moveTo(r.x + 6, y);
    ctx.lineTo(r.x + r.w - 6, y);
    ctx.stroke();
  }
  // coffee machine
  const mx = r.x + 16;
  const my = r.y + 38;
  ctx.fillStyle = '#2f3542';
  rr(ctx, mx, my, 34, 44, 4);
  ctx.fill();
  ctx.fillStyle = '#596275';
  ctx.fillRect(mx + 6, my + 6, 22, 10);
  ctx.fillStyle = Math.floor(now / 600) % 2 ? '#ff4d4d' : '#ffb3b3';
  ctx.beginPath();
  ctx.arc(mx + 27, my + 24, 2.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(mx + 11, my + 30, 10, 9);
  ctx.fillStyle = '#7a4a26';
  ctx.fillRect(mx + 12, my + 31, 8, 3);
  if (count) {
    // steam
    ctx.strokeStyle = 'rgba(150,150,150,0.7)';
    ctx.lineWidth = 1.5;
    const k = (now / 300) % 6;
    ctx.beginPath();
    ctx.moveTo(mx + 15, my + 28);
    ctx.quadraticCurveTo(mx + 12 + k, my + 22, mx + 16, my + 16 - k / 2);
    ctx.stroke();
  }
  ctx.fillStyle = '#1d2433';
  ctx.font = `600 10px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.fillText('coffee', mx + 17, my + 54);
  // couch
  ctx.fillStyle = '#b5838d';
  rr(ctx, r.x + r.w - 110, r.y + 40, 92, 26, 6);
  ctx.fill();
  ctx.fillStyle = '#9c6b75';
  rr(ctx, r.x + r.w - 110, r.y + 36, 92, 10, 4);
  ctx.fill();
  // plant
  ctx.fillStyle = '#8d6e63';
  ctx.fillRect(r.x + r.w - 136, r.y + 54, 12, 12);
  ctx.fillStyle = '#43a047';
  ctx.beginPath();
  ctx.arc(r.x + r.w - 130, r.y + 48, 9, 0, Math.PI * 2);
  ctx.fill();
}

function drawMeetingRoom(ctx: Ctx, r: Rect, world: World) {
  const active = world.meetingOrder
    .map((id) => world.meetings[id])
    .filter((m) => m && m.endedAt === null);
  const m = active[active.length - 1];
  roomCard(ctx, r, '#f6f2fc', 'Meeting room', m ? `“${m.topic}”` : 'free');
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2 + 22;
  const tw = r.w - 140;
  const th = r.h - 176;
  // chairs around the table (same seat positions agents walk to)
  for (let i = 0; i < 8; i++) {
    const ang = -Math.PI / 2 + (i / 8) * Math.PI * 2;
    const sx = cx + Math.cos(ang) * (r.w / 2 - 34);
    const sy = cy + Math.sin(ang) * (r.h / 2 - 58) + 10;
    ctx.fillStyle = '#c8bfdc';
    rr(ctx, sx - 10, sy - 14, 20, 16, 4);
    ctx.fill();
  }
  // table
  ctx.fillStyle = m ? '#a47551' : '#c9ab8f';
  rr(ctx, cx - tw / 2, cy - th / 2, tw, th, th / 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  rr(ctx, cx - tw / 2 + 8, cy - th / 2 + 6, tw - 16, th / 3, th / 4);
  ctx.fill();
  if (m) {
    // notepad on the table
    ctx.fillStyle = '#fffbe6';
    ctx.fillRect(cx - 14, cy - 10, 28, 20);
    ctx.strokeStyle = '#c9b458';
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.moveTo(cx - 10, cy - 4 + i * 5);
      ctx.lineTo(cx + 10, cy - 4 + i * 5);
      ctx.stroke();
    }
  }
}

function drawCorridor(ctx: Ctx, lay: Layout) {
  const r = lay.corridor;
  rr(ctx, r.x, r.y, r.w, r.h, 8);
  ctx.fillStyle = '#e9ecf1';
  ctx.fill();
  // door
  ctx.fillStyle = '#5d6b82';
  rr(ctx, r.x + 12, r.y + 6, 44, r.h - 10, 3);
  ctx.fill();
  ctx.fillStyle = '#e8edf4';
  ctx.beginPath();
  ctx.arc(r.x + 48, r.y + r.h / 2, 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#1f9d55';
  rr(ctx, r.x + 62, r.y + 13, 40, 18, 3);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 11px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('EXIT', r.x + 82, r.y + 22);
  ctx.fillStyle = '#6b7385';
  ctx.font = `500 11px ${FONT}`;
  ctx.textAlign = 'right';
  ctx.fillText('Hallway', r.x + r.w - 14, r.y + r.h / 2);
}

function shade(hex: string, amt: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const f = (c: number) => Math.max(0, Math.min(255, Math.round(c + amt)));
  const r = f((n >> 16) & 255);
  const g = f((n >> 8) & 255);
  const b = f(n & 255);
  return `rgb(${r},${g},${b})`;
}

function drawSprite(ctx: Ctx, a: AgentView, p: Pt, walking: boolean, now: number) {
  const st = avatarStyle(a.avatar, a.id);
  const fired = a.state === 'fired';
  const body = fired ? '#b8bcc4' : st.body;
  const hair = fired ? '#8f949c' : st.hair;
  const skin = fired ? '#d5d7db' : st.skin;
  ctx.save();
  // draw at 1.3x around the feet so characters read well next to the desks
  ctx.translate(Math.round(p.x), Math.round(p.y));
  ctx.scale(SPRITE_SCALE, SPRITE_SCALE);
  const x = 0;
  const y = 0;
  if (fired) ctx.globalAlpha = 0.75;
  // ground ring in state colour
  const color = STATE_COLORS[a.state];
  let ringAlpha = 0.35;
  if (a.state === 'blocked') ringAlpha = 0.35 + 0.45 * (0.5 + 0.5 * Math.sin(now / 160));
  ctx.fillStyle = color;
  ctx.globalAlpha *= ringAlpha;
  ctx.beginPath();
  ctx.ellipse(x, y, a.state === 'blocked' ? 15 : 12, a.state === 'blocked' ? 5 : 4, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = fired ? 0.75 : 1;
  // legs
  const step = walking ? (Math.floor(now / 140) % 2 ? 2 : -2) : 0;
  ctx.fillStyle = '#2d3240';
  ctx.fillRect(x - 6, y - 9 + Math.max(0, step), 5, 9 - Math.max(0, step));
  ctx.fillRect(x + 1, y - 9 + Math.max(0, -step), 5, 9 - Math.max(0, -step));
  // body
  ctx.fillStyle = body;
  ctx.fillRect(x - 8, y - 22, 16, 14);
  ctx.fillStyle = shade(st.body, -30);
  if (!fired) ctx.fillRect(x - 8, y - 10, 16, 2);
  // arms
  ctx.fillStyle = body;
  const arm = walking ? step : 0;
  ctx.fillRect(x - 11, y - 21 + arm, 3, 10);
  ctx.fillRect(x + 8, y - 21 - arm, 3, 10);
  // head
  ctx.fillStyle = skin;
  ctx.fillRect(x - 6, y - 33, 12, 11);
  ctx.fillStyle = hair;
  ctx.fillRect(x - 6, y - 35, 12, 4);
  ctx.fillRect(x - 7, y - 33, 2, 5);
  // eyes
  ctx.fillStyle = '#1b1b1b';
  ctx.fillRect(x - 3, y - 28, 2, 2);
  ctx.fillRect(x + 2, y - 28, 2, 2);
  // state badge
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(x + 10, y - 33, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x + 10, y - 33, 3.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  const px = Math.round(p.x);
  const py = Math.round(p.y);

  // thinking dots
  if (a.state === 'thinking' && !walking) {
    for (let i = 0; i < 3; i++) {
      const on = Math.floor(now / 300) % 3 === i;
      ctx.fillStyle = on ? '#2f6fed' : 'rgba(47,111,237,0.35)';
      ctx.beginPath();
      ctx.arc(px - 6 + i * 6, py - 54, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (a.state === 'acting' && !walking) {
    ctx.strokeStyle = '#1f9d55';
    ctx.lineWidth = 1.5;
    const k = Math.floor(now / 200) % 2;
    ctx.beginPath();
    ctx.moveTo(px - 15, py - 32 - k);
    ctx.lineTo(px - 19, py - 36 - k);
    ctx.moveTo(px - 15, py - 26);
    ctx.lineTo(px - 20, py - 26);
    ctx.stroke();
  }
  if (a.state === 'blocked') {
    const pulse = 0.6 + 0.4 * (0.5 + 0.5 * Math.sin(now / 160));
    ctx.save();
    ctx.globalAlpha = pulse;
    ctx.font = `700 10px ${FONT}`;
    const label = 'needs approval';
    const w = ctx.measureText(label).width + 12;
    ctx.fillStyle = '#d93636';
    rr(ctx, px - w / 2, py - 68, w, 15, 7);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, px, py - 60.5);
    ctx.restore();
  }
}

function drawNameTag(ctx: Ctx, a: AgentView, p: Pt, atDesk: boolean, cellW: number) {
  const name = a.name || a.id;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `600 11px ${FONT}`;
  const label = fitText(ctx, name, atDesk ? cellW - 12 : 76);
  const y = atDesk ? p.y + 26 : p.y + 12;
  ctx.fillStyle = a.state === 'fired' ? '#9aa0a6' : '#1d2433';
  ctx.fillText(label, p.x, y);
  if (atDesk) {
    ctx.font = `500 10px ${FONT}`;
    ctx.fillStyle = STATE_COLORS[a.state];
    const cost = a.costUsd > 0 ? ` · $${a.costUsd < 0.01 ? a.costUsd.toFixed(4) : a.costUsd.toFixed(2)}` : '';
    ctx.fillText(fitText(ctx, `${STATE_LABELS[a.state]}${cost}`, cellW - 10), p.x, y + 14);
  }
}

interface BubbleDraw {
  a: AgentView;
  p: Pt;
}

function drawBubble(ctx: Ctx, b: BubbleDraw, now: number, lay: Layout) {
  const bubble = b.a.bubble!;
  const age = now - bubble.at;
  const alpha = Math.min(1, age / 150, (BUBBLE_MS - age) / 500);
  if (alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha = Math.max(0, alpha);
  ctx.font = `500 11px ${FONT}`;
  const lines = wrap(ctx, bubble.text, 170, 3);
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 16;
  const h = lines.length * 14 + 10;
  const anchorY = b.p.y - (b.a.state === 'blocked' ? 72 : 58);
  let bx = b.p.x - w / 2;
  bx = Math.max(4, Math.min(lay.width - w - 4, bx));
  let by = anchorY - h - 6;
  if (by < 4) by = 4;
  const meeting = bubble.kind === 'meeting';
  ctx.shadowColor = 'rgba(20,30,50,0.18)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = meeting ? '#f1e9ff' : '#ffffff';
  rr(ctx, bx, by, w, h, 8);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = meeting ? '#7b3fe4' : '#9aa5b8';
  ctx.lineWidth = 1;
  ctx.stroke();
  // tail
  const tx = Math.max(bx + 10, Math.min(bx + w - 10, b.p.x));
  ctx.beginPath();
  ctx.moveTo(tx - 5, by + h - 0.5);
  ctx.lineTo(tx, by + h + 6);
  ctx.lineTo(tx + 5, by + h - 0.5);
  ctx.fillStyle = meeting ? '#f1e9ff' : '#ffffff';
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(tx - 5, by + h);
  ctx.lineTo(tx, by + h + 6);
  ctx.lineTo(tx + 5, by + h);
  ctx.stroke();
  ctx.fillStyle = '#1d2433';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  lines.forEach((l, i) => ctx.fillText(l, bx + 8, by + 6 + i * 14));
  ctx.restore();
}

/**
 * Paint one frame. `now` is on the same timeline as the `at` values given to reduce().
 * The caller is responsible for ctx scaling (logical width sceneWidth(opts.narrow)).
 */
export function paint(ctx: Ctx, world: World, now: number, opts: PaintOpts = {}): Layout {
  currentWorld = world;
  const lay = layout(world, now, opts.narrow);
  ctx.save();
  ctx.fillStyle = '#eef1f5';
  ctx.fillRect(0, 0, lay.width, lay.height);

  const visible = world.order.map((id) => world.agents[id]).filter((a) => a && !isGone(a, now, lay));
  const onBreak = visible.filter((a) => a.spot === 'break' && a.state === 'on_break').length;

  // floors
  lay.floors.forEach((f) => {
    const members = visible.filter((a) => a.floor === f.name);
    const working = members.filter((a) => a.state === 'thinking' || a.state === 'acting').length;
    roomCard(ctx, f.rect, '#ffffff', f.name, `${members.length} agent${members.length === 1 ? '' : 's'}${working ? ` · ${working} working` : ''}`);
    const occupantByDesk: Record<number, AgentView> = {};
    for (const a of members) {
      const d = f.agentDesk[a.id];
      if (d !== undefined) occupantByDesk[d] = a;
    }
    f.desks.forEach((cell, i) => drawDesk(ctx, cell, occupantByDesk[i] ?? null));
    if (!members.length && world.order.length === 0) {
      ctx.fillStyle = '#6b7385';
      ctx.font = `500 13px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText('No agents hired yet', f.rect.x + f.rect.w / 2, f.rect.y + f.rect.h - 14);
    }
  });
  drawBreakRoom(ctx, lay.breakRoom, now, onBreak);
  drawMeetingRoom(ctx, lay.meetingRoom, world);
  drawCorridor(ctx, lay);

  // agents, back to front by y
  const placed = visible
    .map((a) => ({ a, ...agentPosition(lay, a, now) }))
    .sort((u, v) => u.p.y - v.p.y);
  for (const { a, p, walking } of placed) {
    const atDesk = a.spot === 'desk' && !walking;
    drawSprite(ctx, a, p, walking, now);
    if (atDesk) {
      // redraw desk front edge so the agent sits behind it
      ctx.fillStyle = '#c79a6b';
      rr(ctx, p.x - 40, p.y - 8, 80, 22, 4);
      ctx.fill();
      ctx.fillStyle = '#a67c52';
      ctx.fillRect(p.x - 40, p.y + 10, 80, 4);
      ctx.fillStyle = '#2b2f3a';
      ctx.fillRect(p.x + 10, p.y - 18, 22, 15);
      ctx.fillRect(p.x + 19, p.y - 4, 4, 3);
      const screen = a.state === 'acting' ? '#47d16c' : a.state === 'thinking' ? '#6aa1ff' : a.state === 'blocked' ? '#ff7a7a' : '#3a4256';
      ctx.fillStyle = screen;
      ctx.fillRect(p.x + 12, p.y - 16, 18, 11);
    }
    drawNameTag(ctx, a, p, atDesk, lay.cellW);
  }

  // speech bubbles last (newest on top), limited so a busy office stays readable
  const bubbles = placed
    .filter(({ a }) => a.bubble && now >= a.bubble.at && now - a.bubble.at < BUBBLE_MS)
    .sort((u, v) => u.a.bubble!.at - v.a.bubble!.at)
    .slice(-MAX_BUBBLES);
  for (const b of bubbles) drawBubble(ctx, b, now, lay);

  ctx.restore();
  currentWorld = null;
  return lay;
}
