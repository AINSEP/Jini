export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type RoutineSchedule =
  | { kind: 'hourly'; minute: number }
  | { kind: 'daily'; time: string; timezone: string }
  | { kind: 'weekdays'; time: string; timezone: string }
  | { kind: 'weekly'; time: string; timezone: string; weekday: Weekday }
  /** Fires once at `at` (epoch milliseconds); `timezone` is the zone the user picked it in, for display. */
  | { kind: 'once'; at: number; timezone: string }
  // The extended dialect additionally supports seconds, named presets and weekday modifiers.
  /** A 5-field cron expression (minute hour day-of-month month day-of-week) read as wall time in `timezone`. */
  | { kind: 'cron'; expression: string; timezone: string; dialect?: 'extended' };

export interface RoutineRunSummary {
  runId: string;
  trigger: 'manual' | 'scheduled';
  /** `skipped` records the slots a `missedRun: 'skip'` routine missed; nothing ran. */
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled' | 'interrupted' | 'skipped';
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
  /** On a `skipped` run: how many slots were missed, from `slotAt` to `lastSlotAt`. */
  missedCount?: number;
  lastSlotAt?: number;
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
  /** What happens to slots missed while nothing was running. Omitted means `catch-up-one`: one late run. */
  missedRun?: 'catch-up-one' | 'skip';
  /** Opaque partition set by the host inside one scope; `null` when the host does not partition. */
  tenant?: string | null;
}

/** Consumers import this shared readiness contract independently of any host or UI. */
export type RoutineAvailability = { state: 'ready' | 'desktop-only' | 'assistant-off' | 'other-window' | 'error' };
