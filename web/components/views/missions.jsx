'use client';

import dynamic from 'next/dynamic';
import { useEffect, useMemo, useState } from 'react';
import { Download, Eye, Rocket, Square, UserPlus } from 'lucide-react';
import { useApp } from '../context.js';
import { EmptyState, InlineError, Modal, PageHeading, Panel } from '../ui.jsx';
import { DEFAULT_MODELS, hireBody } from '../dialogs.jsx';
import { DESKS_PER_FLOOR, FLOORS } from '@/lib/floors.js';
import { PALETTE, floorCounts } from '@/lib/adapters.js';
import { EXAMPLE_GOAL, inlinePreview } from '@/lib/mission-files.js';
import { errorText } from '@/lib/api';

const MissionBoard = dynamic(() => import('../mission-board.jsx'), { ssr: false, loading: () => <div className="mission-stage" /> });

export const BUILD_TEAM = [
  { name: 'Asha', role: 'Architect' },
  { name: 'Bala', role: 'Builder' },
  { name: 'Chitra', role: 'Reviewer' },
];
const ACTIVE = ['planning', 'running'];

function TeamButton() {
  const { store, st, agents, notify, go } = useApp();
  const [keys, setKeys] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const serverKey = (st.me?.server_keys ?? []).includes('gemini');
  useEffect(() => { store.api?.keys().then(setKeys).catch(() => {}); }, [store]);
  const key = keys.find((k) => k.provider === 'gemini');
  const ready = serverKey || !!key;
  async function hire() {
    setBusy(true); setError('');
    const counts = floorCounts(agents);
    const floorNames = (st.offices?.[0]?.floors ?? []).map((f) => f.name);
    const floor = FLOORS.find((f) => (counts[f.id] ?? 0) + BUILD_TEAM.length <= DESKS_PER_FLOOR)?.id ?? 2;
    try {
      for (const [i, member] of BUILD_TEAM.entries()) {
        if (agents.some((a) => a.name === member.name)) continue;
        await store.hire(hireBody({
          ...member, floor, color: (agents.length + i) % PALETTE.length, provider: 'gemini', model: DEFAULT_MODELS.gemini,
          keyId: key?.id ?? '', skills: [], tools: ['list_files', 'read_file', 'write_file', 'search'], connectors: [], needsApproval: [], cap: '2',
        }, floorNames));
      }
      notify('Your Gemini build team is walking in');
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <>
      <button className="button quiet-button full" disabled={busy || !ready} onClick={hire}><UserPlus size={13} /> {busy ? 'Hiring…' : 'Hire a Gemini build team'}</button>
      {!ready && <p className="panel-note">Add your Gemini API key in <button className="link-button" onClick={() => go('settings')}>Settings → API keys</button> first.</p>}
      <InlineError text={error} />
    </>
  );
}

function NewMission({ onCreated }) {
  const { store, agents, demo, notify } = useApp();
  const [goal, setGoal] = useState('');
  const [picked, setPicked] = useState(null); // null = everyone (up to 6)
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const team = picked ?? agents.slice(0, 6).map((a) => a.id);
  async function launch(e) {
    e.preventDefault();
    if (goal.trim().length < 10) { setError('Describe the goal in a sentence or more.'); return; }
    if (!team.length) { setError('Pick at least one agent.'); return; }
    setBusy(true); setError('');
    try {
      const m = await store.createMission({ goal: goal.trim(), agent_ids: team.slice(0, 6) });
      notify('Mission launched: the lead is planning');
      setGoal('');
      onCreated(m.id);
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return (
    <form className="stack-form" onSubmit={launch} aria-label="New mission">
      <label htmlFor="ms-goal">Goal</label>
      <textarea id="ms-goal" className="field" rows={7} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="Something big: an app, a site, a report…" />
      <button type="button" className="link-button" onClick={() => setGoal(EXAMPLE_GOAL)}>Use the example: a 3D focus timer</button>
      <label>Team (the first one plans)</label>
      <div className="check-grid">{agents.map((a) => <label key={a.id} className={`check-chip ${team.includes(a.id) ? 'on' : ''}`}><input type="checkbox" checked={team.includes(a.id)} onChange={(e) => setPicked(e.target.checked ? [...team, a.id] : team.filter((x) => x !== a.id))} />{a.name}</label>)}</div>
      <InlineError text={error} />
      <button className="button primary-button" type="submit" disabled={busy || demo || !agents.length}><Rocket size={13} /> {busy ? 'Launching…' : 'Launch mission'}</button>
      <TeamButton />
    </form>
  );
}

function MissionFiles({ mission }) {
  const { store, notify } = useApp();
  const [files, setFiles] = useState([]);
  const [open, setOpen] = useState(null);
  const [preview, setPreview] = useState(null);
  const finished = mission.steps.filter((s) => s.status === 'done').length;
  useEffect(() => {
    let alive = true;
    store.api?.missionFiles(mission.id).then((f) => alive && setFiles(f)).catch(() => {});
    return () => { alive = false; };
  }, [store, mission.id, mission.status, finished]);
  useEffect(() => { setOpen(null); }, [mission.id]);
  const read = async (path) => (await store.api.missionFile(mission.id, path)).content;
  async function show(path) {
    try { setOpen({ path, content: await read(path) }); } catch (e) { notify(errorText(e), 'error'); }
  }
  async function run(path) {
    try {
      const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
      const siblings = files.filter((f) => f.path.startsWith(dir) && /\.(css|js)$/i.test(f.path));
      const pairs = await Promise.all(siblings.map(async (f) => [f.path.slice(dir.length), await read(f.path)]));
      setPreview({ path, html: inlinePreview(await read(path), Object.fromEntries(pairs)) });
    } catch (e) { notify(errorText(e), 'error'); }
  }
  async function download() {
    try {
      const url = URL.createObjectURL(await store.api.missionArchive(mission.id));
      const a = document.createElement('a');
      a.href = url; a.download = `${mission.id}.zip`; a.click();
      URL.revokeObjectURL(url);
    } catch (e) { notify(errorText(e), 'error'); }
  }
  return (
    <Panel eyebrow="BUILT" title={`${files.length} file${files.length === 1 ? '' : 's'}`} actions={files.length ? <button className="mini-button" onClick={download}><Download size={11} /> Download zip</button> : null}>
      {!files.length ? <p className="panel-note">Files appear here as the agents write them.</p> : (
        <ul className="file-list">{files.map((f) => (
          <li key={f.path}>
            <button className="link-button" onClick={() => show(f.path)}>{f.path}</button><em>{f.size} B</em>
            {/\.html?$/i.test(f.path) && <button className="mini-button good" onClick={() => run(f.path)}><Eye size={11} /> Run</button>}
          </li>
        ))}</ul>
      )}
      {open && <pre className="file-view" aria-label={open.path}>{open.content}</pre>}
      {preview && (
        <Modal wide title={preview.path} eyebrow="AGENTROOM / PREVIEW" text="Runs in a sandbox that cannot reach your session." onClose={() => setPreview(null)}>
          <iframe className="preview-frame" title={preview.path} sandbox="allow-scripts" srcDoc={preview.html} />
        </Modal>
      )}
    </Panel>
  );
}

export function Missions() {
  const { st, store, agents, demo, notify } = useApp();
  const missions = st.missions ?? [];
  const [id, setId] = useState(null);
  const [step, setStep] = useState(null);
  const mission = missions.find((m) => m.id === id) ?? missions[missions.length - 1] ?? null;
  const names = useMemo(() => Object.fromEntries(agents.map((a) => [a.id, { first: a.first, color: a.color }])), [agents]);
  const active = missions.some((m) => ACTIVE.includes(m.status));
  useEffect(() => { if (!demo) store.refresh(['missions']); }, [store, demo]);
  useEffect(() => {
    if (!active || demo) return undefined;
    const h = setInterval(() => store.refresh(['missions']), 2500);
    return () => clearInterval(h);
  }, [active, demo, store]);
  async function cancel() {
    try { await store.cancelMission(mission.id); notify('Mission cancelled'); } catch (e) { notify(errorText(e), 'error'); }
  }
  const detail = step !== null ? mission?.steps[step] : null;
  return (
    <>
      <PageHeading eyebrow="AGENTROOM / MISSIONS" title="One big goal," accent="one team." text="The lead plans it, the team builds it in a shared folder, and you watch it rise in 3D." />
      <section className="work-grid">
        <div>
          {!mission ? <Panel><EmptyState icon={Rocket} title="No missions yet" text="Write a goal on the right and launch it." /></Panel> : (
            <>
              <Panel eyebrow={`MISSION · ${mission.status.toUpperCase()}`} title={mission.title} actions={ACTIVE.includes(mission.status) ? <button className="mini-button danger" onClick={cancel}><Square size={10} /> Cancel</button> : null}>
                {missions.length > 1 && <div className="filter-row">{missions.slice(-6).map((m) => <button key={m.id} className={`filter-chip ${m.id === mission.id ? 'on' : ''}`} onClick={() => { setId(m.id); setStep(null); }}>{m.title.slice(0, 28)}</button>)}</div>}
                <MissionBoard mission={mission} names={names} selected={step} onSelect={setStep} />
                <InlineError text={mission.error} />
                <ol className="step-list">{mission.steps.map((s, i) => (
                  <li key={i}><button className={step === i ? 'on' : ''} onClick={() => setStep(step === i ? null : i)}><span className={`task-status ${s.status}`}>{s.status}</span><b>{s.title}</b><small>{names[s.agent_id]?.first ?? 'former agent'}</small></button></li>
                ))}</ol>
                {detail && <div className="step-detail"><b>{detail.title}</b><p>{detail.description}</p>{(detail.result || detail.error) && <pre className="file-view">{detail.result || detail.error}</pre>}</div>}
              </Panel>
              <MissionFiles mission={mission} />
            </>
          )}
        </div>
        <aside className="side-stack"><Panel eyebrow="NEW MISSION" title="Assign a big task"><NewMission onCreated={(m) => { setId(m); setStep(null); }} /></Panel></aside>
      </section>
    </>
  );
}
