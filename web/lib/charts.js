// Tiny pure chart helpers for his metric cards (SVG paths, no chart library).

/** Smooth-ish sparkline path for values in a w x h box. Returns {line, fill} SVG path strings. */
export function sparkPath(values, w = 146, h = 29, pad = 2) {
  const v = (values ?? []).map((x) => Number(x) || 0);
  if (!v.length) return { line: '', fill: '' };
  const max = Math.max(1, ...v);
  const step = v.length > 1 ? w / (v.length - 1) : w;
  const pts = v.map((y, i) => [+(i * step).toFixed(2), +(h - pad - (y / max) * (h - pad * 2)).toFixed(2)]);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
  const fill = `${line} L${w} ${h} L0 ${h}Z`;
  return { line, fill };
}

/** Bar heights in percent of the tallest bar (0 stays 0). */
export function barHeights(values) {
  const v = (values ?? []).map((x) => Math.max(0, Number(x) || 0));
  const max = Math.max(0, ...v);
  return v.map((x) => (max ? Math.round((x / max) * 100) : 0));
}

export function pct(part, whole) {
  const p = Number(part) || 0;
  const w = Number(whole) || 0;
  if (w <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((p / w) * 100)));
}
