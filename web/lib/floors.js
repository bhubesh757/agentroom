// The four floors of the HQ office (CONTRACTS.md §7: signup creates AI Lab, Engineering,
// Business, Command with 6 desks each). Floor ids are 1-based, as in Bhubesh's design.
export const DESKS_PER_FLOOR = 6;

export const FLOORS = [
  { id: 1, code: '01', name: 'AI Lab', descriptor: 'Research & intelligence' },
  { id: 2, code: '02', name: 'Engineering', descriptor: 'Product engineering' },
  { id: 3, code: '03', name: 'Business', descriptor: 'Business & operations' },
  { id: 4, code: '04', name: 'Command', descriptor: 'Leadership suite' },
];

const ALIASES = {
  'ai lab': 1, ailab: 1, lab: 1, research: 1,
  engineering: 2, eng: 2,
  business: 3, operations: 3, ops: 3,
  command: 4, leadership: 4, executive: 4,
};

/** Floor id (1..4) for a core floor name. Unknown names fall back to their position in the office. */
export function floorIdOf(name, officeFloorNames = []) {
  const key = String(name ?? '').trim().toLowerCase();
  if (ALIASES[key]) return ALIASES[key];
  const idx = officeFloorNames.findIndex((n) => String(n).trim().toLowerCase() === key);
  if (idx >= 0) return (idx % FLOORS.length) + 1;
  return 1;
}

export function floorById(id) {
  return FLOORS.find((f) => f.id === id) ?? FLOORS[0];
}

/** Core floor name to send when hiring onto floor `id` (uses the office's own names when present). */
export function floorNameFor(id, officeFloorNames = []) {
  const own = officeFloorNames.find((n) => floorIdOf(n, officeFloorNames) === id);
  return own ?? floorById(id).name;
}
