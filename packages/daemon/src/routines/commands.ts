import { approvalText } from '@jini-ai/core/contracts/site/approval-i18n';
import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import type { RoutineAvailability as Availability, RoutineRow, RoutineRunSummary } from '@jini-ai/core/contracts/site/routines';
import { assertRoutineRevision, type RoutineCreateInput, type RoutineStore, type RoutineUpdateInput } from './routine-store.js';
import type { RoutineService } from './scheduler.js';
import type { Routine, RoutineRun } from './types.js';
import { ClientFacingError } from '@jini-ai/core/contracts/server';
import { JOB_CONFIG_FIELDS, assertRoutineResume, configuredRoutine, parseJobFields, routineApprovalRequired, withRoutineWarnings } from './job-configuration.js';
import { publicRoutineRefs } from './delivery.js';
import { RoutinePausedError } from './routine-errors.js';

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
export type RoutineCommandOptions = {
  expectedRevision?: number | undefined;
  /** `create` only. Trusted composition marks a routine an agent made, prompt-only ones included, so
   * the agent pause gate holds it. Never copy this from a request body. */
  createdByKind?: 'agent' | undefined;
  /** Trusted composition binds this callback to an existing exact-draft human confirmation. */
  agent?: {
    locale?: string;
    approve(required: { actor: RoutineActor; draft: RoutineCreateInput | RoutineUpdateInput; previous?: Routine }): Promise<boolean | { approved: true } | { approved: false; reason?: 'declined' | 'expired' }>;
  };
};
type ActorAndId = { actor: RoutineActor; id: string };

export interface RoutineCommandsRequired {
  readonly store: Pick<RoutineStore, 'list' | 'get' | 'create' | 'update' | 'setEnabled' | 'delete' | 'listRuns' | 'cancelAnchor'>;
  readonly service: Pick<RoutineService, 'rescheduleOne' | 'unschedule'> &
    Partial<Pick<RoutineService, 'jobHandler' | 'validateJob' | 'describeRun'>> & {
    runNow(required: { readonly routineId: string }): Promise<{ runId?: string; projectId?: string; conversationId?: string; agentRunId?: string }>;
  };
  readonly access: (required: { actor: RoutineActor }, optional?: Record<string, never>) => Promise<boolean>;
  readonly availability: () => RoutineCommandAvailability;
  readonly target: RoutineRow['target'];
  readonly tenant?: string | null;
  /** With `paused`, `runNow` returns it as a refusal for a held routine; without it the scheduler's
   * `RoutinePausedError` is thrown to the caller. */
  readonly refusals: Readonly<Record<NotReady | 'forbidden' | 'missing', RefusalText> & { paused?: RefusalText }>;
  readonly onCommandCommitted: (required: { kind: Command; routineId: string }, optional?: Record<string, never>) => unknown;
}

export interface RoutineCommandsOptions {
  readonly log?: (entry: { event: string; error: unknown; routineId: string }) => void;
  /** Pass the thrown value to `log` instead of its class and code. It can carry private input, so
   * only for a log the host keeps private. */
  readonly logOriginalErrors?: boolean;
}

const CONFIG_FIELDS = ['name', 'prompt', 'schedule', 'skillId', 'agentId', 'model', 'context', 'missedRun', ...JOB_CONFIG_FIELDS] as const;
const DRAFT_FIELDS = [...CONFIG_FIELDS, 'enabled'] as const;
const ROW_FIELDS = ['id', 'name', 'prompt', 'schedule', 'target', 'skillId', 'agentId', 'model', 'creatorId',
  'enabled', 'nextRunAt', 'revision', 'createdAt', 'updatedAt', 'missedRun', ...JOB_CONFIG_FIELDS, 'tenant', 'warnings', 'importIssue', 'approvalPending'] as const;
const RUN_FIELDS = ['trigger', 'status', 'startedAt', 'completedAt', 'projectId', 'conversationId', 'agentRunId',
  'assistantMessageId', 'agentId', 'model', 'summary', 'error', 'errorCode', 'catchUp', 'slotAt', 'approvalState',
  'approvalSince', 'missedCount', 'lastSlotAt', 'sequence', 'tokens', 'costMicros', 'spentMicros'] as const;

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
  const refs = publicRoutineRefs(record.refs as RoutineRun['refs']);
  return { ...fields, ...(refs ? { refs } : {}), runId: record.runId ?? record.id } as unknown as RoutineRunSummary;
}

function publicRow(routine: Routine): RoutineRow {
  return {
    ...pick(routine, ROW_FIELDS),
    lastRun: routine.lastRun ? toRunSummary({ run: routine.lastRun as unknown as Record<string, unknown> }) : null,
  } as unknown as RoutineRow;
}

function commandEffects(required: RoutineCommandsRequired, { log, logOriginalErrors = false }: RoutineCommandsOptions) {
  function report(event: string, error: unknown, routineId: string): void {
    // Command side effects can fail with private input in the exception.
    try { log?.({ event, error: logOriginalErrors ? error : describeErrorForLog({ err: error }), routineId }); } catch { /* Diagnostics cannot undo a committed mutation. */ }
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

function commandJobFields(draft: object): RoutineUpdateInput {
  const parsed = parseJobFields(draft);
  if (!parsed.ok) throw new ClientFacingError({ apiError: parsed.error });
  return parsed.value;
}

function withUpdatedWarnings(changes: RoutineUpdateInput, previous: Routine, service: RoutineCommandsRequired['service']): RoutineUpdateInput {
  // Changing metadata that doesn't affect the handler cannot make a removed handler editable again.
  if (!['job', 'grants', 'spend'].some(key => Object.hasOwn(changes, key))) return changes;
  const warnings = withRoutineWarnings({ ...previous, ...changes }, service, { validateInput: Object.hasOwn(changes, 'job') }).warnings;
  return warnings === undefined ? changes : { ...changes, warnings };
}

function approvalDenied(): RoutineRefusal {
  return { ok: false, status: 403, reason: 'ROUTINE_APPROVAL_REQUIRED', message: 'ROUTINE_APPROVAL_REQUIRED: approve this scheduled job change before saving it' };
}

async function approveChange(input: {
  actor: RoutineActor; draft: RoutineCreateInput | RoutineUpdateInput; previous?: Routine;
  service: RoutineCommandsRequired['service']; agent: RoutineCommandOptions['agent'];
}): Promise<RoutineRefusal | undefined> {
  const { actor, draft, previous, service, agent } = input;
  if (!agent || !routineApprovalRequired(draft, service, previous)) return;
  // The card and the pending write must not share mutable job input.
  const decision = await agent.approve(structuredClone({ actor, draft, ...(previous ? { previous } : {}) }));
  if (typeof decision !== 'object' || decision === null) {
    return decision === true ? undefined : approvalDenied();
  }
  if (decision.approved === true) return;
  return decision.reason === undefined ? approvalDenied() : approvalRefusal(decision.reason, agent.locale ?? 'en');
}

function approvalRefusal(reason: 'declined' | 'expired', locale: string): RoutineRefusal {
  if (reason === 'expired') {
    return { ok: false, status: 408, reason: 'ROUTINE_APPROVAL_EXPIRED', message: approvalText({ locale, key: 'Approval expired.' }) };
  }
  return { ok: false, status: 403, reason: 'ROUTINE_APPROVAL_DECLINED', message: approvalText({ locale, key: 'Approval was declined.' }) };
}

function routineCommandContext(required: RoutineCommandsRequired, options: RoutineCommandsOptions) {
  const { store, refusals } = required;
  const missing = { ...refusals.missing, status: 404, ok: false } as const;
  const afterCommit = commandEffects(required, options);

  async function gate(actor: RoutineActor): Promise<RoutineRefusal | null> {
    // Untrusted callers must not learn readiness or cause any access to storage.
    if (!await required.access({ actor }, {})) return { ...refusals.forbidden, status: 403, ok: false };
    const availability = required.availability();
    if (availability === 'ready') return null;
    return { ...refusals[availability], status: 503, ok: false, availability };
  }

  async function scopedRoutine(id: string): Promise<Routine | null> {
    const routine = await store.get({ id });
    // The host-selected tenant scopes identity operations as well as listing.
    if (required.tenant !== undefined && routine?.tenant !== required.tenant) return null;
    return routine;
  }

  function committed(kind: Command, routine: Routine | null) {
    // A vanished row is a refusal and triggers no scheduling.
    if (routine === null) return missing;
    afterCommit(kind, routine.id, routine.enabled);
    return { ok: true as const, routine: publicRow(routine) };
  }

  return { missing, afterCommit, gate, scopedRoutine, committed };
}

function creationOwner(
  { actor, input, tenant }: { actor: RoutineActor; input: RoutineCreateInput; tenant: RoutineCommandsRequired['tenant'] },
  options: RoutineCommandOptions = {},
) {
  return {
    creatorId: actor.principalId,
    ...(options.createdByKind === 'agent' || (options.agent && input.job) ? { createdByKind: 'agent' as const } : {}),
    ...(tenant === undefined ? {} : { tenant }),
  };
}

function bindRoutineWrites(required: RoutineCommandsRequired, { gate, scopedRoutine, missing, committed }: ReturnType<typeof routineCommandContext>) {
  const { store, service, target } = required;
  return {
    async create({ actor, draft }: { actor: RoutineActor; draft: Draft }, options: RoutineCommandOptions = {}) {
      const denial = await gate(actor);
      if (denial) return denial;
      const selected = pick(draft, DRAFT_FIELDS);
      const { name, prompt, schedule, ...fields } = options.agent ? structuredClone(selected) : selected;
      const input = withRoutineWarnings(configuredRoutine({ name, prompt, schedule, target, ...fields, ...commandJobFields(fields) } as RoutineCreateInput), service);
      const approval = await approveChange({ actor, draft: input, service, agent: options.agent });
      if (approval) return approval;
      // Check access again after an asynchronous card so revoked actors cannot commit.
      const currentDenial = options.agent && await gate(actor);
      if (currentDenial) return currentDenial;
      const legacyFields = pick(fields, ['skillId', 'agentId', 'model', 'context', 'enabled'] as const);
      return committed('create', await store.create(input, {
        ...legacyFields as Pick<RoutineCreateInput, 'skillId' | 'agentId' | 'model' | 'context' | 'enabled'>,
        ...creationOwner({ actor, input, tenant: required.tenant }, options),
      }));
    },
    async update({ actor, id, patch }: ActorAndId & { patch: Patch }, options: RoutineCommandOptions = {}) {
      const denial = await gate(actor);
      if (denial) return denial;
      const previous = await scopedRoutine(id);
      if (!previous) return missing;
      // Check the caller's precondition before asking about this snapshot.
      assertRoutineRevision(previous, options.expectedRevision);
      // Bind the write to the revision presented for approval, even if the caller omitted one.
      const revision = previous.revision;
      const selected = pick(patch, CONFIG_FIELDS);
      const picked = options.agent ? structuredClone(selected) : selected;
      const changes = { ...picked, ...commandJobFields(picked) } as RoutineUpdateInput;
      const updated = withUpdatedWarnings(changes, previous, service);
      const approval = await approveChange({ actor, draft: changes, previous, service, agent: options.agent });
      if (approval) return approval;
      const currentDenial = options.agent && await gate(actor);
      if (currentDenial) return currentDenial;
      return committed('update', await store.update({ id, patch: updated }, revision === undefined ? {} : { expectedRevision: revision }));
    },
    async setEnabled({ actor, id, enabled }: ActorAndId & { enabled: boolean }, options: RoutineCommandOptions = {}) {
      const denial = await gate(actor);
      if (denial) return denial;
      const current = enabled || required.tenant !== undefined ? await scopedRoutine(id) : undefined;
      if (required.tenant !== undefined && !current) return missing;
      assertRoutineResume(current);
      const revision = options.expectedRevision ?? current?.revision;
      return committed('setEnabled', await store.setEnabled({ id, enabled }, revision === undefined ? {} : { expectedRevision: revision }));
    },
  };
}

export function createRoutineCommands(required: RoutineCommandsRequired, options: RoutineCommandsOptions = {}) {
  const { store, service } = required;
  const context = routineCommandContext(required, options);
  const { afterCommit, gate, scopedRoutine, missing, committed } = context;
  return {
    async list({ actor }: { actor: RoutineActor }, _optional: Record<string, never> = {}) {
      return await gate(actor) ?? {
        ok: true as const, availability: 'ready' as const, routines: (await store.list(required.tenant === undefined ? undefined : { tenant: required.tenant })).map(publicRow),
      };
    },
    async get({ actor, id }: ActorAndId, _optional: Record<string, never> = {}) {
      const denial = await gate(actor);
      if (denial) return denial;
      const routine = await scopedRoutine(id);
      return routine ? { ok: true as const, routine: publicRow(routine) } : missing;
    },
    ...bindRoutineWrites(required, context),
    async cancelAnchor({ actor, id, note }: ActorAndId & { note: string }, options: RoutineCommandOptions = {}) {
      const denial = await gate(actor);
      if (denial) return denial;
      if (!store.cancelAnchor) {
        return { ok: false as const, reason: 'ROUTINE_ANCHOR_UNAVAILABLE', status: 503,
          message: 'ROUTINE_ANCHOR_UNAVAILABLE: this routine store cannot record anchor cancellations' };
      }
      if (required.tenant !== undefined && !await scopedRoutine(id)) return missing;
      const routine = await store.cancelAnchor({ id, note }, options.expectedRevision === undefined ? {} : { expectedRevision: options.expectedRevision });
      return committed('setEnabled', routine);
    },
    async delete({ actor, id }: ActorAndId, options: RoutineCommandOptions = {}) {
      const denial = await gate(actor);
      if (denial) return denial;
      if (required.tenant !== undefined && !await scopedRoutine(id)) return missing;
      // A missing or stale row must not unschedule a different committed revision.
      if (!await store.delete({ id }, options.expectedRevision === undefined ? {} : { expectedRevision: options.expectedRevision })) return missing;
      afterCommit('delete', id, false);
      return { ok: true as const };
    },
    async runNow({ actor, id }: ActorAndId, _optional: Record<string, never> = {}) {
      const denial = await gate(actor);
      if (denial) return denial;
      // Only known routines can launch from this surface.
      const routine = await scopedRoutine(id);
      if (!routine) return missing;
      try {
        const { runId, projectId, conversationId, agentRunId } = await service.runNow({ routineId: id });
        return { ok: true as const, run: routine.job ? { runId } : { projectId, conversationId, agentRunId } };
      } catch (error) {
        const { paused } = required.refusals;
        if (paused && error instanceof RoutinePausedError) return { ...paused, status: 503, ok: false as const };
        throw error;
      }
    },
    async listRuns({ actor, id }: ActorAndId, options: { cursor?: string | null; limit?: number } = {}) {
      const denial = await gate(actor);
      if (denial) return denial;
      // Distinguish a missing routine from an existing routine with an empty history.
      const routine = await scopedRoutine(id);
      if (!routine) return missing;
      const page = await store.listRuns({ routineId: id }, options);
      const runs = await Promise.all(page.items.map(async run => {
        const summary = toRunSummary({ run });
        const description = routine.job && await service.describeRun?.({ kind: routine.job.kind, run: summary });
        return description ? { ...summary, description } : summary;
      }));
      return { ok: true as const, runs, nextCursor: page.nextCursor };
    },
  };
}

export type RoutineCommands = ReturnType<typeof createRoutineCommands>;
