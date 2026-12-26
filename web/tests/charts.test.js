import { describe, expect, it } from 'vitest';
import { barHeights, pct, sparkPath } from '../lib/charts.js';

describe('chart helpers', () => {
  it('sparkPath spans the box and closes the fill', () => {
    const { line, fill } = sparkPath([0, 2, 1], 100, 20, 0);
    expect(line).toBe('M0 20 L50 0 L100 10');
    expect(fill).toBe('M0 20 L50 0 L100 10 L100 20 L0 20Z');
    expect(sparkPath([])).toEqual({ line: '', fill: '' });
  });
  it('sparkPath with all zeros stays on the baseline', () => {
    expect(sparkPath([0, 0], 10, 10, 0).line).toBe('M0 10 L10 10');
  });
  it('barHeights are percentages of the tallest', () => {
    expect(barHeights([0, 5, 10])).toEqual([0, 50, 100]);
    expect(barHeights([0, 0])).toEqual([0, 0]);
  });
  it('pct clamps and handles zero', () => {
    expect(pct(1, 4)).toBe(25);
    expect(pct(9, 4)).toBe(100);
    expect(pct(1, 0)).toBe(0);
  });
});
