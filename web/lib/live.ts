// Live event stream: relay WebSocket first, polling GET /api/events as the fallback.
// - Catch up from core (GET /api/events?since=) before opening the socket.
// - WS: POST /api/auth/ws-token -> {token, relay_url}; open `${relay_url}?token=..&since=lastId`.
// - On WS close/error or a `relay.resync` frame: poll every 2 s and retry WS with backoff.
// - Events are delivered in id order, each once (id <= lastId is dropped).
// Everything external (fetch, WebSocket, timers) is injectable for tests.

import type { AREvent } from './types';

export type LiveMode = 'connecting' | 'ws' | 'polling' | 'stopped';

export interface WSLike {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  close(): void;
}

export type WSFactory = (url: string) => WSLike;

export interface LiveOptions {
  baseUrl: string; // core base URL, '' = same origin
  getToken: () => string | null;
  since?: number;
  onEvents: (events: AREvent[]) => void;
  onMode?: (mode: LiveMode) => void;
  onUnauthorized?: () => void;
  fetch?: typeof fetch;
  createWebSocket?: WSFactory;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (h: unknown) => void;
  pollMs?: number;
  pageSize?: number;
  backoffMs?: number[];
}

export const DEFAULT_BACKOFF = [1000, 2000, 5000, 10000, 30000];

function toEvents(body: unknown): AREvent[] {
  if (Array.isArray(body)) return body as AREvent[];
  if (body && typeof body === 'object' && Array.isArray((body as { events?: unknown }).events))
    return (body as { events: AREvent[] }).events;
  return [];
}

export class LiveFeed {
  lastId: number;
  mode: LiveMode = 'stopped';
  private opts: LiveOptions;
  private ws: WSLike | null = null;
  private pollTimer: unknown = null;
  private retryTimer: unknown = null;
  private attempt = 0;
  private stopped = true;
  private polling = false;
  private pollInFlight = false;

  constructor(opts: LiveOptions) {
    this.opts = opts;
    this.lastId = opts.since ?? 0;
  }

  private get fetchFn(): typeof fetch {
    return this.opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  }
  private timeout(fn: () => void, ms: number): unknown {
    return (this.opts.setTimeout ?? ((f, m) => setTimeout(f, m)))(fn, ms);
  }
  private clear(h: unknown) {
    if (h === null || h === undefined) return;
    (this.opts.clearTimeout ?? ((x) => clearTimeout(x as ReturnType<typeof setTimeout>)))(h);
  }
  private setMode(m: LiveMode) {
    if (this.mode === m) return;
    this.mode = m;
    this.opts.onMode?.(m);
  }

  private headers(): Record<string, string> {
    const t = this.opts.getToken();
    return t ? { Authorization: `Bearer ${t}` } : {};
  }

  /** Deliver new events in id order, dropping ones already seen. */
  deliver(events: AREvent[]) {
    const fresh = events
      .filter((e) => e && typeof e.id === 'number' && e.id > this.lastId)
      .sort((a, b) => a.id - b.id);
    const out: AREvent[] = [];
    for (const e of fresh) {
      if (e.id <= this.lastId) continue;
      this.lastId = e.id;
      out.push(e);
    }
    if (out.length) this.opts.onEvents(out);
  }

  async start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.setMode('connecting');
    try {
      await this.catchUp();
    } catch {
      /* core unreachable: polling below keeps trying */
    }
    if (this.stopped) return;
    void this.connectWs();
  }

  stop() {
    this.stopped = true;
    this.polling = false;
    this.clear(this.pollTimer);
    this.clear(this.retryTimer);
    this.pollTimer = this.retryTimer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = ws.onerror = ws.onmessage = ws.onopen = null;
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    this.setMode('stopped');
  }

  /** Fetch pages from core until we are at the head. Returns number of events fetched. */
  async catchUp(maxPages = 50): Promise<number> {
    const size = this.opts.pageSize ?? 500;
    let total = 0;
    for (let i = 0; i < maxPages && !this.stopped; i++) {
      const n = await this.pollOnce(size);
      total += n;
      if (n < size) break;
    }
    return total;
  }

  private async pollOnce(limit = this.opts.pageSize ?? 500): Promise<number> {
    const res = await this.fetchFn(`${this.opts.baseUrl}/api/events?since=${this.lastId}&limit=${limit}`, {
      headers: this.headers(),
    });
    if (res.status === 401) {
      this.opts.onUnauthorized?.();
      this.stop();
      return 0;
    }
    if (!res.ok) throw new Error(`events ${res.status}`);
    const events = toEvents(await res.json());
    this.deliver(events);
    return events.length;
  }

  private startPolling() {
    if (this.stopped) return;
    if (!this.polling) {
      this.polling = true;
      this.setMode('polling');
      this.schedulePoll(0);
    }
  }

  private schedulePoll(ms: number) {
    this.clear(this.pollTimer);
    this.pollTimer = this.timeout(() => void this.pollTick(), ms);
  }

  private async pollTick() {
    if (!this.polling || this.stopped || this.pollInFlight) return;
    this.pollInFlight = true;
    try {
      await this.pollOnce();
    } catch {
      /* keep polling */
    } finally {
      this.pollInFlight = false;
    }
    if (this.polling && !this.stopped) this.schedulePoll(this.opts.pollMs ?? 2000);
  }

  private stopPolling() {
    this.polling = false;
    this.clear(this.pollTimer);
    this.pollTimer = null;
  }

  private scheduleRetry() {
    if (this.stopped) return;
    this.clear(this.retryTimer);
    const steps = this.opts.backoffMs ?? DEFAULT_BACKOFF;
    const ms = steps[Math.min(this.attempt, steps.length - 1)];
    this.attempt++;
    this.retryTimer = this.timeout(() => {
      this.retryTimer = null;
      void this.connectWs();
    }, ms);
  }

  /** Fall back to polling and try the relay again later. */
  private fallback() {
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = ws.onerror = ws.onmessage = ws.onopen = null;
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    this.startPolling();
    this.scheduleRetry();
  }

  async connectWs() {
    if (this.stopped || this.ws) return;
    let relayUrl: string;
    let token: string;
    try {
      const res = await this.fetchFn(`${this.opts.baseUrl}/api/auth/ws-token`, { method: 'POST', headers: this.headers() });
      if (res.status === 401) {
        this.opts.onUnauthorized?.();
        this.stop();
        return;
      }
      if (!res.ok) throw new Error(`ws-token ${res.status}`);
      const body = (await res.json()) as { token?: string; relay_url?: string };
      if (!body.token || !body.relay_url) throw new Error('ws-token: missing token or relay_url');
      token = body.token;
      relayUrl = body.relay_url;
    } catch {
      this.fallback();
      return;
    }
    if (this.stopped) return;
    const factory: WSFactory = this.opts.createWebSocket ?? ((u) => new WebSocket(u) as unknown as WSLike);
    const sep = relayUrl.includes('?') ? '&' : '?';
    const url = `${relayUrl}${sep}token=${encodeURIComponent(token)}&since=${this.lastId}`;
    let ws: WSLike;
    try {
      ws = factory(url);
    } catch {
      this.fallback();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.stopPolling();
      this.setMode('ws');
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      let msg: unknown;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      const m = msg as { type?: string; events?: unknown };
      if (m.type === 'relay.resync') {
        // Relay lost our place (buffer overflow / restart): catch up from core, then reconnect.
        this.fallback();
        return;
      }
      if (Array.isArray(m.events)) this.deliver(m.events as AREvent[]);
      else this.deliver([msg as AREvent]);
    };
    ws.onclose = () => {
      if (this.ws === ws) this.fallback();
    };
    ws.onerror = () => {
      if (this.ws === ws) this.fallback();
    };
  }
}
