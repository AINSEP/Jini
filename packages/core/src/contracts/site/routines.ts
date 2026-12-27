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

export interface RoutineJob { kind: string; input: unknown }
export interface RoutineLimits { timeMs?: number; tokens?: number; costMicros?: number }
export interface RoutineDelivery {
  channels: string[];
  severity: 'low' | 'normal' | 'high' | 'critical';
  meta?: Record<string, string>;
  /** Defaults to the job’s normal notification behavior. */
  notify?: 'always' | 'new-match';
}
/** An approved tool call and its reference input. Exact grants default to one call per run. */
export interface RoutineApprovedAction {
  toolId: string;
  input: Record<string, unknown>;
  /** Only host-declared top-level content fields may vary. All other input stays fixed. */
  varyingContent?: { fields: string[]; maxCallsPerRun: number };
}
export interface RoutineGrants {
  browser?: 'none' | 'read' | 'full';
  denyTools?: string[];
  actions?: RoutineApprovedAction[];
  /** For grants with varyingContent. Omitted means on. */
  allowContentChanges?: boolean;
}
export interface RoutineSpend {
  autoPay: boolean;
  capMicros?: number;
  currency?: string;
  per?: 'run' | 'day' | 'week' | 'month';
}
export interface RoutineAnchor { source: string; id: string; offsetMs: number }
export interface RoutineWarning { code: string; message: string }
export interface RoutineRunEntry {
  sequence: number;
  level: string;
  text: string;
  createdAt: number;
}

export interface RoutineJobFields {
  /** Omitted or null for routines backed by the legacy agent-prompt handler. */
  job?: RoutineJob | null;
  limits?: RoutineLimits | null;
  delivery?: RoutineDelivery | null;
  grants?: RoutineGrants | null;
  spend?: RoutineSpend | null;
  anchor?: RoutineAnchor | null;
  importIssue?: string | null;
  warnings?: RoutineWarning[] | null;
  approvalPending?: boolean;
}

export interface RoutineRunSummary {
  runId: string;
  trigger: 'manual' | 'scheduled';
  /** `skipped` records the slots a `missedRun: 'skip'` routine missed; nothing ran. */
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled' | 'interrupted' | 'skipped' | 'limited';
  startedAt: number;
  completedAt?: number;
  projectId?: string;
  conversationId?: string;
  agentRunId?: string;
  refs?: Record<string, string>;
  description?: { state: string; label: string; refs?: Record<string, string> };
  sequence?: number;
  tokens?: number;
  costMicros?: number;
  spentMicros?: number;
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

export interface RoutineRow extends RoutineJobFields {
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
