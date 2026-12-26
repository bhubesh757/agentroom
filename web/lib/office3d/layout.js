// Pure floor layout for the 3D office (no Three.js): desk slots, meeting table + seats,
// break lounge, entrance door, glass partitions and the walkable corridor graph.
// Coordinates are Bhubesh's scene units: x across (-8.7..8.7), z depth (-5.6 back .. 5.6 front).

/** 6 desks per floor (core desks 1..6 -> slots 0..5). Back row of 4, two in the front centre. */
export const SLOTS = [
  { x: -5.6, z: -2.6 },
  { x: -2.2, z: -2.6 },
  { x: 2.2, z: -2.6 },
  { x: 5.6, z: -2.6 },
  { x: -1.6, z: 2.1 },
  { x: 1.6, z: 2.1 },
];

export const DESK_W = 1.85;
export const DESK_D = 0.88;
/** Where a robot stands at its desk (his robots stood at the chair, desk.z + .92). */
export const SEAT_OFFSET_Z = 0.92;

export const DOOR = { x: 1.9, z: 5.3 };

/** Glass partitions from his scene, as segments. dividerX(0,z1,z2) and dividerZ(.15,x1,x2). */
export const PARTITIONS = [
  { x1: 0, z1: -5.12, x2: 0, z2: -2.8 },
  { x1: 0, z1: -1.3, x2: 0, z2: 1.18 },
  { x1: 0, z1: 2.65, x2: 0, z2: 5.12 },
  { x1: -8.3, z1: 0.15, x2: -5.1, z2: 0.15 },
  { x1: -2.5, z1: 0.15, x2: 2.9, z2: 0.15 },
  { x1: 5.35, z1: 0.15, x2: 8.25, z2: 0.15 },
];

/** Corridor hubs. Openings: z=.15 wall at x in [-5.1,-2.5] and [2.9,5.35]; x=0 wall at z in [-2.8,-1.3]. */
export const HUBS = {
  BL: { x: -3.8, z: -0.9 },
  XBL: { x: -1.0, z: -1.1 },
  XB: { x: 0, z: -2.05 },
  XBR: { x: 1.0, z: -1.1 },
  BR: { x: 3.8, z: -0.9 },
  OL: { x: -3.8, z: 0.15 },
  OR: { x: 4.1, z: 0.15 },
  FL: { x: -3.4, z: 1.4 },
  FR: { x: 3.6, z: 1.4 },
  FCL: { x: -2.9, z: 3.4 },
  FCR: { x: 2.9, z: 3.4 },
  DOOR: { ...DOOR },
};

export const EDGES = [
  ['BL', 'XBL'], ['XBL', 'XB'], ['XB', 'XBR'], ['XBR', 'BR'],
  ['BL', 'OL'], ['OL', 'FL'], ['BR', 'OR'], ['OR', 'FR'],
  ['FL', 'FCL'], ['FR', 'FCR'], ['FCR', 'DOOR'],
];

function slotHub(slot) {
  return ['BL', 'BL', 'BR', 'BR', 'FCL', 'FCR'][slot];
}

export function seatOfSlot(slot) {
  const s = SLOTS[slot];
  return { x: s.x, z: s.z + SEAT_OFFSET_Z };
}

/** Desk footprint (top + monitor), as an obstacle rectangle. */
export function deskRect(slot) {
  const s = SLOTS[slot];
  return { x0: s.x - DESK_W / 2 - 0.02, x1: s.x + DESK_W / 2 + 0.02, z0: s.z - 0.55, z1: s.z + 0.45 };
}

function ring(cx, cz, rx, rz, n, start = 0) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = start + (i / n) * Math.PI * 2;
    out.push({ x: +(cx + Math.cos(a) * rx).toFixed(3), z: +(cz + Math.sin(a) * rz).toFixed(3), angle: a });
  }
  return out;
}

const TABLES = {
  1: { x: 5.2, z: 2.9, w: 2.6, d: 1.1 },
  2: { x: -5.7, z: 2.75, w: 2.55, d: 1.35 },
  3: { x: 5.3, z: 2.8, w: 2.4, d: 1.3 },
  4: { x: 5.4, z: 2.85, w: 2.9, d: 1.5 },
};

/** Per-floor layout. Floor 2 keeps his conference table on the left, so its lounge sits right. */
export function floorLayout(floorId) {
  const id = [1, 2, 3, 4].includes(floorId) ? floorId : 1;
  const t = TABLES[id];
  const left = id === 2;
  const rx = t.w / 2 + 0.45;
  const rz = t.d / 2 + 0.45;
  // Floor 2: his five chairs (radius 1.72 x 1.02) are the first five seats; one extra stands outside.
  const seats = left
    ? [...ring(t.x, t.z, 1.72, 1.02, 5), { x: t.x + 0.2, z: +(t.z - 1.55).toFixed(3), angle: -Math.PI / 2 }]
    : ring(t.x, t.z, rx, rz, 6);
  const meeting = {
    table: t,
    seats,
    hub: left ? 'FL' : 'FR',
    orbit: { x: t.x, z: t.z, rx: Math.max(rx, 1.72) + 0.42, rz: Math.max(rz, 1.02) + 0.42 },
  };
  const lounge = left
    ? {
        sofa: { x: 5.2, z: 4.0, w: 1.9, d: 0.7 },
        coffee: { x: 8.0, z: 1.6 },
        seats: [
          { x: 4.7, z: 4.6, via: [{ x: 3.6, z: 4.6 }] },
          { x: 5.7, z: 4.6, via: [{ x: 3.6, z: 4.6 }] },
          { x: 7.35, z: 1.6, via: [] },
          { x: 7.35, z: 2.3, via: [] },
        ],
        hub: 'FR',
      }
    : {
        sofa: { x: -5.0, z: 4.0, w: 1.9, d: 0.7 },
        coffee: { x: -8.0, z: 2.3 },
        seats: [
          { x: -5.5, z: 4.6, via: [{ x: -3.7, z: 4.6 }] },
          { x: -4.5, z: 4.6, via: [{ x: -3.7, z: 4.6 }] },
          { x: -7.35, z: 2.3, via: [] },
          { x: -7.35, z: 3.0, via: [] },
        ],
        hub: 'FL',
      };
  const obstacles = SLOTS.map((_, i) => ({ ...deskRect(i), what: `desk ${i + 1}` }));
  obstacles.push({ x0: t.x - t.w / 2, x1: t.x + t.w / 2, z0: t.z - t.d / 2, z1: t.z + t.d / 2, what: 'meeting table' });
  obstacles.push({ x0: lounge.sofa.x - lounge.sofa.w / 2, x1: lounge.sofa.x + lounge.sofa.w / 2, z0: lounge.sofa.z - 0.35, z1: lounge.sofa.z + 0.4, what: 'sofa' });
  if (id === 2) obstacles.push({ x0: 4.42, x1: 6.58, z0: 3.08, z1: 3.22, what: 'board' });
  return { id, slots: SLOTS, meeting, lounge, door: DOOR, partitions: PARTITIONS, obstacles, ceo: id === 4 };
}
