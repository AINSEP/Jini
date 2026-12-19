import type { RoutineAvailability as Availability, RoutineRow, RoutineRunSummary } from '@jini-ai/core/contracts/site/routines';
import type { RoutineCreateInput, RoutineStore, RoutineUpdateInput } from './routine-store.js';
import type { RoutineService } from './scheduler.js';
import type { Routine, RoutineRun } from './types.js';

export type RoutineActor = Readonly<{ principalId: string; workspaceId: string }>;
export type RoutineCommandAvailability = Availability['state'] | 'starting';
export type RoutineRefusal = Readonly<{
  ok: false;
  status: number;
  reason: string;
  message: string;
  availability?: RoutineCommandAvailability;
}>;

type Command = 'create' | 'update' | 'setEnabled' | 'delete';
type RefusalText = Pick<RoutineRefusal, 'reason' | 'message'>;
type NotReady = Exclude<RoutineCommandAvailability, 'ready'>;
type RoutineCommandOptions = { expectedRevision?: number | undefined };
type ActorAndId = { actor: RoutineActor; id: string };

export interface RoutineCommandsRequired {
  readonly store: Pick<RoutineStore, 'list' | 'get' | 'create' | 'update' | 'setEnabled' | 'delete' | 'listRuns'>;
  readonly service: Pick<RoutineService, 'rescheduleOne' | 'unschedule'> & {
    runNow(required: { readonly routineId: string }): Promise<{ projectId: string; conversationId: string; agentRunId: string }>;
  };
  readonly access: (required: { actor: RoutineActor }, optional?: Record<string, never>) => Promise<boolean>;
  readonly availability: () => RoutineCommandAvailability;
  readonly target: RoutineRow['target'];
  readonly refusals: Readonly<Record<NotReady | 'forbidden' | 'missing', RefusalText>>;
  readonly onCommandCommitted: (required: { kind: Command; routineId: string }, optional?: Record<string, never>) => unknown;
}

export interface RoutineCommandsOptions {
  readonly log?: (entry: { event: string; error: unknown; routineId: string }) => void;
}

const CONFIG_FIELDS = ['name', 'prompt', 'schedule', 'skillId', 'agentId', 'model', 'context'] as const;
const DRAFT_FIELDS = [...CONFIG_FIELDS, 'enabled'] as const;
const ROW_FIELDS = ['id', 'name', 'prompt', 'schedule', 'target', 'skillId', 'agentId', 'model', 'creatorId',
  'enabled', 'nextRunAt', 'revision', 'createdAt', 'updatedAt', 'missedRun'] as const;
const RUN_FIELDS = ['trigger', 'status', 'startedAt', 'completedAt', 'projectId', 'conversationId', 'agentRunId',
  'assistantMessageId', 'agentId', 'model', 'summary', 'error', 'errorCode', 'catchUp', 'slotAt', 'approvalState',
  'approvalSince', 'missedCount', 'lastSlotAt'] as const;

type Draft = Readonly<Partial<Record<(typeof DRAFT_FIELDS)[number], unknown>>>;
type Patch = Readonly<Partial<Record<(typeof CONFIG_FIELDS)[number], unknown>>>;

function pick<const Key extends string>(source: object, keys: readonly Key[]): Partial<Record<Key, unknown>> {
  const input = source as Record<string, unknown>;
  const selected: Partial<Record<Key, unknown>> = {};
  for (const key of keys) {
    // Omitted form fields preserve the existing value during a patch.
    if (input[key] !== undefined) selected[key] = input[key];
  }
  return selected;
}

export function toRunSummary(
  { run }: { run: RoutineRun | Readonly<Record<string, unknown>> },
  _optional: Record<string, never> = {},
): RoutineRunSummary {
  const record = run as Readonly<Record<string, unknown>>;
  const fields = pick(record, RUN_FIELDS);
  // SQL can return null for fields that the public contract represents as absent.
  for (const key of ['completedAt', 'summary', 'error', 'errorCode'] as const) {
    if (fields[key] === null) delete fields[key];
  }
  return { ...fields, runId: record.runId ?? record.id } as unknown as RoutineRunSummary;
}

function publicRow(routine: Routine): RoutineRow {
  return {
    ...pick(routine, ROW_FIELDS),
    lastRun: routine.lastRun ? toRunSummary({ run: routine.lastRun as unknown as Record<string, unknown> }) : null,
  } as unknown as RoutineRow;
}

function commandEffects(required: RoutineCommandsRequired, { log }: RoutineCommandsOptions) {
  function report(event: string, error: unknown, routineId: string): void {
    try { log?.({ event, error, routineId }); } catch { /* Diagnostics cannot undo a committed mutation. */ }
  }

  return (kind: Command, routineId: string, enabled: boolean) => {
    try {
      // Timers reflect committed data only, and deleting a definition leaves its active run alone.
      if (enabled) required.service.rescheduleOne({ routineId }, {});
      else required.service.unschedule({ routineId });
    } catch (error) { report('routine-schedule-after-commit-failed', error, routineId); }

    try {
      void Promise.resolve(required.onCommandCommitted({ kind, routineId }, {}))
        .catch(error => report('routine-commit-hook-failed', error, routineId));
    } catch (error) { report('routine-commit-hook-failed', error, routineId); }
  };
}

export function createRoutineCommands(required: RoutineCommandsRequired, options: RoutineCommandsOptions = {}) {
  const { store, service, target, refusals } = required;
  const missing = { ...refusals.missing, status: 404, ok: false } as const;
  const afterCommit = commandEffects(required, options);

  async function gate(actor: RoutineActor): Promise<RoutineRefusal | null> {
    // Untrusted callers must not learn readiness or cause any access to storage.
    if (!await required.access({ actor }, {})) return { ...refusals.forbidden, status: 403, ok: false };
    const availability = required.availability();
    if (availability === 'ready') return null;
    return { ...refusals[availability], status: 503, ok: false, availability };
  }

  function committed(kind: Command, routine: Routine | null) {
    // A vanished row is a refusal and triggers no scheduling.
    if (routine === null) return missing;
    afterCommit(kind, routine.id, routine.enabled);
    return { ok: true as const, routine: publicRow(routine) };
  }

  return {
    async list({ actor }: { actor: RoutineActor }, _optional: Record<string, never> = {}) {
      return await gate(actor) ?? {
        ok: true as const, availability: 'ready' as const, routines: (await store.list()).map(publicRow),
      };
    },
    async get({ actor, id }: ActorAndId, _optional: Record<string, never> = {}) {
      const denial = await gate(actor);
      if (denial) return denial;
      const routine = await store.get({ id });
      return routine ? { ok: true as const, routine: publicRow(routine) } : missing;
    },
    async create({ actor, draft }: { actor: RoutineActor; draft: Draft }, _optional: Record<string, never> = {}) {
      const denial = await gate(actor);
      if (denial) return denial;
      const { name, prompt, schedule, ...fields } = pick(draft, DRAFT_FIELDS);
      const input = { name, prompt, schedule, target } as RoutineCreateInput;
      return committed('create', await store.create(input, { ...(fields as Pick<RoutineCreateInput, "skillId" | "agentId" | "model" | "context" | "enabled">), creatorId: actor.principalId }));
    },
    async update({ actor, id, patch }: ActorAndId & { patch: Patch }, options: RoutineCommandOptions = {}) {
      return await gate(actor) ?? committed('update', await store.update({ id, patch: pick(patch, CONFIG_FIELDS) as RoutineUpdateInput },
        options.expectedRevision === undefined ? {} : { expectedRevision: options.expectedRevision }));
    },
    async setEnabled({ actor, id, enabled }: ActorAndId & { enabled: boolean }, options: RoutineCommandOptions = {}) {
      return await gate(actor) ?? committed('setEnabled', await store.setEnabled({ id, enabled },
        options.expectedRevision === undefined ? {} : { expectedRevision: options.expectedRevision }));
    },
    async delete({ actor, id }: ActorAndId, options: RoutineCommandOptions = {}) {
      const denial = await gate(actor);
      if (denial) return denial;
      // A missing or stale row must not unschedule a different committed revision.
      if (!await store.delete({ id }, options.expectedRevision === undefined ? {} : { expectedRevision: options.expectedRevision })) return missing;
      afterCommit('delete', id, false);
      return { ok: true as const };
    },
    async runNow({ actor, id }: ActorAndId, _optional: Record<string, never> = {}) {
      const denial = await gate(actor);
      if (denial) return denial;
      // Only known routines can launch from this surface.
      if (!await store.get({ id })) return missing;
      const { projectId, conversationId, agentRunId } = await service.runNow({ routineId: id });
      return { ok: true as const, run: { projectId, conversationId, agentRunId } };
    },
    async listRuns({ actor, id }: ActorAndId, options: { cursor?: string | null; limit?: number } = {}) {
      const denial = await gate(actor);
      if (denial) return denial;
      // Distinguish a missing routine from an existing routine with an empty history.
      if (!await store.get({ id })) return missing;
      const page = await store.listRuns({ routineId: id }, options);
      return { ok: true as const, runs: page.items.map(run => toRunSummary({ run })), nextCursor: page.nextCursor };
    },
  };
}

export type RoutineCommands = ReturnType<typeof createRoutineCommands>;
