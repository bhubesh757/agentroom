// @vitest-environment jsdom
// Component tests with @testing-library/react. The WebGL scene is mocked (jsdom has no WebGL);
// everything else is the real app against a fake core API.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AgentRoomApp from '../components/app.jsx';
import AuthForm from '../components/auth-form.jsx';
import { createDemoStore, createLiveStore } from '../lib/store.js';
import { ApiError, getToken, setToken } from '../lib/api';
import { ev, fakeApi, fakeFeedFactory, resetIds } from './helpers/fixtures.js';

vi.mock('next/dynamic', () => ({
  default: () => function OfficeSceneStub(props) {
    return (
      <div data-testid="office-scene">
        <span>{props.agents.filter((a) => a.floor === props.floor).length} robots on floor {props.floor}</span>
        {props.onHire && <button onClick={() => props.onHire(props.floor, 3)}>scene hire</button>}
        {props.onApproval && <button onClick={() => props.onApproval('ag_1')}>scene approval</button>}
      </div>
    );
  },
}));

async function renderApp(api = fakeApi(), { view = 'office', history = [] } = {}) {
  const store = createLiveStore({ api, createFeed: fakeFeedFactory(history) });
  const user = userEvent.setup();
  render(<AgentRoomApp store={store} initialView={view} />);
  await screen.findByText('Nova Labs', { selector: '.workspace-copy b' });
  return { store, api, user };
}

beforeEach(() => { window.location.hash = ''; window.history.replaceState(null, '', '/app/'); });
afterEach(() => { cleanup(); setToken(null); });

describe('login and signup', () => {
  it('signs in, stores the token and hands over', async () => {
    const api = fakeApi({ methods: { login: vi.fn(async () => ({ token: 'jwt-1', user: {}, org: {} })) } });
    const onSignedIn = vi.fn();
    const user = userEvent.setup();
    render(<AuthForm mode="login" api={api} onSignedIn={onSignedIn} />);
    await user.type(screen.getByLabelText('Email'), 'b@example.com');
    await user.type(screen.getByLabelText('Password'), 'password123');
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    expect(api.login).toHaveBeenCalledWith({ email: 'b@example.com', password: 'password123' });
    expect(getToken()).toBe('jwt-1');
    expect(onSignedIn).toHaveBeenCalled();
  });
  it('shows the core’s message on a wrong password', async () => {
    const api = fakeApi({ methods: { login: vi.fn(async () => { throw new ApiError(401, 'wrong email or password'); }) } });
    const user = userEvent.setup();
    render(<AuthForm mode="login" api={api} />);
    await user.type(screen.getByLabelText('Email'), 'b@example.com');
    await user.type(screen.getByLabelText('Password'), 'password123');
    await user.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('wrong email or password');
    expect(getToken()).toBeNull();
  });
  it('signup with ?invite= prefills the code, hides the company name and sends invite_code', async () => {
    window.history.replaceState(null, '', '/app/signup/?invite=INV-9&email=new%40example.com');
    const api = fakeApi({ methods: { signup: vi.fn(async () => ({ token: 'jwt-2', user: {}, org: {} })) } });
    const user = userEvent.setup();
    render(<AuthForm mode="signup" api={api} onSignedIn={() => {}} />);
    expect(await screen.findByDisplayValue('INV-9')).toBeTruthy();
    expect(screen.queryByLabelText('Company name')).toBeNull();
    expect(screen.getByLabelText('Email')).toHaveValue('new@example.com');
    await user.type(screen.getByLabelText('Password'), 'longenough');
    await user.click(screen.getByRole('button', { name: /create my office/i }));
    expect(api.signup).toHaveBeenCalledWith({ email: 'new@example.com', password: 'longenough', org_name: 'Invited', invite_code: 'INV-9' });
  });
  it('signup checks the form before calling the core', async () => {
    const api = fakeApi({ methods: { signup: vi.fn() } });
    const user = userEvent.setup();
    render(<AuthForm mode="signup" api={api} />);
    await user.type(screen.getByLabelText('Company name'), 'Nova');
    await user.type(screen.getByLabelText('Email'), 'a@b.co');
    await user.type(screen.getByLabelText('Password'), 'short');
    await user.click(screen.getByRole('button', { name: /create my office/i }));
    expect(screen.getByRole('alert')).toHaveTextContent('at least 8');
    expect(api.signup).not.toHaveBeenCalled();
  });
});

describe('shell and navigation', () => {
  it('shows the org name and the signed-in email, not hard-coded names', async () => {
    await renderApp();
    expect(screen.getAllByText('bhubesh@example.com').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Northstar/)).toBeNull();
    expect(screen.queryByText(/Bhubeesh/)).toBeNull();
    expect(screen.queryByText(/SAN FRANCISCO/)).toBeNull();
  });
  it('every item of the spec navigation opens its view', async () => {
    const { user } = await renderApp();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const expectations = [
      ['Command center', 'Your company,'], ['AI employees', 'Your team,'], ['Tasks', 'Work,'], ['Meetings', 'Meetings,'], ['Workflows', 'How work flows,'],
      ['MCP tools', 'Tools,'], ['Connectors', 'Connectors,'], ['Agent memory', 'What the team'], ['Costs & usage', 'Spend,'], ['Logs & replay', 'Every event,'],
      ['Settings', 'Workspace,'], ['Virtual office', 'The office,'],
    ];
    for (const [item, heading] of expectations) {
      await user.click(within(nav).getByRole('button', { name: new RegExp(`^${item.replace('&', '&')}`) }));
      expect(await screen.findByRole('heading', { level: 1, name: new RegExp(heading) })).toBeTruthy();
    }
  });
  it('Virtual office lists floors with agent counts and switches floors', async () => {
    const { user } = await renderApp();
    expect(screen.getByText('1 robots on floor 2')).toBeTruthy();
    const floors = document.querySelector('.nav-floors');
    await user.click(within(floors).getByRole('button', { name: /AI Lab/ }));
    expect(screen.getByText('1 robots on floor 1')).toBeTruthy();
  });
  it('Command center shows the real overview numbers', async () => {
    await renderApp(fakeApi(), { view: 'command' });
    const team = screen.getByLabelText('TEAM ONLINE');
    expect(team).toHaveTextContent('01 / 02');
    expect(screen.getByLabelText('AI SPEND TODAY')).toHaveTextContent('$0.42');
    expect(screen.getByLabelText('AI SPEND TODAY')).toHaveTextContent('$2.00');
    expect(screen.getByLabelText('COMPLETED TODAY')).toHaveTextContent('3');
    expect(screen.getByLabelText('SYSTEM HEALTH')).toHaveTextContent('relay');
  });
  it('empty company shows a proper empty state', async () => {
    const api = fakeApi({ agents: [], approvals: [], tasks: [], usage: { agents: [] } });
    await renderApp(api, { view: 'employees' });
    expect(screen.getByText('No AI employees yet')).toBeTruthy();
  });
});

describe('hiring, editing and firing', () => {
  it('hire dialog validates, then POSTs the contract body', async () => {
    const { user, api } = await renderApp(fakeApi(), { view: 'employees' });
    await user.click(screen.getByRole('button', { name: /hire an agent/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Hire an AI employee' });
    await user.click(within(dialog).getByRole('button', { name: /^hire/i }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('name');
    await user.type(within(dialog).getByLabelText('Name'), 'Kavya');
    await user.type(within(dialog).getByLabelText('Role'), 'Lawyer');
    await user.selectOptions(within(dialog).getByLabelText('Floor'), '3');
    await user.click(within(dialog).getByRole('radio', { name: 'Colour 5' }));
    await user.clear(within(dialog).getByLabelText('Daily cost cap (USD)'));
    await user.type(within(dialog).getByLabelText('Daily cost cap (USD)'), '0.5');
    await within(dialog).findByText('send_email');
    await user.click(within(within(dialog).getByRole('group', { name: 'Tools' })).getByText('send_email'));
    await user.click(within(within(dialog).getByRole('group', { name: 'Needs approval' })).getByText('send_email'));
    await user.click(within(dialog).getByRole('button', { name: /^hire/i }));
    expect(api.hire).toHaveBeenCalledWith({
      name: 'Kavya', role: 'Lawyer', avatar: 'bot-4', floor: 'Business',
      llm: { provider: 'ollama', model: 'qwen3.5:9b' }, skills: [], tools: ['list_files', 'read_file', 'write_file', 'send_email'], connectors: [],
      limits: { max_cost_usd_per_day: 0.5, needs_approval_for: ['send_email'] },
    });
  });
  it('clicking “+ Hire” on an empty desk opens the dialog for that desk', async () => {
    const { user } = await renderApp();
    await user.click(screen.getByRole('button', { name: 'scene hire' }));
    expect(await screen.findByText(/desk 4/)).toBeTruthy();
  });
  it('a plan limit (402) shows inline and as a toast', async () => {
    const api = fakeApi({ methods: { hire: vi.fn(async () => { throw new ApiError(402, 'The solo plan allows 3 agents'); }) } });
    const { user } = await renderApp(api, { view: 'employees' });
    await user.click(screen.getByRole('button', { name: /hire an agent/i }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Extra');
    await user.type(within(dialog).getByLabelText('Role'), 'Coder');
    await user.click(within(dialog).getByRole('button', { name: /^hire/i }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('solo plan allows 3 agents');
    expect(document.querySelector('.toast-stack')).toHaveTextContent('Settings → Plan');
  });
  it('edit sends a PATCH with the new model', async () => {
    const { user, api } = await renderApp(fakeApi(), { view: 'employees' });
    await user.click(screen.getByRole('button', { name: 'Edit Ravi' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Model'), 'llama3');
    await user.click(within(dialog).getByRole('button', { name: /save changes/i }));
    expect(api.updateAgent).toHaveBeenCalledWith('ag_2', expect.objectContaining({ llm: { provider: 'mock', model: 'mock-1llama3' } }));
  });
  it('fire asks for confirmation, then calls the core', async () => {
    const { user, api } = await renderApp(fakeApi(), { view: 'employees' });
    await user.click(screen.getByRole('button', { name: 'Fire Ravi' }));
    const dialog = await screen.findByRole('dialog', { name: 'Fire Ravi?' });
    expect(api.fire).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: /yes, fire ravi/i }));
    expect(api.fire).toHaveBeenCalledWith('ag_2', 'fired by user');
  });
  it('members cannot fire (button disabled)', async () => {
    const api = fakeApi();
    api.state.me = { ...api.state.me, user: { ...api.state.me.user, role: 'member' } };
    await renderApp(api, { view: 'employees' });
    expect(screen.getByRole('button', { name: 'Fire Ravi' })).toBeDisabled();
  });
});

describe('tasks, approvals, meetings, invites', () => {
  it('“Assign a task” with a second assignee creates a 2-person task', async () => {
    const { user, api } = await renderApp();
    await user.click(screen.getByRole('button', { name: /assign a task/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Assign a task' });
    await user.type(within(dialog).getByLabelText('Task brief'), 'Plan the release');
    await user.selectOptions(within(dialog).getByLabelText(/second assignee/i), 'ag_2');
    await user.click(within(dialog).getByRole('button', { name: /create task/i }));
    expect(api.createTask).toHaveBeenCalledWith({ title: 'Plan the release', description: '', assignees: ['ag_1', 'ag_2'] });
  });
  it('approval inbox Approve and Deny call POST /api/approvals/{id}', async () => {
    const { user, api } = await renderApp();
    const row = screen.getByTestId('approval-row');
    expect(row).toHaveTextContent('send_email');
    await user.click(within(row).getByRole('button', { name: 'Approve' }));
    expect(api.decide).toHaveBeenCalledWith('ap_1', 'approve');
    await user.click(within(screen.getByTestId('approval-row')).getByRole('button', { name: 'Deny' }));
    expect(api.decide).toHaveBeenCalledWith('ap_1', 'deny');
  });
  it('the robot’s “Needs approval” label opens the approval card', async () => {
    const { user, api } = await renderApp();
    await user.click(screen.getByRole('button', { name: 'scene approval' }));
    const dialog = await screen.findByRole('dialog', { name: /needs your approval/ });
    await user.click(within(dialog).getByRole('button', { name: 'Always' }));
    expect(api.decide).toHaveBeenCalledWith('ap_1', 'approve_remember');
  });
  it('start a meeting with “create tasks from action items”', async () => {
    const { user, api } = await renderApp(fakeApi(), { view: 'meetings' });
    expect(screen.getByText('No meetings yet')).toBeTruthy();
    const form = screen.getByRole('form', { name: 'Start a meeting' });
    await user.type(within(form).getByLabelText('Topic'), 'Release plan');
    await user.click(within(form).getByText('Priya Shah'));
    await user.click(within(form).getByText('Ravi'));
    await user.click(within(form).getByRole('button', { name: /start meeting/i }));
    expect(api.startMeeting).toHaveBeenCalledWith({ topic: 'Release plan', attendees: ['ag_1', 'ag_2'], create_tasks: true });
  });
  it('meeting detail shows transcript, summary and action items from events', async () => {
    resetIds(300);
    const api = fakeApi({ meetings: [{ id: 'm1', topic: 'Kickoff', attendees: ['ag_1', 'ag_2'], status: 'done', summary: 'Summary: ship it' }] });
    api.state.events = [
      ev('meeting.message', 'ag_1', { meeting_id: 'm1', text: 'I will write the code.' }),
      ev('meeting.ended', null, { meeting_id: 'm1', summary: 'Summary: ship it', action_items: [{ agent_id: 'ag_2', text: 'Review the code' }] }),
    ];
    await renderApp(api, { view: 'meetings' });
    expect(await screen.findByText('I will write the code.')).toBeTruthy();
    expect(screen.getByText('Summary: ship it')).toBeTruthy();
    expect(await screen.findByText('Review the code')).toBeTruthy();
  });
  it('invite teammate creates a real invite link', async () => {
    const { user, api } = await renderApp();
    await user.click(screen.getByRole('button', { name: /invite teammate/i }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Invite by email'), 'mate@example.com');
    await user.click(within(dialog).getByRole('button', { name: /create invite/i }));
    expect(api.invite).toHaveBeenCalledWith('mate@example.com');
    expect(await within(dialog).findByLabelText('Invite link')).toHaveValue('http://localhost:3000/app/signup/?invite=INV-123&email=mate%40example.com');
    expect(within(dialog).getByLabelText('Invite code')).toHaveValue('INV-123');
  });
  it('a new task in the Tasks view needs a title and an assignee', async () => {
    const { user, api } = await renderApp(fakeApi(), { view: 'tasks' });
    const form = screen.getByRole('form', { name: 'New task' });
    await user.click(within(form).getByRole('button', { name: /create task/i }));
    expect(within(form).getByRole('alert')).toHaveTextContent('title');
    await user.type(within(form).getByLabelText('Title'), 'Write tests');
    await user.click(within(form).getByText('Ravi'));
    await user.click(within(form).getByRole('button', { name: /create task/i }));
    expect(api.createTask).toHaveBeenCalledWith({ title: 'Write tests', description: '', assignees: ['ag_2'] });
  });
  it('connectors are plan-gated on Solo', async () => {
    await renderApp(fakeApi(), { view: 'connectors' });
    expect(await screen.findByText('Connectors need the Pro or Team plan')).toBeTruthy();
  });
});

describe('logs, replay and the workspace drawer', () => {
  it('replay loads the log, drives controls and returns to live', async () => {
    resetIds(1);
    const api = fakeApi();
    api.state.events = [ev('agent.hired', 'ag_1', { name: 'Priya Shah', role: 'Coder', floor: 'Engineering', desk: 1 }), ev('task.done', 'ag_1', { task_id: 't1' })];
    const { user } = await renderApp(api, { view: 'logs' });
    await user.click(screen.getByRole('button', { name: /replay the log/i }));
    const bar = await screen.findByLabelText('Replay controls');
    expect(bar).toHaveTextContent('/2 events');
    await user.click(within(bar).getByRole('button', { name: '16x' }));
    expect(within(bar).getByRole('button', { name: '16x' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(bar).getByRole('button', { name: /pause|play/i }));
    expect(screen.getAllByText('REPLAY').length).toBeGreaterThan(0);
    await user.click(within(bar).getByRole('button', { name: /live/i }));
    expect(screen.queryByLabelText('Replay controls')).toBeNull();
  });
  it('event stream filters by type', async () => {
    resetIds(1);
    const history = [ev('agent.hired', 'ag_1', { name: 'Priya Shah' }), ev('tool.call', 'ag_1', { tool: 'write_file' }), ev('llm.call', 'ag_1', { provider: 'mock' })];
    const { user } = await renderApp(fakeApi(), { view: 'logs', history });
    const table = await screen.findByRole('table', { name: 'Events' });
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    await user.click(screen.getByRole('button', { name: 'tools' }));
    expect(within(screen.getByRole('table', { name: 'Events' })).getAllByRole('row')).toHaveLength(2);
  });
  it('workspace drawer shows the live terminal and files', async () => {
    resetIds(1);
    const api = fakeApi();
    api.state.events = [ev('tool.call', 'ag_1', { tool: 'write_file', args_preview: { path: 'hello.py' } }), ev('tool.result', 'ag_1', { tool: 'write_file', ok: true, preview: 'wrote 40 bytes' })];
    const { user } = await renderApp(api, { view: 'employees' });
    await user.click(screen.getAllByRole('button', { name: 'Workspace' })[0]);
    const drawer = await screen.findByRole('dialog', { name: 'Priya Shah workspace' });
    expect(await within(drawer).findByText(/\$ write_file\(/)).toBeTruthy();
    expect(within(drawer).getByText(/wrote 40 bytes/)).toBeTruthy();
    await user.click(within(drawer).getByRole('tab', { name: 'Files' }));
    await user.click(await within(drawer).findByRole('button', { name: /hello\.py/ }));
    expect(await within(drawer).findByLabelText('File content')).toHaveTextContent('def add(a, b):');
  });
});

describe('offline demo mode', () => {
  it('renders from a replayed log with no write buttons', async () => {
    resetIds(1);
    const store = createDemoStore([ev('agent.hired', 'a1', { name: 'Priya', role: 'Coder', floor: 'Engineering', desk: 1 })], { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} });
    render(<AgentRoomApp store={store} demo />);
    expect(await screen.findByText('AgentRoom demo', { selector: '.workspace-copy b' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /assign a task/i })).toBeNull();
    expect(screen.getAllByText('DEMO REPLAY').length).toBeGreaterThan(0);
  });
});
