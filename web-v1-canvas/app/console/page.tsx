'use client';
import { useEffect, useRef, useState } from 'react';
import Nav from '../../components/Nav';
import AgentsTab from '../../components/console/AgentsTab';
import { CatalogsTab, KeysTab, MeetingsTab, PlanTab, TasksTab, UsageTab } from '../../components/console/Tabs';
import { api, errorText, getToken, goToLogin, type Me } from '../../lib/api';

const TABS = [
  ['agents', 'Agents'],
  ['tasks', 'Tasks'],
  ['meetings', 'Meetings'],
  ['catalogs', 'Catalogs'],
  ['keys', 'API keys'],
  ['usage', 'Usage'],
  ['plan', 'Plan'],
] as const;
type TabId = (typeof TABS)[number][0];

export default function ConsolePage() {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>('agents');
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  const loadMe = () =>
    api
      .me()
      .then(setMe)
      .catch((e) => setError(errorText(e)));

  useEffect(() => {
    if (!getToken()) {
      goToLogin();
      return;
    }
    void loadMe();
    const h = window.location.hash.slice(1);
    if (TABS.some(([id]) => id === h)) setTab(h as TabId);
  }, []);

  const select = (id: TabId, focus = false) => {
    setTab(id);
    history.replaceState(null, '', `#${id}`);
    if (focus) refs.current[id]?.focus();
  };

  const onKey = (e: React.KeyboardEvent, i: number) => {
    const n = TABS.length;
    if (e.key === 'ArrowRight') select(TABS[(i + 1) % n][0], true);
    else if (e.key === 'ArrowLeft') select(TABS[(i - 1 + n) % n][0], true);
    else if (e.key === 'Home') select(TABS[0][0], true);
    else if (e.key === 'End') select(TABS[n - 1][0], true);
    else return;
    e.preventDefault();
  };

  return (
    <>
      <Nav org={me?.org.name} plan={me?.plan} />
      <main className="page">
        <h1>Console</h1>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="tabs" role="tablist" aria-label="Console sections">
          {TABS.map(([id, label], i) => (
            <button
              key={id}
              ref={(el) => {
                refs.current[id] = el;
              }}
              type="button"
              role="tab"
              id={`tab-${id}`}
              aria-selected={tab === id}
              aria-controls={`panel-${id}`}
              tabIndex={tab === id ? 0 : -1}
              className={tab === id ? 'tab active' : 'tab'}
              onClick={() => select(id)}
              onKeyDown={(e) => onKey(e, i)}
            >
              {label}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="tabpanel">
          {tab === 'agents' && <AgentsTab me={me} />}
          {tab === 'tasks' && <TasksTab />}
          {tab === 'meetings' && <MeetingsTab />}
          {tab === 'catalogs' && <CatalogsTab me={me} />}
          {tab === 'keys' && <KeysTab me={me} />}
          {tab === 'usage' && <UsageTab me={me} />}
          {tab === 'plan' && <PlanTab me={me} onChanged={() => void loadMe()} />}
        </div>
      </main>
    </>
  );
}
