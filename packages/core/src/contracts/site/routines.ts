export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type RoutineSchedule =
  | { kind: 'hourly'; minute: number }
  | { kind: 'daily'; time: string; timezone: string }
  | { kind: 'weekdays'; time: string; timezone: string }
  | { kind: 'weekly'; time: string; timezone: string; weekday: Weekday }
  /** Fires once at `at` (epoch milliseconds); `timezone` is the zone the user picked it in, for display. */
  | { kind: 'once'; at: number; timezone: string }
  /** A 5-field cron expression (minute hour day-of-month month day-of-week) read as wall time in `timezone`. */
  | { kind: 'cron'; expression: string; timezone: string };

export interface RoutineRunSummary {
  runId: string;
  trigger: 'manual' | 'scheduled';
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled' | 'interrupted';
  startedAt: number;
  completedAt?: number;
  projectId: string;
  conversationId: string;
  agentRunId: string;
  assistantMessageId?: string | null;
  agentId?: string | null;
  model?: string | null;
  summary?: string;
  error?: string;
  errorCode?: string;
  catchUp?: boolean;
  slotAt?: number | null;
  approvalState?: 'none' | 'waiting' | 'approved' | 'declined' | 'expired';
  approvalSince?: number | null;
}

export interface RoutineRow {
  id: string;
  name: string;
  prompt: string;
  schedule: RoutineSchedule;
  target: { mode: 'create_each_run' } | { mode: 'reuse'; projectId: string };
  skillId: string | null;
  agentId: string | null;
  model: string | null;
  creatorId: string;
  enabled: boolean;
  nextRunAt: number | null;
  revision: number;
  createdAt: number;
  updatedAt: number;
  lastRun: RoutineRunSummary | null;
}

/** Consumers import this shared readiness contract independently of any host or UI. */
export type RoutineAvailability = { state: 'ready' | 'desktop-only' | 'assistant-off' | 'other-window' | 'error' };
