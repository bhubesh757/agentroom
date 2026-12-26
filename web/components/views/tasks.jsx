'use client';

import { useState } from 'react';
import { ListTodo, Plus } from 'lucide-react';
import { useApp } from '../context.js';
import { AgentAvatar, EmptyState, InlineError, PageHeading, Panel, timeAgo } from '../ui.jsx';
import { errorText } from '@/lib/api';

export const TASK_FILTERS = ['all', 'queued', 'running', 'done', 'failed'];

/** Group core statuses into the filter buckets. Pure. */
export function taskBucket(status) {
  if (status === 'queued' || status === 'created' || status === 'meeting') return 'queued';
  if (status === 'running' || status === 'started') return 'running';
  if (status === 'done') return 'done';
  if (status === 'failed') return 'failed';
  return 'queued';
}

export function NewTaskForm({ onDone }) {
  const { agents, store, notify, demo } = useApp();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assignees, setAssignees] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    if (!title.trim()) { setError('Give the task a title.'); return; }
    if (!assignees.length) { setError('Pick at least one assignee.'); return; }
    setBusy(true); setError('');
    try {
      await store.createTask({ title: title.trim(), description: description.trim(), assignees });
      notify(assignees.length > 1 ? 'Task created: kickoff meeting first' : 'Task created');
      setTitle(''); setDescription(''); setAssignees([]);
      onDone?.();
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return (
    <form className="stack-form" onSubmit={submit} aria-label="New task">
      <label htmlFor="nt-title">Title</label>
      <input id="nt-title" className="field" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Write a hello world script" />
      <label htmlFor="nt-desc">Description</label>
      <textarea id="nt-desc" className="field" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
      <label>Assignees</label>
      <div className="check-grid">{agents.map((a) => <label key={a.id} className={`check-chip ${assignees.includes(a.id) ? 'on' : ''}`}><input type="checkbox" checked={assignees.includes(a.id)} onChange={(e) => setAssignees(e.target.checked ? [...assignees, a.id] : assignees.filter((x) => x !== a.id))} />{a.name}</label>)}</div>
      {assignees.length > 1 && <p className="panel-note">With 2 or more assignees they hold a kickoff meeting first, then each does their part.</p>}
      <InlineError text={error} />
      <button className="button primary-button" type="submit" disabled={busy || demo || !agents.length}><Plus size={13} /> {busy ? 'Creating…' : 'Create task'}</button>
    </form>
  );
}

export function Tasks() {
  const { st, agents, now, search } = useApp();
  const [filter, setFilter] = useState('all');
  const tasks = st.tasks.slice().reverse().filter((t) => (filter === 'all' || taskBucket(t.status) === filter) && t.title.toLowerCase().includes(search.toLowerCase()));
  const count = (f) => st.tasks.filter((t) => f === 'all' || taskBucket(t.status) === f).length;
  return (
    <>
      <PageHeading eyebrow="AGENTROOM / TASKS" title="Work," accent="in flight." text="Every task, who has it, and how it ended. Assign new work on the right." />
      <section className="work-grid">
        <Panel eyebrow="ALL TASKS" title={`${st.tasks.length} task${st.tasks.length === 1 ? '' : 's'}`}>
          <div className="filter-row">{TASK_FILTERS.map((f) => <button key={f} className={`filter-chip ${filter === f ? 'on' : ''}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f} <em>{count(f)}</em></button>)}</div>
          {tasks.length === 0 ? <EmptyState icon={ListTodo} title={st.tasks.length ? 'No tasks match' : 'No tasks yet'} text={st.tasks.length ? 'Try another filter.' : 'Create one and watch the assignee walk to their desk.'} /> : (
            <table className="data-table" aria-label="Tasks">
              <thead><tr><th>Task</th><th>Assignees</th><th>Status</th><th>Created</th><th>Outcome</th></tr></thead>
              <tbody>{tasks.map((t) => (
                <tr key={t.id}>
                  <td><b>{t.title}</b>{t.description ? <small className="cell-sub">{t.description.slice(0, 90)}</small> : null}</td>
                  <td><div className="avatar-row">{(t.assignees ?? []).map((id) => { const a = agents.find((x) => x.id === id); return a ? <AgentAvatar key={id} agent={a} size="tiny" /> : <span key={id} className="chip">former</span>; })}</div></td>
                  <td><span className={`task-status ${taskBucket(t.status)}`}>{t.status}</span></td>
                  <td className="mono">{t.created_at ? timeAgo(Date.parse(t.created_at), now) : '—'}</td>
                  <td className={t.status === 'failed' ? 'bad-cell' : 'muted-cell'}>{String(t.result ?? t.error ?? '').slice(0, 120)}</td>
                </tr>))}
              </tbody>
            </table>
          )}
        </Panel>
        <aside className="side-stack"><Panel eyebrow="NEW TASK" title="Assign work"><NewTaskForm /></Panel></aside>
      </section>
    </>
  );
}
