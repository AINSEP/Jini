import { anchorCancellationRun } from './anchor-cancellation.js';
/**
 * `RoutineStore` — the CRUD + run-history persistence port for `@jini-ai/http-kit`'s routine routes.
 * Designed the same way `../event-log.js`'s `EventLog` is designed (that module's own doc
 * comment is the explicit template named by the porting proposal,
 * `ADS-memory/reports/proposals/PROP-http-route-packs-automation-routines-2026-07-21.md`): a
 * storage-agnostic interface plus an in-memory reference implementation, async-only from day one
 * (extraction-plan §2.6) so a durable SQLite adapter is a drop-in swap later without an
 * API break.
 *
 * No such port existed anywhere in this repo before this file — OD's own `routine.ts` route file
 * called eight raw `db.js` SQL functions directly (`getRoutine`/`insertRoutine`/`updateRoutine`/
 * `deleteRoutine`/`listRoutines`/`listRoutineRuns`/`getLatestRoutineRun`/`getRoutineRun`) against
 * `routines`/`routine_runs` tables that `3bdace890^:packages/sqlite/source-map.md` already documents as
 * explicitly out of scope for the db-barrel port. This is the missing design.
 *
 * **Deliberately separate from `./scheduler.js`'s `RoutinePersistence`, not a shared interface**,
 * matching OD's own architecture: OD itself used two different narrow ports over the same
 * conceptual `routine_runs` table — `RoutinePersistence.insertRun`/`updateRun` (injected into
 * `RoutineService`, the scheduler's write path for a routine actually firing) and `routine.ts`'s
 * own direct DB reads (the HTTP layer's read path for CRUD + run-history display). This port
 * mirrors that same split: `RoutineStore` owns Routine CRUD and *read-only* run history
 * (`listRuns`/`getLatestRun`); it does not write run records — that stays the scheduler's job via
 * its own separately-injected `RoutinePersistence`. A host wiring both together against one real
 * durable table (a future SQLite adapter) is host-level integration wiring, the same way
 * `runs.ts`'s `onStarted` driver is host-supplied rather than built into `RunLifecycle` itself —
 * not attempted here, out of this port's scope.
 */
import { randomUUID } from 'node:crypto';
import { ClientFacingError } from '@jini-ai/core/contracts/server';
import { pageFromArray, type ListPage } from '@jini-ai/core/list-page';
import type { Routine, RoutineContextSelection, RoutineMissedRun, RoutineProjectTarget, RoutineRun, RoutineSchedule, RoutineCreatorKind, RoutineJobFields, RoutineRunEntry } from './types.js';
import { assertRoutineSpend } from './spending.js';
import { assertRoutineEraseAllowed, type RoutineEraseRequest, type RoutineEraseResult } from './erase.js';

export interface RoutineCreateInput extends RoutineJobFields {
  readonly name: string;
  readonly prompt: string;
  readonly schedule: RoutineSchedule;
  readonly target: RoutineProjectTarget;
  readonly skillId?: string | null;
  readonly agentId?: string | null;
  readonly model?: string | null;
  readonly context?: RoutineContextSelection;
  /** @default true */
  readonly enabled?: boolean;
  /** @default 'catch-up-one' */
  readonly missedRun?: RoutineMissedRun;
}

export interface RoutineUpdateInput extends RoutineJobFields {
  readonly name?: string;
  readonly prompt?: string;
  readonly schedule?: RoutineSchedule;
  readonly target?: RoutineProjectTarget;
  readonly skillId?: string | null;
  readonly agentId?: string | null;
  readonly model?: string | null;
  readonly context?: RoutineContextSelection;
  readonly enabled?: boolean;
  readonly missedRun?: RoutineMissedRun;
}

/**
 * Storage-agnostic CRUD + read-only run-history port for routines. `@jini-ai/daemon` ships
 * {@link createInMemoryRoutineStore} as the reference implementation; a durable adapter
 * (a SQLite store, future work) implements the same interface.
 */
export interface RoutineListFilter {
  readonly kind?: string;
  readonly enabled?: boolean;
  readonly tenant?: string | null;
}

export interface RoutineStore {
  list(required?: RoutineListFilter, optional?: Record<string, never>): Promise<readonly Routine[]>;
  /** Host-only inventory for stores that keep deleted schedules for erasure. */
  listDeleted?(): Promise<readonly (Pick<Routine, 'id' | 'name' | 'prompt' | 'job' | 'delivery'> & { readonly deletedAt: number })[]>;
  /** Returns `null` when no routine with `id` exists — never throws for a missing id. */
  get(args: { readonly id: string }, optional?: Record<string, never>): Promise<Routine | null>;
  /** Assigns and returns the new routine's `id` — never supplied by the caller, matching `EventLog.append`'s cursor-assignment precedent. */
  /** `creatorId`, `createdByKind` and `tenant` are host-trusted provenance: a host sets them itself and never copies them from a caller's request. */
  create(requiredArgs: RoutineCreateInput, optionalArgs?: Pick<RoutineCreateInput, "skillId" | "agentId" | "model" | "context" | "enabled"> & { creatorId?: string; createdByKind?: RoutineCreatorKind; tenant?: string | null }): Promise<Routine>;
  /** Applies a partial patch and returns the updated routine, or `null` if `id` does not exist. */
  update(args: { readonly id: string; readonly patch: RoutineUpdateInput }, optional?: { expectedRevision?: number }): Promise<Routine | null>;
  /** Returns whether a routine with `id` existed (and was removed). */
  delete(args: { readonly id: string }, optional?: { expectedRevision?: number }): Promise<boolean>;
  /** Returns up to `limit` runs for `routineId`, newest first, with a `nextCursor` when older runs exist. Returns an empty last page for an unknown routine rather than throwing — mirrors `list()`'s empty-collection convention. A malformed `cursor` throws `ToolInputError`. */
  listRuns(required: { readonly routineId: string; readonly limit?: number }, optional?: { readonly cursor?: string | null; readonly limit?: number }): Promise<ListPage<RoutineRun>>;
  setEnabled(required: { id: string; enabled: boolean }, optional?: { expectedRevision?: number }): Promise<Routine | null>;
  /** Disable an anchored routine and record the calendar cancellation in the same write. */
  cancelAnchor?(required: { id: string; note: string }, optional?: { expectedRevision?: number }): Promise<Routine | null>;

  setApproval(required: { runId: string; state: NonNullable<RoutineRun['approvalState']> },
    optional?: { ref?: string; expectedRef?: string; since?: number }): Promise<void>;
  listRunEntries?(required: { runId: string }): Promise<readonly RoutineRunEntry[]>;
  /**
   * Erases stored personal text in one transaction: a deleted routine's name, prompt and job, and each
   * run's entries, summary and error. Safe to repeat; unknown ids are ignored. Refuses with `CONFLICT`
   * (`ROUTINE_ERASE_BLOCKED`), erasing nothing, while a named routine is not deleted or a run is unfinished.
   */
  erase?(required: RoutineEraseRequest): Promise<RoutineEraseResult>;
  /** Returns the most recently started run for `routineId`, or `null` if none has ever run. */
  getLatestRun(args: { readonly routineId: string }): Promise<RoutineRun | null>;
}

/**
 * The display-shaped run summary OD's own `routineDbRowToContract` embedded on `Routine.lastRun`
 * — a filtered/relabeled projection of a `RoutineRun` (its `id` renamed to `runId`; nullish
 * `completedAt`/`summary`/`error`/`errorCode` omitted entirely rather than included as `null`).
 * Kept as its own exported pure function (not inlined) so it is directly unit-testable, matching
 * this repo's "extract to a testable pure function" convention for awkward-to-cover branches.
 */
export function summarizeLastRun({ run }: { readonly run: RoutineRun | null }): Record<string, unknown> | null {
  if (!run) return null;
  return {
    runId: run.id,
    status: run.status,
    trigger: run.trigger,
    startedAt: run.startedAt,
    ...(run.completedAt == null ? {} : { completedAt: run.completedAt }),
    ...(run.summary ? { summary: run.summary } : {}),
    ...(run.error ? { error: run.error } : {}),
    ...(run.errorCode ? { errorCode: run.errorCode } : {}),
    ...definedRunFields({ run }),
  };
}

const DEFINED_RUN_KEYS = ['projectId', 'conversationId', 'agentRunId', 'tokens', 'costMicros', 'spentMicros', 'catchUp', 'slotAt', 'assistantMessageId', 'agentId', 'model', 'approvalState', 'approvalSince', 'missedCount', 'lastSlotAt'] as const;

function definedRunFields({ run }: { readonly run: RoutineRun }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of DEFINED_RUN_KEYS) {
    if (run[key] !== undefined) out[key] = run[key];
  }
  // Delivery checkpoints are operational state and may contain private notification content.
  const refs = { ...run.refs };
  delete refs.routineDeliveryPending;
  if (Object.keys(refs).length) out.refs = refs;
  if (run.projectId === undefined && run.sequence !== undefined) out.sequence = run.sequence;
  return out;
}

/**
 * `RoutineStore` plus two extra write hooks for run history that are deliberately NOT part of
 * the public {@link RoutineStore} contract (see this module's doc comment for why run-writing
 * stays out of the interface). Exposed as a concrete-type superset so:
 * 1. This module's own tests can seed `listRuns`/`getLatestRun` fixtures without a second store.
 * 2. A host bridging `./scheduler.js`'s `RoutinePersistence.insertRun`/`updateRun` calls into
 *    this same in-memory instance (so `RoutineStore`'s read side observes the scheduler's writes)
 *    has a documented, shape-matched target to forward them to.
 */
export interface InMemoryRoutineStore extends RoutineStore {
  /** Records a run — mirrors `RoutinePersistence.insertRun`'s signature minus the scheduled-slot claim (this reference store has no concept of a "slot," only a flat run history), returning `false` if `run.id` was already recorded. */
  recordRun(args: { readonly run: RoutineRun }): boolean;
  /** Patches a previously recorded run in place. A patch for an unknown `id` is a no-op, mirroring `RoutinePersistence.updateRun`'s own silent-no-op-on-unknown-id convention (see `./scheduler.js`'s `updateRun` call sites, none of which check a return value). */
  patchRun(args: { readonly id: string; readonly patch: Partial<RoutineRun> }): void;
}

/** Defensive deep clone so a caller mutating a returned `Routine` (its `context` array fields, `schedule`, or `target`) cannot corrupt this store's internal state — the store's only copy is never handed out by reference. */
function cloneRoutine(routine: Routine): Routine {
  return structuredClone(routine);
}

/**
 * The initial `Routine` for a create call: caller-omitted optional fields take their documented
 * defaults, and `nextRunAt`/`lastRun` start empty (the scheduler and run history own them).
 */
function buildRoutine(
  { input, id, createdAt }: { readonly input: RoutineCreateInput; readonly id: string; readonly createdAt: number },
  { creatorId, createdByKind = 'person', tenant }: { readonly creatorId?: string; readonly createdByKind?: RoutineCreatorKind; readonly tenant?: string | null } = {},
): Routine {
  return {
    id,
    name: input.name,
    prompt: input.prompt,
    schedule: input.schedule,
    target: input.target,
    skillId: input.skillId ?? null,
    agentId: input.agentId ?? null,
    ...definedOnly({ model: input.model, creatorId, missedRun: input.missedRun, tenant }),
    ...routineJobFields(input),
    createdByKind,
    context: input.context ?? {},
    enabled: input.enabled ?? true,
    nextRunAt: null,
    lastRun: null,
    createdAt: createdAt,
    updatedAt: createdAt,
    revision: 1,
  };
}

/** Applies only the fields the patch supplies (`undefined` means untouched, `null` clears), and stamps `updatedAt`. */
function applyRoutinePatch({ existing, patch, updatedAt }: { readonly existing: Routine; readonly patch: RoutineUpdateInput; readonly updatedAt: number }): Routine {
  return {
    ...existing,
    ...structuredClone(definedOnly(pickPatchFields(patch))),
    updatedAt,
    revision: (existing.revision ?? 0) + 1,
  };
}

/** Reject a stale edit before it can change the definition approved by the owner. */
export function assertRoutineRevision(row: Pick<Routine, 'revision'>, expectedRevision: number | undefined): void {
  if (expectedRevision !== undefined && row.revision !== expectedRevision) {
    throw new ClientFacingError({ apiError: {
      code: 'CONFLICT', message: 'Routine changed', details: { reason: 'ROUTINE_CHANGED' },
    } });
  }
}

const JOB_KEYS = ['job', 'limits', 'delivery', 'grants', 'spend', 'anchor', 'importIssue', 'warnings', 'approvalPending'] as const;

export function routineJobFields(input: RoutineJobFields): RoutineJobFields {
  return definedOnly(Object.fromEntries(JOB_KEYS.map((key) => [key, input[key]])));
}

const PATCH_KEYS = [...JOB_KEYS, 'name', 'prompt', 'schedule', 'target', 'skillId', 'agentId', 'model', 'context', 'enabled', 'missedRun'] as const;

/** Only the editable fields: a patch object that carries more (a creator, an id) changes nothing else. */
function pickPatchFields(patch: RoutineUpdateInput): RoutineUpdateInput {
  return Object.fromEntries(PATCH_KEYS.map((key) => [key, patch[key]]));
}

/** The entries whose value is not `undefined`: an omitted field stays untouched, while `null` still clears. */
function definedOnly<T extends object>(fields: T): Partial<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<T>;
}

/** A routine's runs, newest first; ties break by id so the order is deterministic. */
function runsForRoutine({ runs, routineId }: { readonly runs: readonly RoutineRun[]; readonly routineId: string }): RoutineRun[] {
  return runs
    .filter((run) => run.routineId === routineId)
    .sort((a, b) => b.startedAt - a.startedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function createInMemoryRunReaders({ runs }: { runs: RoutineRun[] }): Pick<InMemoryRoutineStore, 'listRuns' | 'getLatestRun'> {
  return {
    async listRuns({ routineId, limit = 20 }: { readonly routineId: string; readonly limit?: number }, optional: { readonly cursor?: string | null; readonly limit?: number } = {}): Promise<ListPage<RoutineRun>> {
      return pageFromArray({ rows: runsForRoutine({ runs, routineId }), limit: optional.limit ?? limit, cursor: optional.cursor ?? null, positionOf: (run) => [-run.startedAt, run.id], shape: ['number', 'string'] }, { list: `routine-runs:${routineId}` });
    },

    async getLatestRun({ routineId }: { readonly routineId: string }): Promise<RoutineRun | null> {
      return runsForRoutine({ runs, routineId })[0] ?? null;
    },

  };
}

export function matchesRoutineFilter(routine: Routine, { kind, enabled, tenant }: RoutineListFilter): boolean {
  // Unclassified older rows belong to the legacy handler and to no tenant.
  if (kind !== undefined && (routine.job?.kind ?? 'agent-prompt') !== kind) return false;
  if (tenant !== undefined && (routine.tenant ?? null) !== tenant) return false;
  return enabled === undefined || routine.enabled === enabled;
}

function createInMemoryRunMutations({ runs }: { runs: RoutineRun[] }): Pick<InMemoryRoutineStore, 'setApproval' | 'recordRun' | 'patchRun'> {
  return {
    async setApproval({ runId, state }, { ref, expectedRef, since } = {}) {
      const run = runs.find((r) => r.id === runId);
      if (run?.status !== 'running' || (expectedRef !== undefined && run.approvalRef !== expectedRef)) return;
      Object.assign(run, { approvalState: state, approvalRef: ref ?? run.approvalRef, approvalSince: since ?? run.approvalSince });
    },

    recordRun({ run }: { readonly run: RoutineRun }): boolean {
      if (runs.some((existing) => existing.id === run.id)) return false;
      runs.push(structuredClone({ ...run, sequence: runs.length + 1 }));
      return true;
    },

    patchRun({ id, patch }: { readonly id: string; readonly patch: Partial<RoutineRun> }): void {
      const run = runs.find((candidate) => candidate.id === id);
      if (run) Object.assign(run, structuredClone(patch));
    },
  };
}

/** `delete` already drops an in-memory routine, so only run text remains to erase; this store keeps no run entries. */
function eraseInMemory({ routines, runs, routineIds = [], runIds = [] }: RoutineEraseRequest & {
  readonly routines: ReadonlyMap<string, Routine>; readonly runs: readonly RoutineRun[];
}): RoutineEraseResult {
  const targets = runs.filter((run) => runIds.includes(run.id) || routineIds.includes(run.routineId));
  assertRoutineEraseAllowed({
    liveRoutineIds: routineIds.filter((id) => routines.has(id)),
    activeRunIds: targets.filter(isUnfinishedRun).map((run) => run.id),
  });
  const withText = targets.filter((run) => run.summary !== null || run.error !== null);
  for (const run of withText) Object.assign(run, { summary: null, error: null });
  return { routines: 0, runs: withText.length, runEntries: 0, upcomingNotices: 0 };
}

function isUnfinishedRun(run: RoutineRun): boolean {
  return run.status === 'queued' || run.status === 'running' || run.refs?.routineDeliveryPending !== undefined;
}

/**
 * Reference `RoutineStore` implementation: an in-process `Map` of routines plus a flat array of
 * runs, no durable copy — matching `createInMemoryEventLog`'s own scope (a real persistent
 * adapter is the storage owner's job).
 *
 * @complexity `get`/`create`/`update`/`delete` are O(1). `list` is O(n log n) (stable id-sort for
 * deterministic ordering). `listRuns`/`getLatestRun` are O(m log m) in the number of runs
 * recorded for the routine (m), since each sorts by `startedAt` descending on every call rather
 * than maintaining a secondary index — acceptable at this reference implementation's scale.
 */
export function createInMemoryRoutineStore(_requiredArgs: Record<string, never>, { now = Date.now, newId = randomUUID }: { now?: () => number; newId?: () => string } = {}): InMemoryRoutineStore {
  const routines = new Map<string, Routine>();
  const runs: RoutineRun[] = [];

  async function withLastRun(routine: Routine): Promise<Routine> {
    const latest = runsForRoutine({ runs, routineId: routine.id })[0] ?? null;
    return { ...cloneRoutine(routine), lastRun: summarizeLastRun({ run: latest }) };
  }

  return {
    async list(filter = {}): Promise<readonly Routine[]> {
      const rows = Array.from(routines.keys()).sort().map((id) => routines.get(id)!);
      return Promise.all(rows.filter((row) => matchesRoutineFilter(row, filter)).map(withLastRun));
    },

    async get({ id }: { readonly id: string }): Promise<Routine | null> {
      const routine = routines.get(id);
      return routine ? withLastRun(routine) : null;
    },

    async create(requiredArgs: RoutineCreateInput, optionalArgs: Pick<RoutineCreateInput, "skillId" | "agentId" | "model" | "context" | "enabled"> & { creatorId?: string; createdByKind?: RoutineCreatorKind; tenant?: string | null } = {}): Promise<Routine> {
      const createdAt = now();
      const { creatorId, createdByKind = 'person', tenant, ...fields } = optionalArgs;
      const input = { ...requiredArgs, ...fields };
      assertRoutineSpend(input.spend);
      const provenance = { createdByKind, ...(creatorId === undefined ? {} : { creatorId }), ...(tenant === undefined ? {} : { tenant }) };
      const routine = buildRoutine({ input, id: `routine-${newId()}`, createdAt }, provenance);
      routines.set(routine.id, structuredClone(routine));
      return withLastRun(routine);
    },

    async update({ id, patch }, { expectedRevision } = {}): Promise<Routine | null> {
      const existing = routines.get(id);
      if (!existing) return null;
      assertRoutineRevision(existing, expectedRevision);
      assertRoutineSpend(patch.spend);
      const updated = applyRoutinePatch({ existing, patch, updatedAt: now() });
      routines.set(id, updated);
      return withLastRun(updated);
    },

    async cancelAnchor({ id, note }, { expectedRevision } = {}) {
      const routine = routines.get(id);
      if (!routine?.anchor) return null;
      assertRoutineRevision(routine, expectedRevision);
      // Clearing the anchor makes a repeated deletion event idempotent.
      const at = now();
      const updated = applyRoutinePatch({ existing: routine, patch: { enabled: false, anchor: null }, updatedAt: at });
      runs.push(anchorCancellationRun({ id: newId(), routineId: id, note, now: at }));
      routines.set(id, updated);
      return withLastRun(updated);
    },

    async delete({ id }, { expectedRevision } = {}): Promise<boolean> {
      const existing = routines.get(id);
      if (existing === undefined) return false;
      assertRoutineRevision(existing, expectedRevision);
      return routines.delete(id);
    },

    async erase(required) { return eraseInMemory({ ...required, routines, runs }); },
    ...createInMemoryRunReaders({ runs }),
    async setEnabled({ id, enabled }, optional = {}) { return this.update({ id, patch: { enabled } }, optional); },
    ...createInMemoryRunMutations({ runs }),
  };
}
