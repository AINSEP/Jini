import type { ToolActionGate, ToolSpendGate } from '@jini-ai/core';
import type { RoutineSchedule, RoutineJobFields, RoutineRunEntry } from "@jini-ai/core/contracts/site/routines";
import type { RoutineSpendLedger } from './spending.js';
export type { Weekday, RoutineSchedule, RoutineJob, RoutineJobFields, RoutineLimits, RoutineDelivery,
  RoutineApprovedAction, RoutineGrants, RoutineSpend, RoutineAnchor, RoutineWarning, RoutineRunEntry } from "@jini-ai/core/contracts/site/routines";
/**
 * Domain types for the routine scheduler ({@link ./scheduler.js}) and its HTTP-facing
 * CRUD+history counterpart, {@link RoutineStore} (`./routine-store.js`). Mirrors OD's
 * `apps/daemon/src/routines.ts` local type block field-for-field — that file's own header
 * comment already noted these types are "a local mirror... kept here so this service
 * typechecks under NodeNext," not a product coupling, so the port is a straight lift.
 */

/** `skipped` is a scheduler record, never a run: one row per reconcile for the slots a `missedRun: 'skip'` routine missed. */
export type RoutineRunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled' | 'interrupted' | 'skipped' | 'limited';

/**
 * What the durable scheduler does with slots that came due while nothing was running (sleep, a
 * stopped daemon), once they are past the grace period. `catch-up-one` runs one late run for all of
 * them (the behavior before this field existed). `skip` runs nothing and records one `skipped` run
 * with how many slots were missed; a missed `once` routine is then turned off.
 */
export type RoutineMissedRun = 'catch-up-one' | 'skip';

export type RoutineRunTrigger = 'manual' | 'scheduled';

export type RoutineCreatorKind = 'agent' | 'person';

/** Host owns the durable assistant hold and human approval; the scheduler only asks admission. */
export interface RoutineAgentPauseGate {
  agentWorkAllowed(required: Record<string, never>, optional?: Record<string, never>): Promise<boolean>;
}

export type RoutineProjectTarget = { mode: 'create_each_run' } | { mode: 'reuse'; projectId: string };

/** Opaque scope selection a routine's run inherits — generic ids only, no OD skill/plugin/MCP/connector vocabulary baked in beyond field names already this abstract in the origin. */
export interface RoutineContextSelection {
  skillIds?: string[];
  pluginIds?: string[];
  mcpServerIds?: string[];
  connectorIds?: string[];
}

export interface Routine extends RoutineJobFields {
  id: string;
  name: string;
  prompt: string;
  schedule: RoutineSchedule;
  target: RoutineProjectTarget;
  skillId: string | null;
  agentId: string | null;
  context: RoutineContextSelection;
  enabled: boolean;
  nextRunAt: number | null;
  lastRun: unknown;
  createdAt: number;
  updatedAt: number;
  revision?: number;
  creatorId?: string;
  /** Immutable provenance. Omitted legacy records retain their historical person-owned behavior. */
  createdByKind?: RoutineCreatorKind;
  model?: string | null;
  /** Omitted means `catch-up-one`. */
  missedRun?: RoutineMissedRun;
  /** Opaque, host-set partition inside one scope (for example an owner and workspace pair); never inferred from a caller. */
  tenant?: string | null;
}

export interface RoutineRun {
  id: string;
  routineId: string;
  trigger: RoutineRunTrigger;
  status: RoutineRunStatus;
  projectId?: string;
  conversationId?: string;
  agentRunId?: string;
  refs?: Record<string, string>;
  description?: { state: string; label: string; refs?: Record<string, string> };
  sequence?: number;
  tokens?: number;
  costMicros?: number;
  spentMicros?: number;
  startedAt: number;
  completedAt: number | null;
  summary: string | null;
  error: string | null;
  errorCode: string | null;
  catchUp?: boolean;
  slotAt?: number | null;
  holderId?: string;
  approvalState?: 'none' | 'waiting' | 'approved' | 'declined' | 'expired';
  approvalRef?: string | null;
  approvalSince?: number | null;
  assistantMessageId?: string | null;
  agentId?: string | null;
  model?: string | null;
  /** On a `skipped` run: how many slots were missed. `slotAt` is the first of them and `lastSlotAt` the last. */
  missedCount?: number;
  lastSlotAt?: number;
}

export interface RoutineRunHandlerStart {
  runId?: string;
  projectId: string;
  conversationId: string;
  agentRunId: string;
  completion: Promise<RoutineRunCompletion>;
  assistantMessageId?: string | null;
  prepare?: (run: RoutineRun) => void | Promise<void>;
  start?: () => void | Promise<void>;
  /**
   * Tear-down for the case where the handler returned a start handle but {@link RoutineService}
   * later reached `prepare()` and it failed — i.e. the routine_run row exists, prepare may have
   * partially mutated project/conversation/snapshot state, and the in-memory chat run still
   * needs to terminate as `canceled`. Callers MUST surface failures rather than swallow them
   * (the loser-retry path depends on it).
   */
  discard?: () => void;
  /**
   * Tear-down for the case where the run was NEVER durably inserted — either `insertRun()`
   * threw, or `insertRun()` returned `false` because a sibling daemon already won the scheduled
   * slot. Prepare has not run, so no project/conversation/snapshot writes need rolling back. The
   * in-memory chat run must also be removed from the registry instead of being finalized as
   * `canceled`, otherwise duplicate-loser slots would surface phantom canceled runs on a run
   * listing. Falls back to `discard` when the handler does not distinguish the two cases.
   */
  discardUnstarted?: () => void;
}

export type RoutineCancelSource = 'user' | 'shutdown' | 'lease_lost' | 'limit';

export interface RoutineRunCompletion {
  cancelSource?: RoutineCancelSource;
  status: RoutineRunStatus;
  summary?: string;
  error?: string;
  errorCode?: string | null;
}

export type RoutineRunHandler = (input: {
  routine: Routine;
  trigger: RoutineRunTrigger;
  startedAt: number;
  runId: string;
  catchUp?: boolean;
  slotAt?: number | null;
  actionGate?: ToolActionGate;
  spendGate?: ToolSpendGate;
}) => Promise<RoutineRunHandlerStart>;

/**
 * Storage port the scheduler ({@link ./scheduler.js}'s `RoutineService`) is injected with.
 * Deliberately synchronous — kept faithful to the OD original rather than converted to this
 * repo's usual async-port convention (see `event-log.ts`'s "ports are async-only from day one"
 * doc note): the scheduler's `setTimeout`-driven fire path and its race-safe scheduled-slot
 * claim (`ScheduledRunPersistenceError`) are exactly the "genuinely hard to get right" logic the
 * porting proposal (`ADS-memory/reports/proposals/
 * PROP-http-route-packs-automation-routines-2026-07-21.md`) flagged as "not something to
 * casually reinvent" — a mechanical sync-to-async conversion of every call site inside
 * `scheduleRoutineAt`'s timer callback risks introducing new races in exactly that logic for no
 * behavioral gain, since a real backing store can still satisfy this port synchronously (an
 * in-process cache kept warm by the separately-async {@link RoutineStore}) even when durable
 * writes underneath are async. Building that bridge is host-level integration wiring, not this
 * port's job — the same way `runs.ts`'s `onStarted` driver is host-supplied rather than built
 * into `RunLifecycle` itself.
 */
export interface RoutinePersistence {
  spendLedger?: RoutineSpendLedger;
  appendRunEntry?(entry: Omit<RoutineRunEntry, 'sequence'> & { runId: string }): void;
  getRun?(required: { id: string }): RoutineRun | null;
  listPendingDeliveryRuns?(): RoutineRun[];
  readReportedMatches?(required: { routineId: string }): readonly string[];
  /** Commit the keys only when clearing the pending checkpoint for a successful delivery. */
  updatePendingDelivery?(required: { id: string; patch: Partial<RoutineRun>; reportedMatchKeys?: readonly string[] }): void;
  list(): Routine[];
  insertRun(args: { readonly run: RoutineRun }, optionalArgs?: { scheduledSlotAt?: number; holderId?: string; now?: number }): boolean | void;
  updateRun(args: { readonly id: string; readonly patch: Partial<RoutineRun> }): void;
  getLatestRun(args: { readonly routineId: string }): RoutineRun | null;
}

export type ReconcileReason = 'start' | 'wake' | 'enable' | 'edit';
export type ClaimResult =
  | { claimed: true }
  | { claimed: false; reason: 'slot-moved' | 'disabled' | 'gone' | 'active-run' | 'lease-lost' };

export interface DurableRoutine extends Routine {
  revision: number;
  creatorId: string;
  createdByKind: RoutineCreatorKind;
  model: string | null;
}

export interface DurableRoutineRun extends RoutineRun {
  catchUp: boolean;
  slotAt: number | null;
  holderId: string;
  approvalState: 'none' | 'waiting' | 'approved' | 'declined' | 'expired';
  approvalRef: string | null;
  approvalSince: number | null;
  assistantMessageId: string | null;
}

export interface RoutineDurablePersistence extends RoutinePersistence {
  claimDueSlot(required: { routineId: string; expectedNextRunAt: number; nextRunAt: number | null;
    run: RoutineRun; holderId: string; now: number }, optional?: Record<string, never>): ClaimResult;
  setNextRunAt(required: { routineId: string; expected: number | null; nextRunAt: number | null;
    holderId: string; now: number }, optional?: Record<string, never>): boolean;
  /**
   * In one transaction, and only while `holderId` holds the lease and the routine is still enabled
   * at `expected`: insert the `skipped` run and move the routine to `nextRunAt`. A `null`
   * `nextRunAt` turns the routine off (a missed `once`). Returns whether it was written.
   */
  recordSkipped(required: { routineId: string; expected: number; nextRunAt: number | null; run: RoutineRun;
    holderId: string; now: number }, optional?: Record<string, never>): boolean;
  listInFlight(required: { excludeHolderId?: string }, optional?: Record<string, never>): RoutineRun[];
  markInterrupted(required: { runIds: string[]; now: number; holderId: string }, optional?: Record<string, never>): void;
  hasUpgradeRequest?(input: { holderId: string; now: number }): boolean;
  acquireLease(required: { holderId: string; now: number; ttlMs: number; holderVersion?: number }, optional?: Record<string, never>): boolean;
  releaseLease(required: { holderId: string }, optional?: Record<string, never>): void;
}
