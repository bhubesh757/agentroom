// Shared types for the AgentRoom contract (docs/CONTRACTS.md §1). Keep in sync with the contract.

export type AgentState = 'idle' | 'thinking' | 'acting' | 'blocked' | 'on_break' | 'in_meeting' | 'fired';

export const AGENT_STATES: AgentState[] = ['idle', 'thinking', 'acting', 'blocked', 'on_break', 'in_meeting', 'fired'];

export type EventType =
  | 'agent.hired'
  | 'agent.updated'
  | 'agent.fired'
  | 'agent.state'
  | 'speech'
  | 'task.created'
  | 'task.started'
  | 'task.done'
  | 'task.failed'
  | 'llm.call'
  | 'llm.refused'
  | 'tool.call'
  | 'tool.result'
  | 'approval.requested'
  | 'approval.decided'
  | 'meeting.started'
  | 'meeting.message'
  | 'meeting.ended';

/** One event of the append-only log. `data` depends on `type`. */
export interface AREvent {
  id: number;
  tenant_id: string;
  office_id: string;
  ts: string;
  agent_id: string | null;
  type: EventType | string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: Record<string, any>;
}

export type ApprovalDecision = 'approve' | 'deny' | 'approve_remember';
