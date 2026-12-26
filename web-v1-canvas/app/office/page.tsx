'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Nav from '../../components/Nav';
import OfficeCanvas from '../../components/OfficeCanvas';
import Feed from '../../components/Feed';
import Approvals, { type PendingApproval } from '../../components/Approvals';
import Meetings from '../../components/Meetings';
import AgentTable from '../../components/AgentTable';
import { api, CORE_URL, errorText, getToken, goToLogin, type Approval, type Me, type Office } from '../../lib/api';
import { LiveFeed, type LiveMode } from '../../lib/live';
import { emptyWorld, nameOf, pendingApprovals, reduce, type World } from '../../lib/office/reducer';
import type { AREvent, ApprovalDecision } from '../../lib/types';

const KEEP_EVENTS = 5000;
const LIVE_WINDOW_MS = 30000;

/** Timeline time for an event: arrival time if it is fresh (so it animates), else its own ts. */
function timeFor(e: AREvent, now: number): number {
  const ts = Date.parse(e.ts);
  if (!Number.isFinite(ts) || now - ts < LIVE_WINDOW_MS) return now;
  return ts;
}

function argsText(v: unknown): string {
  if (v === undefined || v === null) return '';
  return typeof v === 'string' ? v : JSON.stringify(v);
}

export default function OfficePage() {
  const [me, setMe] = useState<Me | null>(null);
  const [offices, setOffices] = useState<Office[]>([]);
  const [officeId, setOfficeId] = useState<string>('');
  const [world, setWorld] = useState<World>(emptyWorld);
  const [mode, setMode] = useState<LiveMode>('connecting');
  const [apiPending, setApiPending] = useState<Approval[]>([]);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [decided, setDecided] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const eventsRef = useRef<AREvent[]>([]);
  const officeRef = useRef('');

  useEffect(() => {
    if (!getToken()) {
      goToLogin();
      return;
    }
    api.me().then(setMe).catch((e) => setError(errorText(e)));
    api
      .offices()
      .then((list) => {
        setOffices(list);
        if (list.length && !officeRef.current) {
          officeRef.current = list[0].id;
          setOfficeId(list[0].id);
        }
      })
      .catch(() => {});
  }, []);

  // Live events -> world. One LiveFeed for the page; office filter is applied when reducing.
  useEffect(() => {
    if (!getToken()) return;
    const feed = new LiveFeed({
      baseUrl: CORE_URL,
      getToken,
      onMode: setMode,
      onUnauthorized: goToLogin,
      onEvents: (events) => {
        const now = Date.now();
        const all = eventsRef.current.concat(events);
        eventsRef.current = all.length > KEEP_EVENTS ? all.slice(-KEEP_EVENTS) : all;
        setWorld((w) => {
          let next = w;
          for (const e of events) {
            if (officeRef.current && e.office_id && e.office_id !== officeRef.current) continue;
            next = reduce(next, e, timeFor(e, now));
          }
          return next;
        });
      },
    });
    void feed.start();
    return () => feed.stop();
  }, []);

  const switchOffice = (id: string) => {
    officeRef.current = id;
    setOfficeId(id);
    let w = emptyWorld();
    for (const e of eventsRef.current) if (!id || !e.office_id || e.office_id === id) w = reduce(w, e);
    setWorld(w);
  };

  // Authoritative pending list from core; refreshed when approvals change in the log.
  const worldPending = pendingApprovals(world);
  const approvalEvents = Object.keys(world.approvals).length + worldPending.length;
  const refreshApprovals = useCallback(() => {
    api
      .approvals('pending')
      .then(setApiPending)
      .catch(() => {});
  }, []);
  useEffect(() => {
    refreshApprovals();
  }, [refreshApprovals, approvalEvents]);

  const pending: PendingApproval[] = useMemo(() => {
    const out = new Map<string, PendingApproval>();
    for (const a of worldPending)
      out.set(a.id, { id: a.id, agentName: nameOf(world, a.agentId), tool: a.tool, argsPreview: a.argsPreview });
    for (const a of apiPending) {
      const id = String(a.approval_id ?? a.id);
      if (world.approvals[id] && world.approvals[id].status !== 'pending') continue;
      if (!out.has(id)) out.set(id, { id, agentName: nameOf(world, a.agent_id), tool: a.tool, argsPreview: argsText(a.args_preview) });
    }
    return [...out.values()].filter((a) => !decided.has(a.id));
  }, [world, worldPending, apiPending, decided]);

  async function decide(id: string, decision: ApprovalDecision) {
    setBusy((b) => new Set(b).add(id));
    setApprovalError(null);
    try {
      await api.decide(id, decision);
      setDecided((d) => new Set(d).add(id));
      refreshApprovals();
    } catch (e) {
      setApprovalError(errorText(e));
    } finally {
      setBusy((b) => {
        const n = new Set(b);
        n.delete(id);
        return n;
      });
    }
  }

  const statusText = mode === 'ws' ? 'Live' : mode === 'polling' ? 'Polling (relay offline)' : mode === 'connecting' ? 'Connecting…' : 'Stopped';
  const active = world.order.map((id) => world.agents[id]).filter((a) => a.state !== 'fired');
  const summary = `Office floor plan with ${active.length} agents. ${active
    .map((a) => `${a.name} is ${a.state.replace('_', ' ')}`)
    .join('. ')}. The live feed beside it describes every change in words.`;

  return (
    <>
      <Nav
        org={me?.org.name}
        plan={me?.plan}
        status={
          <span className={`status status-${mode}`} role="status">
            <span className="dot" aria-hidden="true" /> {statusText}
          </span>
        }
      />
      <main className="office-layout">
        <div className="office-main">
          <div className="office-toolbar">
            <h1>Office</h1>
            {offices.length > 1 && (
              <label className="inline-field">
                <span>Office</span>
                <select value={officeId} onChange={(e) => switchOffice(e.target.value)}>
                  {offices.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <Legend />
          </div>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <OfficeCanvas world={world} label={summary} />
          <AgentTable world={world} />
        </div>
        <aside className="office-side">
          <Approvals items={pending} onDecide={decide} busy={busy} error={approvalError} />
          <Feed items={world.feed} />
          <Meetings world={world} />
        </aside>
      </main>
    </>
  );
}

function Legend() {
  const items: [string, string][] = [
    ['thinking', '#2f6fed'],
    ['working', '#1f9d55'],
    ['needs approval', '#d93636'],
    ['on break', '#8b5a2b'],
    ['in meeting', '#7b3fe4'],
    ['idle', '#8a94a6'],
  ];
  return (
    <ul className="legend" aria-label="State colours">
      {items.map(([label, color]) => (
        <li key={label}>
          <span className="dot" style={{ background: color }} aria-hidden="true" />
          {label}
        </li>
      ))}
    </ul>
  );
}
