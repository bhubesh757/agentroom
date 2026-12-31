// Typed client for the core API (CONTRACTS.md §5).
// Base URL: NEXT_PUBLIC_CORE_URL, default '' (same origin: the core serves this app at /app).
// The JWT lives in localStorage; any 401 clears it and sends the user to /login.

import type { AREvent, ApprovalDecision } from './types';

export const BASE_PATH = '/app';
export const CORE_URL: string = (process.env.NEXT_PUBLIC_CORE_URL ?? '').replace(/\/$/, '');
const TOKEN_KEY = 'agentroom.token';

export function getToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null) {
  if (typeof window === 'undefined') return;
  if (token) window.localStorage.setItem(TOKEN_KEY, token);
  else window.localStorage.removeItem(TOKEN_KEY);
}

export function goToLogin() {
  setToken(null);
  if (typeof window !== 'undefined' && !window.location.pathname.startsWith(`${BASE_PATH}/login`)) {
    window.location.assign(`${BASE_PATH}/login/`);
  }
}

export class ApiError extends Error {
  status: number;
  detail: unknown;
  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
  /** Message fit to show a user; plan limits (402/403) get a friendly wording. */
  get friendly(): string {
    if (this.status === 402 || this.status === 403)
      return `Your plan doesn't allow this: ${this.message}. You can change plans in Settings → Plan.`;
    if (this.status === 0) return 'Could not reach the AgentRoom server. Is the core running?';
    if (this.status === 429) return `Slow down: ${this.message}`;
    return this.message;
  }
}

function detailText(body: unknown, fallback: string): string {
  if (!body || typeof body !== 'object') return fallback;
  const b = body as Record<string, unknown>;
  const d = b.detail ?? b.error ?? b.message;
  if (typeof d === 'string') return d;
  if (Array.isArray(d)) return d.map((x) => (x && typeof x === 'object' && 'msg' in x ? String((x as { msg: unknown }).msg) : String(x))).join('; ');
  if (d && typeof d === 'object') {
    const o = d as Record<string, unknown>;
    if (typeof o.message === 'string') return o.message;
    if (typeof o.detail === 'string') return o.detail;
    return JSON.stringify(d);
  }
  return fallback;
}

export interface RequestOpts {
  method?: string;
  body?: unknown;
  auth?: boolean;
  fetchFn?: typeof fetch;
}

export async function request<T>(path: string, opts: RequestOpts = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const token = getToken();
  if (opts.auth !== false && token) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await (opts.fetchFn ?? fetch)(`${CORE_URL}${path}`, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'network error');
  }
  let body: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (res.status === 401 && opts.auth !== false) {
    goToLogin();
    throw new ApiError(401, 'Please sign in again');
  }
  if (!res.ok) throw new ApiError(res.status, detailText(body, `${res.status} ${res.statusText}`), body);
  return body as T;
}

// ---------- shapes (fields the UI uses; extra fields are tolerated) ----------

export interface User {
  id: string;
  email: string;
  role?: 'owner' | 'member' | string;
}
export interface Org {
  id: string;
  name: string;
  plan?: string;
}
export interface AuthResponse {
  token: string;
  user: User;
  org: Org;
}
export interface PlanLimits {
  offices?: number;
  agents?: number;
  providers?: string[];
  connectors?: boolean;
  byo_keys?: boolean;
  [k: string]: unknown;
}
export interface Me {
  user: User;
  org: Org;
  plan: string;
  limits: PlanLimits;
  server_keys?: string[];
  usage_today_usd: number;
}
export interface Plan {
  name: string;
  limits?: PlanLimits;
  [k: string]: unknown;
}
export interface Floor {
  name: string;
  desks: number;
}
export interface Office {
  id: string;
  name: string;
  floors: Floor[];
}
export interface LlmChoice {
  provider: string;
  model: string;
  key_id?: string | null;
  fallback?: { provider: string; model: string; key_id?: string | null } | null;
}
export interface AgentLimits {
  max_cost_usd_per_day: number;
  needs_approval_for: string[];
}
export interface HireRequest {
  name: string;
  role: string;
  avatar: string;
  office_id?: string;
  floor: string;
  llm: LlmChoice;
  skills: string[];
  tools: string[];
  connectors: string[];
  limits: AgentLimits;
}
export interface Agent extends Partial<HireRequest> {
  id: string;
  name: string;
  state?: string;
  desk?: number;
  fired?: boolean;
  fired_at?: string | null;
}
export interface Skill {
  id?: string;
  name: string;
  description?: string;
  body?: string;
}
export interface ToolDef {
  id?: string;
  name: string;
  kind?: string;
  command?: string[];
  builtin?: boolean;
}
export interface Connector {
  id?: string;
  name: string;
  kind: string;
}
export interface ApiKey {
  id: string;
  name: string;
  provider: string;
  base_url?: string;
}
export interface MissionStep {
  title: string;
  description?: string;
  agent_id: string;
  depends_on: number[];
  task_id?: string | null;
  status: string;
  result?: string | null;
  error?: string | null;
}
export interface Mission {
  id: string;
  title: string;
  goal: string;
  agent_ids: string[];
  status: string;
  summary?: string | null;
  error?: string | null;
  steps: MissionStep[];
}
export interface Task {
  id: string;
  title: string;
  description?: string;
  assignees: string[];
  status?: string;
}
export interface Approval {
  id: string;
  approval_id?: string;
  agent_id: string | null;
  tool: string;
  args_preview?: unknown;
  status?: string;
}
export interface Meeting {
  id: string;
  topic: string;
  attendees: string[];
  summary?: string | null;
  status?: string;
}
export interface UsageRow {
  agent_id: string;
  spent_usd: number;
  tokens_in: number;
  tokens_out: number;
  calls: number;
}
export interface Usage {
  day?: string;
  agents: UsageRow[];
  total_usd?: number;
}

export interface Overview {
  agents: { total: number; active: number; idle: number; away: number; blocked: number; in_meeting: number };
  tasks: { queued: number; running: number; done_today: number; failed_today: number; total: number };
  done_by_hour: number[];
  spend_today_usd: number;
  daily_limit_usd: number;
  tokens_today: number;
  approvals_pending: number;
  plan: string;
  health: { core: boolean; gateway: boolean | null; relay: boolean | null };
}
export interface WorkspaceFile {
  path: string;
  size: number;
  modified?: string;
}
export interface MemoryMatch {
  id?: string;
  kind?: string;
  text: string;
  score?: number;
  agent_id?: string;
  created_at?: string;
}

/** Accept either a bare list or {items|<key>: [...]} for list endpoints. */
function list<T>(body: unknown, key: string): T[] {
  if (Array.isArray(body)) return body as T[];
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    for (const k of [key, 'items', 'data', 'results']) if (Array.isArray(b[k])) return b[k] as T[];
  }
  return [];
}

export const api = {
  signup: (b: { email: string; password: string; org_name: string; invite_code?: string }) =>
    request<AuthResponse>('/api/auth/signup', { body: b, auth: false }),
  login: (b: { email: string; password: string }) => request<AuthResponse>('/api/auth/login', { body: b, auth: false }),
  me: () => request<Me>('/api/me'),
  wsToken: () => request<{ token: string; relay_url: string }>('/api/auth/ws-token', { method: 'POST' }),
  plans: async (): Promise<Plan[]> => {
    const body = await request<unknown>('/api/plans', { auth: false });
    const l = list<Plan>(body, 'plans');
    if (l.length || !body || typeof body !== 'object') return l;
    // also accept {solo: {...limits}, pro: {...}}
    const b = body as Record<string, unknown>;
    const src = (b.plans && typeof b.plans === 'object' ? b.plans : b) as Record<string, unknown>;
    return Object.entries(src).map(([name, v]) => ({ name, limits: (v && typeof v === 'object' ? v : {}) as PlanLimits }));
  },
  setPlan: (plan: string) => request<unknown>('/api/org/plan', { body: { plan } }),
  offices: async () => list<Office>(await request<unknown>('/api/offices'), 'offices'),
  createOffice: (b: { name: string; floors: Floor[] }) => request<Office>('/api/offices', { body: b }),
  agents: async () => list<Agent>(await request<unknown>('/api/agents'), 'agents'),
  hire: (b: HireRequest) => request<Agent>('/api/agents', { body: b }),
  updateAgent: (id: string, b: Partial<HireRequest>) =>
    request<Agent>(`/api/agents/${encodeURIComponent(id)}`, { method: 'PATCH', body: b }),
  fire: (id: string, reason?: string) =>
    request<unknown>(`/api/agents/${encodeURIComponent(id)}/fire`, { body: { reason: reason ?? '' } }),
  skills: async () => list<Skill>(await request<unknown>('/api/catalog/skills'), 'skills'),
  addSkill: (b: { name: string; description: string; body: string }) => request<Skill>('/api/catalog/skills', { body: b }),
  tools: async () => list<ToolDef>(await request<unknown>('/api/catalog/tools'), 'tools'),
  addTool: (b: { name: string; kind: 'mcp_stdio'; command: string[] }) => request<ToolDef>('/api/catalog/tools', { body: b }),
  connectors: async () => list<Connector>(await request<unknown>('/api/catalog/connectors'), 'connectors'),
  addConnector: (b: { name: string; kind: string; token: string }) => request<Connector>('/api/catalog/connectors', { body: b }),
  keys: async () => list<ApiKey>(await request<unknown>('/api/keys'), 'keys'),
  addKey: (b: { name: string; provider: string; base_url: string | null; api_key: string }) => request<ApiKey>('/api/keys', { body: b }),
  tasks: async () => list<Task>(await request<unknown>('/api/tasks'), 'tasks'),
  createTask: (b: { title: string; description: string; assignees: string[] }) => request<Task>('/api/tasks', { body: b }),
  missions: async () => list<Mission>(await request<unknown>('/api/missions'), 'missions'),
  createMission: (b: { goal: string; title?: string; agent_ids: string[] }) => request<Mission>('/api/missions', { body: b }),
  cancelMission: (id: string) => request<Mission>(`/api/missions/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  missionFiles: async (id: string) => list<WorkspaceFile>(await request<unknown>(`/api/missions/${encodeURIComponent(id)}/files`), 'files'),
  missionFile: (id: string, path: string) =>
    request<{ path: string; content: string }>(`/api/missions/${encodeURIComponent(id)}/files/content?path=${encodeURIComponent(path)}`),
  missionArchive: async (id: string): Promise<Blob> => {
    const res = await fetch(`${CORE_URL}/api/missions/${encodeURIComponent(id)}/archive`, { headers: { Authorization: `Bearer ${getToken() ?? ''}` } });
    if (!res.ok) throw new ApiError(res.status, `download failed (${res.status})`);
    return res.blob();
  },
  approvals: async (status = 'pending') =>
    list<Approval>(await request<unknown>(`/api/approvals?status=${encodeURIComponent(status)}`), 'approvals'),
  decide: (id: string, decision: ApprovalDecision) =>
    request<unknown>(`/api/approvals/${encodeURIComponent(id)}`, { body: { decision } }),
  meetings: async () => list<Meeting>(await request<unknown>('/api/meetings'), 'meetings'),
  startMeeting: (b: { topic: string; attendees: string[]; create_tasks?: boolean }) =>
    request<Meeting>('/api/meetings', { body: b }),
  events: async (since: number, limit = 500, filter: { agent_id?: string; type?: string } = {}) => {
    const q = new URLSearchParams({ since: String(since), limit: String(limit) });
    if (filter.agent_id) q.set('agent_id', filter.agent_id);
    if (filter.type) q.set('type', filter.type);
    return list<AREvent>(await request<unknown>(`/api/events?${q.toString()}`), 'events');
  },
  overview: () => request<Overview>('/api/overview'),
  agent: (id: string) => request<Agent>(`/api/agents/${encodeURIComponent(id)}`),
  workspace: async (id: string) => {
    const body = await request<unknown>(`/api/agents/${encodeURIComponent(id)}/workspace`);
    return list<WorkspaceFile>(body, 'files');
  },
  workspaceFile: (id: string, path: string) =>
    request<{ path: string; content: string }>(
      `/api/agents/${encodeURIComponent(id)}/workspace/file?path=${encodeURIComponent(path)}`,
    ),
  memory: (role: string, q: string) =>
    request<{ role_key?: string; matches: MemoryMatch[] }>(
      `/api/memory?role=${encodeURIComponent(role)}&q=${encodeURIComponent(q)}`,
    ),
  invite: (email: string) => request<{ invite_code: string; expires_at: string }>('/api/org/invites', { body: { email } }),
  members: async () => list<User & { created_at?: string }>(await request<unknown>('/api/org/members'), 'members'),
  usage: async (): Promise<Usage> => {
    const body = await request<unknown>('/api/usage');
    if (Array.isArray(body)) return { agents: body as UsageRow[] };
    const b = (body ?? {}) as Usage;
    return { ...b, agents: Array.isArray(b.agents) ? b.agents : [] };
  },
};

/** Parse "npx -y @scope/server --flag 'two words'" into argv for an MCP stdio command. */
export function parseCommand(input: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.friendly;
  if (e instanceof Error) return e.message;
  return String(e);
}
