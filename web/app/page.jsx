'use client';

import { useEffect, useState } from 'react';
import AgentRoomApp from '@/components/app.jsx';
import { createLiveStore } from '@/lib/store.js';
import { getToken, goToLogin } from '@/lib/api';

export default function Home() {
  const [store, setStore] = useState(null);
  useEffect(() => {
    if (!getToken()) {
      goToLogin();
      return;
    }
    setStore(createLiveStore());
  }, []);
  if (!store) {
    return <div className="auth-shell"><div className="scene-loading page-loading"><div className="loading-orbit"><span /></div><b>Opening the office</b><small>Checking your sign-in…</small></div></div>;
  }
  return <AgentRoomApp store={store} />;
}
