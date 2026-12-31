import { describe, expect, it } from 'vitest';
import { createMissionWorld, layoutSteps } from '../lib/office3d/mission3d.js';
import { inlinePreview } from '../lib/mission-files.js';
import { validateHire } from '../components/dialogs.jsx';

const mission = (statuses) => ({
  id: 'ms_1',
  steps: statuses.map((status, i) => ({ title: `s${i}`, agent_id: 'a', status, depends_on: i ? [i - 1] : [] })),
});

describe('mission board', () => {
  it('lays steps out by dependency depth', () => {
    const pos = layoutSteps([{ depends_on: [] }, { depends_on: [] }, { depends_on: [0, 1] }]);
    expect(pos[0].x).toBe(pos[1].x);
    expect(pos[2].x).toBeGreaterThan(pos[0].x);
    expect(pos[0].z).not.toBe(pos[1].z);
  });
  it('tracks step status and builds the tower, without WebGL', () => {
    const w = createMissionWorld({ document: null });
    w.sync(mission(['done', 'running', 'waiting']), { a: { first: 'Asha', color: '#fff' } });
    w.tick(0.1);
    expect(w.state()).toEqual({ nodes: ['done', 'running', 'waiting'], links: 3, built: 1 });
    w.sync(mission(['done', 'done', 'done']), {});
    expect(w.state().built).toBe(3);
    w.dispose();
  });
});

describe('preview and gemini hire', () => {
  it('inlines sibling css and js only', () => {
    const out = inlinePreview('<link rel="stylesheet" href="./s.css"><script src="a.js"></script><script src="https://x/y.js"></script>',
      { 's.css': 'b{}', 'a.js': 'go("</script>")' });
    expect(out).toContain('<style>\nb{}\n</style>');
    expect(out).toContain('go("<\\/script>")');
    expect(out).toContain('src="https://x/y.js"');
  });
  it('needs a key for gemini unless the server has one', () => {
    const f = { name: 'A', role: 'B', provider: 'gemini', keyId: '', cap: '1' };
    expect(validateHire(f, ['gemini'])).toMatch(/key/);
    expect(validateHire(f, ['gemini'], ['gemini'])).toBe('');
  });
});
