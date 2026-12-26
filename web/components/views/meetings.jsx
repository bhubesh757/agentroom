'use client';

import { useEffect, useState } from 'react';
import { CalendarDays, Plus } from 'lucide-react';
import { useApp } from '../context.js';
import { AgentAvatar, EmptyState, InlineError, PageHeading, Panel } from '../ui.jsx';
import { errorText } from '@/lib/api';

/** Transcript, summary and action items of one meeting from its events. Pure. */
export function meetingDetail(meetingId, events, world) {
  const msgs = events.filter((e) => e.type === 'meeting.message' && e.data?.meeting_id === meetingId).map((e) => ({ agent_id: e.agent_id, text: e.data?.text ?? '' }));
  const ended = events.filter((e) => e.type === 'meeting.ended' && e.data?.meeting_id === meetingId).pop();
  const wm = world?.meetings?.[meetingId];
  const transcript = ended?.data?.transcript?.length ? ended.data.transcript : msgs.length ? msgs : (wm?.messages ?? []).map((m) => ({ agent_id: m.agentId, text: m.text }));
  return {
    transcript,
    summary: ended?.data?.summary ?? wm?.summary ?? null,
    actionItems: ended?.data?.action_items ?? [],
    ended: !!ended || wm?.endedAt != null,
  };
}

function StartMeeting() {
  const { agents, store, notify, demo } = useApp();
  const [topic, setTopic] = useState('');
  const [attendees, setAttendees] = useState([]);
  const [createTasks, setCreateTasks] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    if (!topic.trim()) { setError('What is the meeting about?'); return; }
    if (attendees.length < 2) { setError('A meeting needs at least 2 attendees.'); return; }
    setBusy(true); setError('');
    try {
      await store.startMeeting({ topic: topic.trim(), attendees, create_tasks: createTasks });
      notify('Meeting started: attendees are walking to the table');
      setTopic(''); setAttendees([]);
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return (
    <form className="stack-form" onSubmit={submit} aria-label="Start a meeting">
      <label htmlFor="mt-topic">Topic</label>
      <input id="mt-topic" className="field" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. Plan the release" />
      <label>Attendees</label>
      <div className="check-grid">{agents.map((a) => <label key={a.id} className={`check-chip ${attendees.includes(a.id) ? 'on' : ''}`}><input type="checkbox" checked={attendees.includes(a.id)} onChange={(e) => setAttendees(e.target.checked ? [...attendees, a.id] : attendees.filter((x) => x !== a.id))} />{a.name}</label>)}</div>
      <label className="toggle"><input type="checkbox" checked={createTasks} onChange={(e) => setCreateTasks(e.target.checked)} /> Create tasks from action items</label>
      <InlineError text={error} />
      <button className="button primary-button" type="submit" disabled={busy || demo || agents.length < 2}><Plus size={13} /> {busy ? 'Starting…' : 'Start meeting'}</button>
    </form>
  );
}

export function Meetings() {
  const { st, agents, store } = useApp();
  const [openId, setOpenId] = useState(null);
  const [events, setEvents] = useState([]);
  const meetings = st.meetings.slice().reverse();
  const open = openId ?? meetings[0]?.id ?? null;
  useEffect(() => {
    if (!open || !store.api) return undefined;
    let alive = true;
    store.api.events(0, 1000, { type: 'meeting.message,meeting.ended' }).then((e) => alive && setEvents(e)).catch(() => {});
    return () => { alive = false; };
  }, [open, store, st.meetings]);
  const meeting = meetings.find((m) => m.id === open);
  const all = [...events, ...st.recent];
  const detail = meeting ? meetingDetail(meeting.id, all, st.world) : null;
  const nameOf = (id) => agents.find((a) => a.id === id)?.name ?? st.world.agents[id]?.name ?? 'Former agent';
  return (
    <>
      <PageHeading eyebrow="AGENTROOM / MEETINGS" title="Meetings," accent="on the record." text="Attendees walk to the meeting table; each speaks once, the core writes a summary and one action item per attendee." />
      <section className="work-grid">
        <div className="meetings-split">
          <Panel eyebrow="ALL MEETINGS" title={`${meetings.length} meeting${meetings.length === 1 ? '' : 's'}`}>
            {meetings.length === 0 ? <EmptyState icon={CalendarDays} title="No meetings yet" text="Start one, or assign a task to two agents: they hold a kickoff first." /> : (
              <ul className="meeting-list">{meetings.map((m) => (
                <li key={m.id}><button className={m.id === open ? 'on' : ''} onClick={() => setOpenId(m.id)}><b>{m.topic}</b><small>{(m.attendees ?? []).map(nameOf).join(', ')}</small><span className={`task-status ${m.status === 'done' || m.summary ? 'done' : 'running'}`}>{m.summary ? 'ended' : m.status ?? 'running'}</span></button></li>
              ))}</ul>
            )}
          </Panel>
          {meeting && detail && (
            <Panel eyebrow="MEETING" title={meeting.topic} className="meeting-detail">
              <div className="avatar-row">{(meeting.attendees ?? []).map((id) => { const a = agents.find((x) => x.id === id); return a ? <AgentAvatar key={id} agent={a} size="tiny" /> : null; })}</div>
              <h3 className="sub-head">Transcript</h3>
              {detail.transcript.length ? <ul className="transcript">{detail.transcript.map((t, i) => <li key={i}><b>{nameOf(t.agent_id)}</b> {t.text}</li>)}</ul> : <p className="panel-note">{detail.ended ? 'No transcript was recorded.' : 'Waiting for the first speaker…'}</p>}
              <h3 className="sub-head">Summary</h3>
              <p className="summary-text">{detail.summary ?? (detail.ended ? '—' : 'Written when the meeting ends.')}</p>
              <h3 className="sub-head">Action items</h3>
              {detail.actionItems.length ? <ul className="action-items">{detail.actionItems.map((a, i) => <li key={i}><b>{nameOf(a.agent_id)}</b> {a.text}</li>)}</ul> : <p className="panel-note">{detail.ended ? 'No action items in this meeting (needs the v1.1 core).' : 'Collected when the meeting ends.'}</p>}
            </Panel>
          )}
        </div>
        <aside className="side-stack"><Panel eyebrow="NEW MEETING" title="Start a meeting"><StartMeeting /></Panel></aside>
      </section>
    </>
  );
}
