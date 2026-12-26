// Generates demo/sample-events.json: a contract-valid scenario (CONTRACTS.md §1).
import { writeFileSync } from 'node:fs';
const out = process.argv[2];
let id = 0;
let t = Date.parse('2026-12-25T09:00:00.000Z');
const ev = [];
const A = 'ag_asha', R = 'ag_ravi', M = 'ag_meera';
function e(dt, agent_id, type, data) {
  t += Math.round(dt * 1000);
  ev.push({ id: ++id, tenant_id: 'org_demo', office_id: 'off_1', ts: new Date(t).toISOString(), agent_id, type, data });
}
const st = (dt, a, from, to, reason) => e(dt, a, 'agent.state', { from, to, reason });
const llm = (dt, a, provider, model, tin, tout, cost, ms) => e(dt, a, 'llm.call', { provider, model, tokens_in: tin, tokens_out: tout, cost_usd: cost, latency_ms: ms });

e(0, A, 'agent.hired', { name: 'Asha', role: 'Coder', avatar: 'dev-1', floor: 'Engineering', desk: 0, llm: { provider: 'ollama', model: 'qwen3.5:9b' } });
e(2, R, 'agent.hired', { name: 'Ravi', role: 'Tester', avatar: 'dev-3', floor: 'Engineering', desk: 1, llm: { provider: 'mock', model: 'mock-1' } });
e(2, M, 'agent.hired', { name: 'Meera', role: 'Writer', avatar: 'dev-6', floor: 'Research', desk: 0, llm: { provider: 'openai', model: 'gpt-4o-mini' } });
e(2, M, 'speech', { text: 'Hi team! Ready to write.' });
e(3, null, 'task.created', { task_id: 't_1', title: 'Ship add() with tests and a release note', assignees: [A, R, M] });
e(1, null, 'meeting.started', { meeting_id: 'm_1', topic: 'Kickoff: ship add()', attendees: [A, R, M] });
st(0.2, A, 'idle', 'in_meeting', 'meeting m_1');
st(0.2, R, 'idle', 'in_meeting', 'meeting m_1');
st(0.2, M, 'idle', 'in_meeting', 'meeting m_1');
e(3, A, 'meeting.message', { meeting_id: 'm_1', text: "I'll write add() in hello.py." });
llm(0.1, A, 'ollama', 'qwen3.5:9b', 410, 22, 0, 900);
e(3, R, 'meeting.message', { meeting_id: 'm_1', text: "I'll write the tests and run pytest." });
llm(0.1, R, 'mock', 'mock-1', 380, 9, 0.000027, 40);
e(3, M, 'meeting.message', { meeting_id: 'm_1', text: "I'll draft the release note and email the team." });
llm(0.1, M, 'openai', 'gpt-4o-mini', 402, 14, 0.000069, 620);
llm(2, M, 'openai', 'gpt-4o-mini', 520, 48, 0.000107, 810);
e(1, null, 'meeting.ended', { meeting_id: 'm_1', summary: 'Asha writes add() in hello.py, Ravi tests it with pytest, Meera writes the release note and emails it after approval.' });
st(0.2, A, 'in_meeting', 'idle', 'meeting ended');
st(0.2, R, 'in_meeting', 'idle', 'meeting ended');
st(0.2, M, 'in_meeting', 'idle', 'meeting ended');
// Asha codes
e(2, A, 'task.started', { task_id: 't_1' });
st(0.2, A, 'idle', 'thinking', 'task t_1');
llm(2, A, 'ollama', 'qwen3.5:9b', 650, 60, 0, 1400);
e(0.3, A, 'speech', { text: "I'll write add() first." });
st(0.5, A, 'thinking', 'acting', 'write_file');
e(0.2, A, 'tool.call', { tool: 'write_file', args_preview: 'path=hello.py' });
e(1.5, A, 'tool.result', { tool: 'write_file', ok: true, preview: 'wrote 37 bytes to hello.py' });
st(0.3, A, 'acting', 'thinking', 'next step');
llm(2, A, 'ollama', 'qwen3.5:9b', 720, 30, 0, 1100);
st(0.3, A, 'thinking', 'acting', 'read_file');
e(0.2, A, 'tool.call', { tool: 'read_file', args_preview: 'path=hello.py' });
e(1, A, 'tool.result', { tool: 'read_file', ok: true, preview: 'def add(a, b): return a + b' });
// Ravi tests
e(0.5, R, 'task.started', { task_id: 't_1' });
st(0.2, R, 'idle', 'thinking', 'task t_1');
llm(1.5, R, 'mock', 'mock-1', 600, 25, 0.000338, 35);
st(0.3, R, 'thinking', 'acting', 'run_tests');
e(0.2, R, 'tool.call', { tool: 'run_tests', args_preview: 'python -m pytest -q' });
st(1, A, 'acting', 'idle', 'step done');
e(0.5, A, 'speech', { text: 'add() is done. Coffee time.' });
st(1, A, 'idle', 'on_break', 'idle 60s');
e(2, R, 'tool.result', { tool: 'run_tests', ok: true, preview: '1 passed in 0.02s' });
e(0.3, R, 'speech', { text: 'Tests pass: 1 passed.' });
st(0.5, R, 'acting', 'thinking', 'next step');
llm(1.5, R, 'mock', 'mock-1', 700, 40, 0.00041, 30);
// Ravi wants to email -> needs approval -> denied
e(0.5, R, 'approval.requested', { approval_id: 'ap_2', tool: 'send_email', args_preview: 'to=everyone@example.com subject="Tests passed!!!"' });
st(0.1, R, 'thinking', 'blocked', 'approval ap_2');
// Meera writes, asks approval to send email
e(0.5, M, 'task.started', { task_id: 't_1' });
st(0.2, M, 'idle', 'thinking', 'task t_1');
llm(2, M, 'openai', 'gpt-4o-mini', 900, 220, 0.000267, 1900);
st(0.3, M, 'thinking', 'acting', 'write_file');
e(0.2, M, 'tool.call', { tool: 'write_file', args_preview: 'path=RELEASE.md' });
e(1, M, 'tool.result', { tool: 'write_file', ok: true, preview: 'wrote 412 bytes to RELEASE.md' });
st(0.3, M, 'acting', 'thinking', 'next step');
llm(1.5, M, 'openai', 'gpt-4o-mini', 1100, 60, 0.000201, 1200);
e(0.5, M, 'approval.requested', { approval_id: 'ap_1', tool: 'send_email', args_preview: 'to=team@example.com subject="Release: add()"' });
st(0.1, M, 'thinking', 'blocked', 'approval ap_1');
e(0.4, M, 'speech', { text: 'Waiting for approval to email the team.' });
e(5, null, 'approval.decided', { approval_id: 'ap_2', decision: 'deny', by: 'owner@demo.example' });
st(0.2, R, 'blocked', 'thinking', 'approval denied');
e(0.4, R, 'speech', { text: "Okay, I won't send that email." });
e(4, null, 'approval.decided', { approval_id: 'ap_1', decision: 'approve', by: 'owner@demo.example' });
st(0.2, M, 'blocked', 'acting', 'send_email');
e(0.2, M, 'tool.call', { tool: 'send_email', args_preview: 'to=team@example.com subject="Release: add()"' });
e(1, M, 'tool.result', { tool: 'send_email', ok: true, preview: 'recorded to outbox (not sent in v1)' });
st(0.3, M, 'acting', 'thinking', 'next step');
// Meera hits her cost cap
e(1, M, 'llm.refused', { reason: 'cost_cap', detail: 'spent $0.0006 of $0.0006 today' });
st(0.2, M, 'thinking', 'idle', 'cost cap reached');
e(0.3, M, 'speech', { text: 'I hit my daily budget. Pausing until tomorrow.' });
// Ravi idles, Asha returns
st(1.5, R, 'thinking', 'idle', 'step done');
st(1, A, 'on_break', 'idle', 'break over');
e(1, A, 'task.done', { task_id: 't_1', result: 'add() written, 1 test passing, release note emailed (outbox).' });
e(0.5, A, 'speech', { text: 'Task done. Nice work, team!' });
e(1, A, 'agent.updated', { fields: ['limits'] });
// Ravi is fired
e(2, R, 'agent.state', { from: 'idle', to: 'fired', reason: 'role merged into Coder' });
e(0.1, R, 'agent.fired', { reason: 'role merged into Coder', revoked_connectors: ['github'] });
st(3, M, 'idle', 'on_break', 'idle 60s');
e(1, M, 'speech', { text: 'Tea break.' });
writeFileSync(out, JSON.stringify(ev, null, 1) + '\n');
console.log(`wrote ${ev.length} events, ${(t - Date.parse('2026-12-25T09:00:00.000Z')) / 1000}s`);
