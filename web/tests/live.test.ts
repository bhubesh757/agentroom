import { describe, expect, it } from 'vitest';
import { LiveFeed, type WSLike } from '../lib/live';
import type { AREvent } from '../lib/types';

const ev = (id: number): AREvent => ({ id, tenant_id: 't', office_id: 'o', ts: '2026-12-25T00:00:00Z', agent_id: null, type: 'speech', data: { text: `e${id}` } });

class FakeWS implements WSLike {
  onopen: WSLike['onopen'] = null;
  onmessage: WSLike['onmessage'] = null;
  onclose: WSLike['onclose'] = null;
  onerror: WSLike['onerror'] = null;
  closed = false;
  constructor(public url: string) {}
  close() { this.closed = true; }
  open() { this.onopen?.({}); }
  send(obj: unknown) { this.onmessage?.({ data: JSON.stringify(obj) }); }
}

/** Manual timers: run() fires due timers in order. */
function clock() {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimeout: (fn: () => void, ms: number) => { const h = ++seq; timers.set(h, { at: now + ms, fn }); return h; },
    clearTimeout: (h: unknown) => { timers.delete(h as number); },
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await flush();
      }
      now = end;
    },
    pending: () => [...timers.values()].map((t) => t.at - now).sort((a, b) => a - b),
  };
}
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

function fakeServer() {
  const log: AREvent[] = [];
  const calls: string[] = [];
  let tokenStatus = 200;
  let eventsStatus = 200;
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as Response;
    if (url.includes('/api/auth/ws-token')) {
      if (tokenStatus !== 200) return json(tokenStatus, { detail: 'no' });
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer jwt1');
      return json(200, { token: 'wst', relay_url: 'ws://relay/ws' });
    }
    const m = /since=(\d+)&limit=(\d+)/.exec(url)!;
    if (eventsStatus !== 200) return json(eventsStatus, {});
    const since = Number(m[1]);
    return json(200, { events: log.filter((e) => e.id > since).slice(0, Number(m[2])) });
  }) as unknown as typeof fetch;
  return { log, calls, fetchFn, setTokenStatus: (s: number) => (tokenStatus = s), setEventsStatus: (s: number) => (eventsStatus = s) };
}

function setup(server: ReturnType<typeof fakeServer>, extra: Record<string, unknown> = {}) {
  const c = clock();
  const sockets: FakeWS[] = [];
  const got: number[] = [];
  const modes: string[] = [];
  let unauthorized = 0;
  const feed = new LiveFeed({
    baseUrl: 'http://core',
    getToken: () => 'jwt1',
    onEvents: (es) => got.push(...es.map((e) => e.id)),
    onMode: (m) => modes.push(m),
    onUnauthorized: () => unauthorized++,
    fetch: server.fetchFn,
    createWebSocket: (u) => { const s = new FakeWS(u); sockets.push(s); return s; },
    setTimeout: c.setTimeout,
    clearTimeout: c.clearTimeout,
    pageSize: 2,
    ...extra,
  });
  return { c, sockets, got, modes, feed, unauthorized: () => unauthorized };
}

describe('LiveFeed', () => {
  it('catches up from core in pages, then opens the relay with since=lastId', async () => {
    const s = fakeServer();
    s.log.push(ev(1), ev(2), ev(3));
    const t = setup(s);
    await t.feed.start();
    await flush();
    expect(t.got).toEqual([1, 2, 3]);
    expect(t.sockets).toHaveLength(1);
    expect(t.sockets[0].url).toBe('ws://relay/ws?token=wst&since=3');
    t.sockets[0].open();
    expect(t.feed.mode).toBe('ws');
    t.sockets[0].send(ev(4));
    t.sockets[0].send(ev(3)); // duplicate from relay replay
    t.sockets[0].send({ events: [ev(6), ev(5)] });
    expect(t.got).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('falls back to polling every 2 s when the socket closes, and reconnects with backoff', async () => {
    const s = fakeServer();
    const t = setup(s, { backoffMs: [1000, 4000] });
    await t.feed.start();
    await flush();
    t.sockets[0].open();
    t.sockets[0].onclose?.({});
    expect(t.feed.mode).toBe('polling');
    s.log.push(ev(1));
    await t.c.advance(0); // immediate poll
    expect(t.got).toEqual([1]);
    s.log.push(ev(2));
    await t.c.advance(999);
    expect(t.sockets).toHaveLength(1); // not retried yet
    await t.c.advance(1); // backoff 1 s -> retry ws
    expect(t.sockets).toHaveLength(2);
    expect(t.sockets[1].url).toContain('since=1');
    await t.c.advance(1000); // poll at 2 s still running while the new socket is not open
    expect(t.got).toEqual([1, 2]);
    t.sockets[1].open();
    expect(t.feed.mode).toBe('ws');
    const polls = s.calls.filter((c) => c.includes('/api/events')).length;
    await t.c.advance(10000);
    expect(s.calls.filter((c) => c.includes('/api/events')).length).toBe(polls); // polling stopped
  });

  it('treats a relay.resync frame as a fallback: polls to fill the gap, then reconnects', async () => {
    const s = fakeServer();
    s.log.push(ev(1));
    const t = setup(s, { backoffMs: [500] });
    await t.feed.start();
    await flush();
    t.sockets[0].open();
    s.log.push(ev(2), ev(3)); // missed by the relay
    t.sockets[0].send({ type: 'relay.resync' });
    expect(t.sockets[0].closed).toBe(true);
    expect(t.feed.mode).toBe('polling');
    await t.c.advance(0);
    expect(t.got).toEqual([1, 2, 3]);
    await t.c.advance(500);
    expect(t.sockets).toHaveLength(2);
    expect(t.sockets[1].url).toContain('since=3');
  });

  it('keeps polling and backs off when the relay is down (ws-token fails)', async () => {
    const s = fakeServer();
    s.setTokenStatus(503);
    const t = setup(s, { backoffMs: [1000, 2000, 5000] });
    await t.feed.start();
    await flush();
    expect(t.sockets).toHaveLength(0);
    expect(t.feed.mode).toBe('polling');
    await t.c.advance(0);
    const tokenCalls = () => s.calls.filter((c) => c.includes('ws-token')).length;
    expect(tokenCalls()).toBe(1);
    await t.c.advance(1000);
    expect(tokenCalls()).toBe(2);
    await t.c.advance(2000);
    expect(tokenCalls()).toBe(3);
    await t.c.advance(4999);
    expect(tokenCalls()).toBe(3);
    await t.c.advance(1);
    expect(tokenCalls()).toBe(4);
    s.log.push(ev(7));
    await t.c.advance(2000);
    expect(t.got).toEqual([7]);
  });

  it('error on the socket also falls back; stop() clears everything', async () => {
    const s = fakeServer();
    const t = setup(s);
    await t.feed.start();
    await flush();
    t.sockets[0].onerror?.({});
    expect(t.feed.mode).toBe('polling');
    t.feed.stop();
    expect(t.feed.mode).toBe('stopped');
    expect(t.c.pending()).toEqual([]);
  });

  it('401 from core calls onUnauthorized and stops', async () => {
    const s = fakeServer();
    s.setEventsStatus(401);
    const t = setup(s);
    await t.feed.start();
    await flush();
    expect(t.unauthorized()).toBe(1);
    expect(t.feed.mode).toBe('stopped');
    expect(t.sockets).toHaveLength(0);
  });
});
