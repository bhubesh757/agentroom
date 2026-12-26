import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyWorld, reduce, replay } from '../lib/office/reducer';
import { agentPosition, isGone, layout, measure, paint, NARROW_W, SCENE_W } from '../lib/office/painter';
import { buildTimeline, indexAt, normalizeEvents } from '../lib/office/timeline';
import type { AREvent } from '../lib/types';

const events: AREvent[] = normalizeEvents(JSON.parse(readFileSync(join(__dirname, 'sample-events.json'), 'utf8')));

/** Minimal 2D context: records calls, measures text at 6px per char. */
function fakeCtx() {
  const calls: string[] = [];
  const target: Record<string, unknown> = {
    measureText: (t: string) => ({ width: t.length * 6 }),
  };
  return {
    calls,
    ctx: new Proxy(target, {
      get(t, k: string) {
        if (k in t) return t[k];
        return (...args: unknown[]) => {
          calls.push(k);
          if (k === 'fillText') calls.push(`text:${args[0]}`);
        };
      },
      set(t, k: string, v) {
        t[k] = v;
        return true;
      },
    }) as unknown as CanvasRenderingContext2D,
  };
}

describe('painter', () => {
  it('paints every moment of the sample replay, wide and narrow, without throwing', () => {
    const tl = buildTimeline(events);
    for (let t = 0; t <= tl.at(-1)! + 4000; t += 250) {
      const w = replay(events, tl, indexAt(tl, t) + 1);
      for (const narrow of [false, true]) {
        const { ctx } = fakeCtx();
        const lay = paint(ctx, w, t, { narrow });
        expect(lay.width).toBe(narrow ? NARROW_W : SCENE_W);
      }
    }
  });

  it('draws names, the needs-approval tag and speech bubbles', () => {
    const tl = buildTimeline(events);
    const i = events.findIndex((e) => e.type === 'speech' && e.data.text.startsWith('Waiting for approval'));
    const w = replay(events, tl, i + 1);
    const { ctx, calls } = fakeCtx();
    paint(ctx, w, tl[i] + 1000);
    expect(calls).toContain('text:Meera');
    expect(calls).toContain('text:needs approval');
    expect(calls.some((c) => c.startsWith('text:Waiting for approval'))).toBe(true);
  });

  it('gives 15 agents their own desks and grows the floor by rows', () => {
    let w = emptyWorld();
    for (let i = 0; i < 15; i++)
      w = reduce(w, { id: i + 1, tenant_id: 't', office_id: 'o', ts: '2026-12-25T00:00:00Z', agent_id: `ag_${i}`, type: 'agent.hired', data: { name: `Agent ${i}`, role: 'r', avatar: 'dev-2', floor: 'Main', desk: i % 3 === 0 ? 0 : null, llm: {} } }, 0);
    const lay = layout(w, 10000);
    const desks = Object.values(lay.deskOf).map((d) => d.desk);
    expect(new Set(desks).size).toBe(15);
    expect(lay.floors[0].desks.length).toBe(15);
    expect(measure(w, 10000, { narrow: true }).height).toBeGreaterThan(measure(emptyWorld(), 0, { narrow: true }).height);
  });

  it('walks agents between spots and removes fired agents after they leave', () => {
    const tl = buildTimeline(events);
    const i = events.findIndex((e) => e.type === 'agent.state' && e.data.to === 'on_break');
    const w = replay(events, tl, i + 1);
    const lay = layout(w, tl[i]);
    const asha = w.agents.ag_asha;
    expect(agentPosition(lay, asha, tl[i] + 100).walking).toBe(true);
    expect(agentPosition(lay, asha, tl[i] + 10000).walking).toBe(false);
    const end = replay(events, tl);
    const ravi = end.agents.ag_ravi;
    expect(isGone(ravi, ravi.firedAt! + 100, layout(end, ravi.firedAt!))).toBe(false);
    expect(isGone(ravi, ravi.firedAt! + 10000, layout(end, ravi.firedAt!))).toBe(true);
    expect(layout(end, ravi.firedAt! + 10000).deskOf.ag_ravi).toBeUndefined();
  });

  it('timeline shortens long gaps and indexAt finds the last due event', () => {
    const ev = (id: number, ts: string) => ({ id, tenant_id: 't', office_id: 'o', ts, agent_id: null, type: 'speech', data: {} });
    const tl = buildTimeline([ev(1, '2026-12-25T00:00:00Z'), ev(2, '2026-12-25T00:00:01Z'), ev(3, '2026-12-25T05:00:00Z')]);
    expect(tl).toEqual([0, 1000, 5000]);
    expect(indexAt(tl, 999)).toBe(0);
    expect(indexAt(tl, 1000)).toBe(1);
    expect(indexAt(tl, -1)).toBe(-1);
    expect(normalizeEvents({ events: [ev(2, 'x'), ev(1, 'y'), ev(1, 'y'), { nope: true }] }).map((e) => e.id)).toEqual([1, 2]);
  });
});

describe('timeline spreads bursts from a real runtime', () => {
  it('gives state changes enough replay time to walk, even when emitted 1 ms apart', () => {
    const base = Date.parse('2026-12-25T10:00:00.000Z');
    const ev = (id: number, type: string, ms: number) => ({ id, tenant_id: 't', office_id: 'o', agent_id: 'a', ts: new Date(base + ms).toISOString(), type, data: {} });
    const tl = buildTimeline([ev(1, 'agent.state', 0), ev(2, 'agent.state', 1), ev(3, 'llm.call', 2), ev(4, 'speech', 3)]);
    expect(tl[1] - tl[0]).toBeGreaterThanOrEqual(1200);
    expect(tl[2] - tl[1]).toBeGreaterThanOrEqual(150);
    expect(tl[3] - tl[2]).toBeGreaterThanOrEqual(800);
  });
});
