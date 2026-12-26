// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { taskBucket } from '../components/views/tasks.jsx';
import { fetchAllEvents, filterEvents, fmtClock } from '../components/views/logs.jsx';
import { meetingDetail } from '../components/views/meetings.jsx';
import { usageRows } from '../components/views/costs.jsx';
import { mergeAgentEvents, terminalLine } from '../components/views/workspace.jsx';
import { DEFAULT_MODELS, hireBody, inviteLink, validateHire } from '../components/dialogs.jsx';
import { ev, resetIds } from './helpers/fixtures.js';

const form = (over = {}) => ({ name: 'Kavya', role: 'Lawyer', floor: 3, color: 2, provider: 'ollama', model: '', keyId: '', skills: [], tools: ['read_file', 'send_email'], connectors: [], needsApproval: ['send_email', 'gone_tool'], cap: '0.5', ...over });

describe('hire form helpers', () => {
  it('validateHire checks name, role, provider, key and cap', () => {
    const allowed = ['ollama', 'mock'];
    expect(validateHire(form(), allowed)).toBe('');
    expect(validateHire(form({ name: ' ' }), allowed)).toMatch(/name/);
    expect(validateHire(form({ role: '' }), allowed)).toMatch(/role/);
    expect(validateHire(form({ provider: 'openai' }), allowed)).toMatch(/plan/);
    expect(validateHire(form({ provider: 'openai' }), [...allowed, 'openai'])).toMatch(/key/);
    expect(validateHire(form({ cap: '-1' }), allowed)).toMatch(/cap/);
  });
  it('hireBody builds the §5 hire request (default model, floor name, approvals subset of tools)', () => {
    expect(hireBody(form(), ['AI Lab', 'Business', 'Command', 'Engineering'])).toEqual({
      name: 'Kavya', role: 'Lawyer', avatar: 'bot-2', floor: 'Business', llm: { provider: 'ollama', model: DEFAULT_MODELS.ollama },
      skills: [], tools: ['read_file', 'send_email'], connectors: [], limits: { max_cost_usd_per_day: 0.5, needs_approval_for: ['send_email'] },
    });
    expect(hireBody(form({ provider: 'openai', keyId: 'key_1', model: 'gpt-4o' }), []).llm).toEqual({ provider: 'openai', model: 'gpt-4o', key_id: 'key_1' });
  });
  it('inviteLink points at the signup page under /app', () => {
    expect(inviteLink('A B', 'http://127.0.0.1:8400')).toBe('http://127.0.0.1:8400/app/signup/?invite=A%20B');
    expect(inviteLink('C', '', 'a+b@x.io')).toBe('/app/signup/?invite=C&email=a%2Bb%40x.io');
  });
});

describe('view data helpers', () => {
  it('taskBucket groups core statuses', () => {
    expect(['queued', 'meeting', 'running', 'started', 'done', 'failed', 'weird'].map(taskBucket)).toEqual(['queued', 'queued', 'running', 'running', 'done', 'failed', 'queued']);
  });
  it('filterEvents by group, agent and text', () => {
    resetIds(1);
    const evs = [ev('tool.call', 'a', { tool: 'write_file' }), ev('llm.call', 'a', {}), ev('tool.call', 'b', { tool: 'search' })];
    expect(filterEvents(evs, { group: 'tools' })).toHaveLength(2);
    expect(filterEvents(evs, { group: 'tools', agentId: 'b' })).toHaveLength(1);
    expect(filterEvents(evs, { text: 'WRITE' })).toHaveLength(1);
    expect(filterEvents(evs)).toHaveLength(3);
  });
  it('fmtClock formats replay time', () => {
    expect(fmtClock(0)).toBe('00:00');
    expect(fmtClock(83_400)).toBe('01:23');
  });
  it('fetchAllEvents pages through the log', async () => {
    const pages = [[{ id: 1 }, { id: 2 }], [{ id: 3 }, { id: 4 }], [{ id: 5 }]];
    const api = { events: vi.fn(async () => pages.shift() ?? []) };
    expect((await fetchAllEvents(api, { pageSize: 2 })).map((e) => e.id)).toEqual([1, 2, 3, 4, 5]);
    expect(api.events.mock.calls.map((c) => c[0])).toEqual([0, 2, 4]);
  });
  it('meetingDetail prefers the ended event’s transcript and action items', () => {
    resetIds(1);
    const evs = [ev('meeting.message', 'a', { meeting_id: 'm', text: 'hi' }), ev('meeting.ended', null, { meeting_id: 'm', summary: 'S', transcript: [{ agent_id: 'a', text: 'full' }], action_items: [{ agent_id: 'a', text: 'do it' }] })];
    expect(meetingDetail('m', evs, null)).toEqual({ transcript: [{ agent_id: 'a', text: 'full' }], summary: 'S', actionItems: [{ agent_id: 'a', text: 'do it' }], ended: true });
    expect(meetingDetail('m', evs.slice(0, 1), null)).toMatchObject({ transcript: [{ agent_id: 'a', text: 'hi' }], ended: false, actionItems: [] });
  });
  it('usageRows joins caps and sorts by spend', () => {
    const rows = usageRows({ agents: [{ agent_id: 'a', spent_usd: 0.1, tokens_in: 1, tokens_out: 1, calls: 1 }, { agent_id: 'b', spent_usd: 0.9, tokens_in: 0, tokens_out: 0, calls: 2 }] }, [{ id: 'b', name: 'B', limits: { max_cost_usd_per_day: 1 } }]);
    expect(rows.map((r) => [r.agent_id, r.pct, r.name])).toEqual([['b', 90, 'B'], ['a', 0, 'Former agent']]);
  });
  it('terminal lines and per-agent event merge', () => {
    resetIds(1);
    const a = ev('tool.call', 'x', { tool: 'run_tests', args_preview: {} });
    const b = ev('tool.result', 'x', { tool: 'run_tests', ok: false, preview: '1 failed' });
    const c = ev('tool.call', 'y', { tool: 'search' });
    expect(terminalLine(a)).toEqual({ kind: 'call', text: '$ run_tests({})' });
    expect(terminalLine(b)).toEqual({ kind: 'err', text: '✗ run_tests: 1 failed' });
    expect(terminalLine(ev('llm.call', 'x', { provider: 'mock', model: 'm', tokens_in: 3, tokens_out: 4, cost_usd: 0, latency_ms: 12 })).text).toBe('◆ mock/m 3→4 tok · $0.00 · 12 ms');
    expect(terminalLine(ev('meeting.started', null, {}))).toBeNull();
    expect(mergeAgentEvents([b, a], [a, c], 'x').map((e) => e.id)).toEqual([a.id, b.id]);
  });
});
