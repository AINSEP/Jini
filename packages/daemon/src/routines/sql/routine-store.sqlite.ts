import { withPrivateCause } from '@jini-ai/core/redaction';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ToolInputError } from '@jini-ai/core';
import { ClientFacingError } from '@jini-ai/core/contracts/server';
import { observeNativeSqlite, type NativeSqliteObservability, type SqliteDb } from '@jini-ai/core/contracts/storage';
import type { RoutineStore, RoutineCreateInput, RoutineUpdateInput } from '../routine-store.js';
import { anchorCancellationRun } from '../anchor-cancellation.js';
import { assertRoutineRevision, matchesRoutineFilter, summarizeLastRun } from '../routine-store.js';
import type { ClaimResult, DurableRoutine, DurableRoutineRun, RoutineDurablePersistence, RoutineRun, RoutineRunEntry } from '../types.js';
import { assertRoutineSpend } from '../spending.js';
import { createSqliteRoutineSpendLedger } from './spend-ledger.js';
import { decodeJobFields, decodeRoutineContext, encodeJobFields, encodeRoutineContext, mergeJobFields, type StoredJobFields } from './job-columns.js';
import { prepareListDeletedRoutines, prepareRoutineErase } from './erase.js';
import { prepareHistoryRetention, type RoutineHistoryRetention } from './history-retention.js';
import { mergeReportedMatches } from '../reported-matches.js';
import { nextRunAtForSchedule } from '../schedule.js';
import { JINI_ROUTINES_LEDGER_TABLE, JINI_ROUTINES_MIGRATIONS } from './migrations/index.js';
export { createSqliteRoutineAheadLedger } from './ahead-ledger.js';
export { SQLITE_ROUTINE_REPORTED_MATCHES_SCHEMA } from './migrations/0005_jini_routine_reported_matches.js';
export { SQLITE_ROUTINE_AHEAD_SCHEMA } from './migrations/0004_jini_routine_ahead.js';
export { SQLITE_ROUTINES_SCHEMA } from './migrations/0001_jini_routines_v1.js';
export { SQLITE_ROUTINE_CREATOR_KIND_SCHEMA } from './migrations/0002_jini_routine_creator_kind.js';
export { SQLITE_ROUTINE_JOBS_SCHEMA } from './migrations/0003_jini_routine_jobs.js';
export { JINI_ROUTINES_LEDGER_TABLE, JINI_ROUTINES_MIGRATIONS, migrateJiniRoutines, pinnedChecksum } from './migrations/index.js';

function assertMigrationHistory({ db, schemaSetup }: { db: SqliteDb; schemaSetup: string }, _optional = {}): void {
  const history = db.prepare<[], { id: string; checksum: string }>(`SELECT id, checksum FROM ${JINI_ROUTINES_LEDGER_TABLE} ORDER BY id`).all();
  if (schemaSetup !== 'host' || history.length !== JINI_ROUTINES_MIGRATIONS.length || history.some((row, index) =>
    row.id !== JINI_ROUTINES_MIGRATIONS[index]?.id || row.checksum !== JINI_ROUTINES_MIGRATIONS[index]?.checksum)) {
    throw new Error('Routine migration history mismatch');
  }
}

const pick = <T>(patched: T | undefined, current: T): T => (patched === undefined ? current : patched);
const orNull = <T>(value: T | undefined): T | null => value ?? null;
// Existing NOT NULL identifier columns store a sentinel for the absent IDs on host jobs.
const MISSING_RUN_ID = '\u0000';
const PENDING_DELIVERY = "json_type(refs_json,'$.routineDeliveryPending')='text'";
const RUN_COLUMNS = `id,routine_id AS routineId,trigger,status,catch_up AS catchUp,slot_at AS slotAt,holder_id AS holderId,
  project_id AS projectId,conversation_id AS conversationId,agent_run_id AS agentRunId,
  assistant_message_id AS assistantMessageId,agent_id AS agentId,model,started_at AS startedAt,
  completed_at AS completedAt,summary,error,error_code AS errorCode,approval_state AS approvalState,
  approval_ref AS approvalRef,approval_since AS approvalSince,missed_count AS missedCount,last_slot_at AS lastSlotAt,
  refs_json AS refs,sequence,tokens,cost_micros AS costMicros,spent_micros AS spentMicros`;

/** The jini_routine_runs INSERT parameters, in column order; absent optional fields store NULL. */
function runInsertParams(scope: string, run: RoutineRun) {
  return [scope, run.id, run.routineId, run.trigger, run.status, Number(run.catchUp ?? false), orNull(run.slotAt),
    run.holderId, run.projectId ?? MISSING_RUN_ID, run.conversationId ?? MISSING_RUN_ID, run.agentRunId ?? MISSING_RUN_ID, orNull(run.assistantMessageId),
    orNull(run.agentId), orNull(run.model), run.startedAt, run.completedAt, run.summary, run.error, run.errorCode,
    run.approvalState ?? 'none', orNull(run.approvalRef), orNull(run.approvalSince), orNull(run.missedCount), orNull(run.lastSlotAt),
    encodeRefs(run.refs), orNull(run.tokens), orNull(run.costMicros), orNull(run.spentMicros)] as const;
}

/** The jini_routines INSERT parameters for a new routine, in column order. */
function routineInsertParams({ scope, id, input, creatorId, createdByKind, tenant, time }: {
  scope: string; id: string; input: RoutineCreateInput; creatorId: string; createdByKind: string; tenant: string | null; time: number;
}) {
  const enabled = input.enabled ?? true;
  const next = enabled ? orNull(nextRunAtForSchedule({ schedule: input.schedule }, { now: new Date(time) })?.getTime()) : null;
  return [scope, id, input.name, input.prompt, JSON.stringify(input.schedule), JSON.stringify(input.target), orNull(input.skillId),
    orNull(input.agentId), orNull(input.model), encodeRoutineContext(input.context ?? {}, input), creatorId, createdByKind, Number(enabled), next,
    input.missedRun ?? 'catch-up-one', tenant, ...encodeJobFields(input), time, time] as const;
}

function updatedNextRunAt(row: DurableRoutine, patch: RoutineUpdateInput, now: () => number): number | null {
  const enabled = patch.enabled ?? row.enabled;
  if (enabled === row.enabled && (patch.schedule === undefined || isDeepStrictEqual(patch.schedule, row.schedule))) return row.nextRunAt;
  return enabled ? nextRunAtForSchedule({ schedule: patch.schedule ?? row.schedule }, { now: new Date(now()) })?.getTime() ?? null : null;
}

type RunsPosition = { s: number; i: string };

/** Decodes an opaque history cursor; any malformed cursor is the same client error. */
function decodeRunsCursor(cursor: string, routineId: string): RunsPosition {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error();
    const decoded = Buffer.from(cursor, 'base64url');
    if (decoded.toString('base64url') !== cursor) throw new Error();
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded));
    if (!hasRunsCursorScope(value, routineId) || !Number.isSafeInteger(value.s)
      || typeof value.i !== 'string' || !value.i) throw new Error();
    return value;
  } catch (cause) { throw withPrivateCause({ error: new ToolInputError({ message: 'Invalid routine history cursor' }), cause }); }
}

function hasRunsCursorScope(value: { routine?: unknown } | null, routineId: string): boolean {
  if (!value) return false;
  const fields = Object.keys(value).sort().join(',');
  // Legacy history cursors have no routine, and remain usable during an upgrade.
  return fields === 'i,s' || (fields === 'i,routine,s' && value.routine === routineId);
}

function isBeforePosition(run: DurableRoutineRun, position: RunsPosition | undefined): boolean {
  return !position || run.startedAt < position.s || (run.startedAt === position.s && run.id < position.i);
}

function encodeRunsCursor(last: DurableRoutineRun, routineId: string): string {
  return Buffer.from(JSON.stringify({ s: last.startedAt, i: last.id, routine: routineId })).toString('base64url');
}

type NumericRunFields = 'missedCount' | 'lastSlotAt' | 'sequence' | 'tokens' | 'costMicros' | 'spentMicros';
type StoredRun = Omit<DurableRoutineRun, 'catchUp' | 'refs' | NumericRunFields> &
  Record<NumericRunFields, number | null> & { catchUp: number; refs: string | null };

function encodeRefs(refs: RoutineRun['refs']): string | null {
  return refs === undefined ? null : JSON.stringify(refs);
}

/** The skip window columns exist only on `skipped` runs; other runs read back without the keys, as before 0003. */
function storedRunToRun({ catchUp, refs, missedCount, lastSlotAt, sequence, tokens, costMicros, spentMicros,
  projectId, conversationId, agentRunId, ...run }: StoredRun): DurableRoutineRun {
  const numbers = { missedCount, lastSlotAt, sequence, tokens, costMicros, spentMicros };
  const identifiers = { projectId, conversationId, agentRunId };
  return { ...run, catchUp: Boolean(catchUp),
    ...Object.fromEntries(Object.entries(numbers).filter(([, value]) => value !== null)),
    ...Object.fromEntries(Object.entries(identifiers).filter(([, value]) => value !== MISSING_RUN_ID)),
    ...(refs === null ? {} : { refs: JSON.parse(refs) }) };
}

function prepareRoutineReaders({ db, scope }: { db: SqliteDb; scope: string }) {
  const rows = db.prepare<[string], Omit<DurableRoutine, 'schedule' | 'target' | 'context' | 'enabled' | keyof StoredJobFields> &
    StoredJobFields & { schedule: string; target: string; context: string; enabled: number }>(`SELECT id,name,prompt,schedule,target,
      skill_id AS skillId,agent_id AS agentId,model,context,creator_id AS creatorId,created_by_kind AS createdByKind,enabled,next_run_at AS nextRunAt,
      missed_run AS missedRun,tenant,revision,created_at AS createdAt,updated_at AS updatedAt,job_json AS job,
      limits_json AS limits,delivery_json AS delivery,grants_json AS grants,spend_json AS spend,anchor_json AS anchor,import_issue AS importIssue
      FROM jini_routines WHERE scope=? AND deleted_at IS NULL ORDER BY created_at,id`);
  const runRows = db.prepare<[string, string], StoredRun>(`SELECT ${RUN_COLUMNS}
    FROM jini_routine_runs WHERE scope=? AND routine_id=? ORDER BY started_at DESC,id DESC`);
  const listRuns = (routineId: string): DurableRoutineRun[] => runRows.all(scope, routineId).map(storedRunToRun);
  const getLatest = (routineId: string) => {
    const latest = runRows.get(scope, routineId);
    return latest ? storedRunToRun(latest) : null;
  };
  const list = (): DurableRoutine[] => rows.all(scope).map((row) => {
    const { job, limits, delivery, grants, spend, anchor, importIssue, context, ...r } = row;
    return { ...r, schedule: JSON.parse(r.schedule), target: JSON.parse(r.target), enabled: Boolean(r.enabled),
      ...decodeRoutineContext(context), ...decodeJobFields({ job, limits, delivery, grants, spend, anchor, importIssue }),
      lastRun: summarizeLastRun({ run: getLatest(r.id) }) };
  });
  return { list, listRuns, getLatest };
}

function prepareRunStatements({ db, scope, prune }: { db: SqliteDb; scope: string; prune: (routineId: string) => void }) {
  const lease = db.prepare<[string, string, number], { holder_id: string }>(
    'SELECT holder_id FROM jini_routine_leases WHERE scope=? AND holder_id=? AND expires_at>?');
  const insert = db.prepare(`INSERT INTO jini_routine_runs (scope,id,routine_id,trigger,status,catch_up,slot_at,holder_id,
    project_id,conversation_id,agent_run_id,assistant_message_id,agent_id,model,started_at,completed_at,summary,error,error_code,
    approval_state,approval_ref,approval_since,missed_count,last_slot_at,refs_json,tokens,cost_micros,spent_micros,sequence)
    VALUES (${Array(28).fill('?').join(',')},(SELECT COALESCE(MAX(sequence),0)+1 FROM jini_routine_runs WHERE scope=?))`);
  const advance = db.prepare(`UPDATE jini_routines SET next_run_at=? WHERE scope=? AND id=? AND deleted_at IS NULL
    AND next_run_at IS ? AND enabled=1`);
  const active = db.prepare<[string, string], { id: string }>("SELECT id FROM jini_routine_runs WHERE scope=? AND routine_id=? AND status IN ('queued','running')");
  const duplicate = db.prepare<[string, string, number], { id: string }>(
    "SELECT id FROM jini_routine_runs WHERE scope=? AND routine_id=? AND trigger='scheduled' AND slot_at=?");
  const insertRun = (run: RoutineRun) => {
    // Each caller holds an immediate transaction so sequence allocation and the slot claim commit together.
    insert.run(...runInsertParams(scope, run), scope);
    prune(run.routineId);
  };
  return { lease, advance, active, duplicate, prune, insertRun };
}

type RoutineReaders = ReturnType<typeof prepareRoutineReaders>;
type RunStatements = ReturnType<typeof prepareRunStatements>;

function prepareDueSlotClaim({ db, scope, list, statements }: { db: SqliteDb; scope: string; list: RoutineReaders['list']; statements: RunStatements }) {
  const { lease, advance, active, duplicate, insertRun } = statements;
  const slotRejection = (routine: DurableRoutine | undefined, input: Parameters<RoutineDurablePersistence['claimDueSlot']>[0]): 'gone' | 'disabled' | 'slot-moved' | null => {
    if (!routine) return 'gone';
    if (!routine.enabled) return 'disabled';
    if (routine.nextRunAt !== input.expectedNextRunAt) return 'slot-moved';
    return duplicate.get(scope, input.routineId, input.expectedNextRunAt) ? 'slot-moved' : null;
  };
  return db.transaction((input: Parameters<RoutineDurablePersistence['claimDueSlot']>[0]): ClaimResult => {
    if (!lease.get(scope, input.holderId, input.now)) return { claimed: false, reason: 'lease-lost' };
    const routine = list().find((r) => r.id === input.routineId);
    const rejected = slotRejection(routine, input);
    if (rejected || !routine) return { claimed: false, reason: rejected ?? 'gone' };
    advance.run(input.nextRunAt, scope, routine.id, input.expectedNextRunAt);
    if (active.get(scope, routine.id)) return { claimed: false, reason: 'active-run' };
    insertRun({ ...input.run, holderId: input.holderId });
    return { claimed: true };
  });
}

/** Writes a skipped run and moves its routine past the missed slots, or turns a missed once routine off, together. */
function prepareSkipRecord({ db, scope, statements }: { db: SqliteDb; scope: string; statements: RunStatements }) {
  const { lease, advance, insertRun } = statements;
  const disable = db.prepare(`UPDATE jini_routines SET enabled=0,next_run_at=NULL,revision=revision+1,updated_at=?
    WHERE scope=? AND id=? AND deleted_at IS NULL AND next_run_at IS ? AND enabled=1`);
  return db.transaction((input: Parameters<RoutineDurablePersistence['recordSkipped']>[0]): boolean => {
    if (!lease.get(scope, input.holderId, input.now)) return false;
    const moved = input.nextRunAt === null
      ? disable.run(input.now, scope, input.routineId, input.expected)
      : advance.run(input.nextRunAt, scope, input.routineId, input.expected);
    if (Number(moved.changes) !== 1) return false;
    insertRun({ ...input.run, holderId: input.holderId });
    return true;
  });
}

function prepareRoutineUpdate({ db, scope, list, now }: { db: SqliteDb; scope: string; list: RoutineReaders['list']; now: () => number }) {
  return db.transaction(({ id, patch }: { id: string; patch: RoutineUpdateInput }, { expectedRevision }: { expectedRevision?: number }) => {
    const row = list().find((r) => r.id === id);
    if (!row) return null;
    assertRoutineRevision(row, expectedRevision);
    assertRoutineSpend(patch.spend);
    const fields = mergeJobFields(row, patch);
    const schedule = patch.schedule ?? row.schedule;
    const enabled = patch.enabled ?? row.enabled;
    const next = updatedNextRunAt(row, patch, now);
    db.prepare(`UPDATE jini_routines SET name=?,prompt=?,schedule=?,target=?,skill_id=?,agent_id=?,model=?,context=?,enabled=?,
      missed_run=?,next_run_at=?,job_json=?,limits_json=?,delivery_json=?,grants_json=?,spend_json=?,anchor_json=?,import_issue=?,revision=revision+1,updated_at=? WHERE scope=? AND id=? AND deleted_at IS NULL`).run(
      patch.name ?? row.name, patch.prompt ?? row.prompt, JSON.stringify(schedule), JSON.stringify(patch.target ?? row.target),
      pick(patch.skillId, row.skillId), pick(patch.agentId, row.agentId),
      pick(patch.model, row.model), encodeRoutineContext(patch.context ?? row.context, fields), Number(enabled),
      patch.missedRun ?? row.missedRun, next, ...encodeJobFields(fields), now(), scope, id);
    return list().find((r) => r.id === id)!;
  });
}

function createRoutineMutationMethods({ db, scope, list, now, newId, update }: {
  db: SqliteDb; scope: string; list: RoutineReaders['list']; now: () => number; newId: () => string;
  update: ReturnType<typeof prepareRoutineUpdate>;
}): Pick<RoutineStore, 'create' | 'update' | 'setEnabled' | 'delete'> {
  return {
    async create(required: RoutineCreateInput, { creatorId, createdByKind = 'person', tenant = null, ...options } = {}) {
      if (!creatorId) throw new ClientFacingError({ apiError: { code: 'UNAUTHORIZED', message: 'A trusted creator is required' } });
      const input = { ...required, ...options };
      assertRoutineSpend(input.spend);
      return db.transaction(() => {
        const id = `routine-${newId()}`;
        db.prepare(`INSERT INTO jini_routines (scope,id,name,prompt,schedule,target,skill_id,agent_id,model,context,creator_id,created_by_kind,
          enabled,next_run_at,missed_run,tenant,job_json,limits_json,delivery_json,grants_json,spend_json,anchor_json,import_issue,
          revision,created_at,updated_at,deleted_at) VALUES (${Array(23).fill('?').join(',')},1,?,?,NULL)`).run(
          ...routineInsertParams({ scope, id, input, creatorId, createdByKind, tenant, time: now() }));
        return list().find((r) => r.id === id)!;
      }).immediate();
    },
    async update(required, optional = {}) { return update.immediate(required, optional); },
    async setEnabled({ id, enabled }, optional = {}) { return update.immediate({ id, patch: { enabled } }, optional); },
    async delete({ id }, { expectedRevision } = {}) {
      return db.transaction(() => {
        const row = list().find((r) => r.id === id);
        if (!row) return false;
        assertRoutineRevision(row, expectedRevision);
        db.prepare('UPDATE jini_routines SET deleted_at=?,enabled=0,next_run_at=NULL,revision=revision+1,updated_at=? WHERE scope=? AND id=?').run(now(), now(), scope, id);
        return true;
      }).immediate();
    },
  };
}

function createRoutineHistoryMethods({ db, scope, listRuns }: {
  db: SqliteDb; scope: string; listRuns: RoutineReaders['listRuns'];
}): Pick<RoutineStore, 'listRuns' | 'getLatestRun' | 'setApproval' | 'listRunEntries'> {
  return {
    async listRuns({ routineId, limit: legacyLimit }, { cursor, limit = legacyLimit ?? 20 } = {}) {
      const position = cursor == null ? undefined : decodeRunsCursor(cursor, routineId);
      if (!Number.isSafeInteger(limit) || limit < 1) throw new ToolInputError({ message: 'Invalid routine history limit' });
      const size = Math.min(50, limit);
      const found = listRuns(routineId).filter((r) => isBeforePosition(r, position));
      const items = found.slice(0, size).map(historyRun);
      const last = items.at(-1);
      return { items, nextCursor: found.length > size && last ? encodeRunsCursor(last, routineId) : null };
    },
    async getLatestRun({ routineId }) {
      const run = listRuns(routineId)[0];
      return run ? historyRun(run) : null;
    },
    async listRunEntries({ runId }) {
      return db.prepare<[string, string], RoutineRunEntry>(`SELECT sequence,level,text,created_at AS createdAt
        FROM jini_routine_run_entries WHERE scope=? AND run_id=? ORDER BY sequence`).all(scope, runId);
    },
    async setApproval({ runId, state }, { ref, expectedRef, since } = {}) {
      if (state !== 'waiting' && expectedRef === undefined) return;
      db.transaction(() => {
        db.prepare(`UPDATE jini_routine_runs SET approval_state=:state,approval_ref=COALESCE(:ref,approval_ref),
          approval_since=COALESCE(:since,approval_since) WHERE scope=? AND id=? AND status='running'
          AND (:expectedRef IS NULL OR approval_ref = :expectedRef)`).run(
          { state, ref: ref ?? null, since: since ?? null, expectedRef: expectedRef ?? null }, scope, runId);
      }).immediate();
    },
  };
}

function historyRun({ refs, ...run }: DurableRoutineRun): DurableRoutineRun {
  const publicRefs = { ...refs };
  delete publicRefs.routineDeliveryPending;
  // A skipped legacy run has an established history representation without a sequence.
  if (run.status === 'skipped' && run.projectId !== undefined) delete run.sequence;
  return Object.keys(publicRefs).length ? { ...run, refs: publicRefs } : run;
}

const RUN_PATCH_COLUMNS: Record<string, string> = {
  status: 'status', projectId: 'project_id', conversationId: 'conversation_id', agentRunId: 'agent_run_id',
  assistantMessageId: 'assistant_message_id', agentId: 'agent_id', model: 'model', completedAt: 'completed_at',
  summary: 'summary', error: 'error', errorCode: 'error_code', refs: 'refs_json',
  tokens: 'tokens', costMicros: 'cost_micros', spentMicros: 'spent_micros',
};

function updateRecordedRun({ db, scope, prune, required, pending = false }: {
  db: SqliteDb; scope: string; prune: RunStatements['prune']; pending?: boolean;
  required: Parameters<NonNullable<RoutineDurablePersistence['updatePendingDelivery']>>[0];
}): void {
  const { id, patch } = required;
  const entries = Object.entries(patch).filter(([key, value]) => RUN_PATCH_COLUMNS[key] !== undefined && value !== undefined);
  if (!entries.length) return;
  const assignments = entries.map(([key]) => `${RUN_PATCH_COLUMNS[key]}=?`).join(',');
  db.transaction(() => {
    // Late retries may update a finalized run only while its durable delivery checkpoint exists.
    const condition = pending ? PENDING_DELIVERY : "status IN ('queued','running')";
    const result = db.prepare(`UPDATE jini_routine_runs SET ${assignments}
      WHERE scope=? AND id=? AND ${condition}`).run(
      ...entries.map(([key, value]) => key === 'refs' ? JSON.stringify(value) : value), scope, id);
    if (Number(result.changes) === 0) return;
    if (patch.status && !['queued', 'running'].includes(patch.status)) {
      db.prepare("UPDATE jini_routine_runs SET approval_state='expired' WHERE scope=? AND id=? AND approval_state='waiting'").run(scope, id);
      const row = db.prepare<[string, string], { routine_id: string }>('SELECT routine_id FROM jini_routine_runs WHERE scope=? AND id=?').get(scope, id);
      if (row) finishRoutineHistory({ db, scope, routineId: row.routine_id, prune, keys: required.reportedMatchKeys });
    }
  }).immediate();
}

function finishRoutineHistory({ db, scope, routineId, prune, keys }: {
  db: SqliteDb; scope: string; routineId: string; prune: RunStatements['prune']; keys?: readonly string[] | undefined;
}): void {
  // The delivery checkpoint and its reported keys change in the same transaction.
  if (keys?.length) {
    const read = readReportedMatches(db, scope, routineId);
    db.prepare('UPDATE jini_routines SET reported_match_keys=? WHERE scope=? AND id=?')
      .run(JSON.stringify(mergeReportedMatches(read, keys)), scope, routineId);
  }
  prune(routineId);
}

function readReportedMatches(db: SqliteDb, scope: string, routineId: string): readonly string[] {
  const row = db.prepare<[string, string], { keys: string | null }>(
    'SELECT reported_match_keys AS keys FROM jini_routines WHERE scope=? AND id=?').get(scope, routineId);
  return JSON.parse(row?.keys ?? '[]');
}

function prepareRunDetails({ db, scope, prune }: { db: SqliteDb; scope: string; prune: RunStatements['prune'] }):
  Pick<RoutineDurablePersistence, 'appendRunEntry' | 'getRun' | 'listPendingDeliveryRuns' | 'updatePendingDelivery' | 'readReportedMatches'> {
  const runById = db.prepare<[string, string], StoredRun>(`SELECT ${RUN_COLUMNS} FROM jini_routine_runs WHERE scope=? AND id=?`);
  const pending = db.prepare<[string], StoredRun>(`SELECT ${RUN_COLUMNS} FROM jini_routine_runs WHERE scope=? AND ${PENDING_DELIVERY}`);
  const entry = db.prepare(`INSERT INTO jini_routine_run_entries(scope,run_id,sequence,level,text,created_at)
    SELECT ?,?,(SELECT COALESCE(MAX(sequence),0)+1 FROM jini_routine_run_entries WHERE scope=? AND run_id=?),?,?,?
    WHERE EXISTS (SELECT 1 FROM jini_routine_runs WHERE scope=? AND id=?)`);
  return {
    getRun({ id }) {
      const found = runById.get(scope, id);
      return found ? storedRunToRun(found) : null;
    },
    readReportedMatches({ routineId }) { return readReportedMatches(db, scope, routineId); },
    listPendingDeliveryRuns() { return pending.all(scope).map(storedRunToRun); },
    updatePendingDelivery(required) { updateRecordedRun({ db, scope, prune, required, pending: true }); },
    appendRunEntry({ runId, level, text, createdAt }) {
      entry.run(scope, runId, scope, runId, level, text, createdAt, scope, runId);
    },
  };
}

function recoverInterruptedRuns({ db, scope, lease, spendLedger }: {
  db: SqliteDb; scope: string; lease: RunStatements['lease']; spendLedger: ReturnType<typeof createSqliteRoutineSpendLedger>;
}, { runIds, now, holderId }: Parameters<RoutineDurablePersistence['markInterrupted']>[0]): void {
  db.transaction(() => {
    const owns = Number(Boolean(lease.get(scope, holderId, now)));
    const statement = db.prepare(`UPDATE jini_routine_runs SET status='interrupted',completed_at=?,
      approval_state=CASE WHEN approval_state='waiting' THEN 'expired' ELSE approval_state END
      WHERE scope=? AND id=? AND status IN ('queued','running') AND (holder_id=? OR ?=1)`);
    for (const id of runIds) {
      // Reservations survive recovery only for runs this holder actually interrupted.
      if (Number(statement.run(now, scope, id, holderId, owns).changes)) spendLedger.reconcile(id);
    }
  }).immediate();
}

function createRoutineRunPersistence({ db, scope, readers, statements, claimDueSlot, recordSkipped, holderId, now }: {
  db: SqliteDb; scope: string; readers: RoutineReaders; statements: RunStatements;
  claimDueSlot: ReturnType<typeof prepareDueSlotClaim>; recordSkipped: ReturnType<typeof prepareSkipRecord>;
  holderId: string | undefined; now: () => number;
}): RoutineDurablePersistence {
  const { list, listRuns, getLatest } = readers;
  const { lease, advance, active, prune, insertRun } = statements;
  const spendLedger = createSqliteRoutineSpendLedger({ db, scope });
  return {
    list,
    spendLedger,
    ...prepareRunDetails({ db, scope, prune }),
    claimDueSlot(required, _optional = {}) { return claimDueSlot.immediate(required); },
    recordSkipped(required, _optional = {}) { return recordSkipped.immediate(required); },
    insertRun({ run }, { holderId: holder = holderId, now: time = now() } = {}) {
      return db.transaction(() => {
        if (!holder || !lease.get(scope, holder, time)) throw new ClientFacingError({ apiError:
          { code: 'SERVICE_UNAVAILABLE', message: 'Routine lease lost', details: { reason: 'ROUTINES_UNAVAILABLE' } } });
        if (!list().some((r) => r.id === run.routineId) || active.get(scope, run.routineId)) return false;
        insertRun({ ...run, holderId: holder }); return true;
      }).immediate();
    },
    updateRun(required) { updateRecordedRun({ db, scope, prune, required }); },
    getLatestRun({ routineId }) { return getLatest(routineId); },
    setNextRunAt({ routineId, expected, nextRunAt, holderId: holder, now: time }, _optional = {}) {
      return db.transaction(() => {
        if (!lease.get(scope, holder, time)) return false;
        return Number(advance.run(nextRunAt, scope, routineId, expected).changes) === 1;
      }).immediate();
    },
    listInFlight({ excludeHolderId } = {}, _optional = {}) {
      const ids = db.prepare<[string], { routine_id: string }>("SELECT DISTINCT routine_id FROM jini_routine_runs WHERE scope=? AND status IN ('queued','running')").all(scope);
      return ids.flatMap((r) => listRuns(r.routine_id)).filter((r) => ['queued', 'running'].includes(r.status) && r.holderId !== excludeHolderId);
    },
    markInterrupted(input) { recoverInterruptedRuns({ db, scope, lease, spendLedger }, input); },
    hasUpgradeRequest({ holderId: holder, now: time }) {
      return Boolean(db.prepare(`SELECT 1 FROM jini_routine_leases
        WHERE scope=? AND holder_id=? AND requested_until>? AND requested_version>COALESCE(holder_version,0)`).get(scope, holder, time));
    },
    acquireLease({ holderId: holder, now: time, ttlMs, holderVersion }, _optional = {}) {
      const version = holderVersion ?? 0;
      return db.transaction(() => {
        // A higher build asks for a cooperative handover without fencing the current owner yet.
        db.prepare(`UPDATE jini_routine_leases SET requested_version=?,requested_until=?
          WHERE scope=? AND holder_id<>? AND expires_at>? AND COALESCE(holder_version,0)<?
            AND (requested_until<=? OR COALESCE(requested_version,0)<=?)`)
          .run(version, time + 2 * ttlMs, scope, holder, time, version, time, version);
        return Number(db.prepare(`INSERT INTO jini_routine_leases (scope,holder_id,expires_at,holder_version) VALUES (?,?,?,?)
          ON CONFLICT(scope) DO UPDATE SET holder_id=excluded.holder_id,expires_at=excluded.expires_at,
            holder_version=excluded.holder_version,
            requested_version=CASE WHEN jini_routine_leases.holder_id=excluded.holder_id THEN requested_version END,
            requested_until=CASE WHEN jini_routine_leases.holder_id=excluded.holder_id THEN requested_until END
          WHERE (jini_routine_leases.holder_id=excluded.holder_id AND jini_routine_leases.expires_at>?) OR
            (jini_routine_leases.expires_at<=? AND (COALESCE(requested_until,0)<=? OR requested_version<=?))`)
          .run(scope, holder, time + ttlMs, version, time, time, time, version).changes) === 1;
      }).immediate();
    },
    releaseLease({ holderId: holder }, _optional = {}) {
      db.transaction(() => {
        // Preserve the upgrade request across release so an older passive process cannot win the handover.
        db.prepare(`UPDATE jini_routine_leases SET expires_at=0 WHERE scope=? AND holder_id=? AND requested_version IS NOT NULL`).run(scope, holder);
        db.prepare(`DELETE FROM jini_routine_leases WHERE scope=? AND holder_id=? AND requested_version IS NULL`).run(scope, holder);
      }).immediate();
    },
  };
}

function prepareAnchorCancellation({ db, scope, list, insertRun, now, newId }: {
  db: SqliteDb; scope: string; list: RoutineReaders['list']; insertRun: RunStatements['insertRun'];
  now: () => number; newId: () => string;
}): NonNullable<RoutineStore['cancelAnchor']> {
  const disable = db.prepare(`UPDATE jini_routines SET enabled=0,next_run_at=NULL,anchor_json='null',updated_at=?,revision=revision+1
    WHERE scope=? AND id=? AND deleted_at IS NULL`);
  return async ({ id, note }, { expectedRevision } = {}) => db.transaction(() => {
    const routine = list().find(row => row.id === id);
    if (!routine?.anchor) return null;
    assertRoutineRevision(routine, expectedRevision);
    // Append history transactionally with disabling the routine, independently of the run lease.
    const at = now();
    disable.run(at, scope, id);
    insertRun({ ...anchorCancellationRun({ id: newId(), routineId: id, note, now: at }), holderId: 'calendar' });
    return list().find(row => row.id === id) ?? null;
  }).immediate();
}

export function createSqliteRoutineStore(
  { db: borrowed, scope }: { db: SqliteDb; scope: string },
  { now = Date.now, newId = randomUUID, holderId, schemaSetup = 'host', observability, ...retention }:
  RoutineHistoryRetention & { now?: () => number; newId?: () => string; holderId?: string; schemaSetup?: 'host'; observability?: NativeSqliteObservability } = {},
): { store: RoutineStore; persistence: RoutineDurablePersistence } {
  assertMigrationHistory({ db: borrowed, schemaSetup });
  const db = observeNativeSqlite({ db: borrowed, tables: ['jini_routines', 'jini_routine_runs', 'jini_routine_leases', 'jini_routine_run_entries', 'jini_routine_spends', 'jini_routine_ahead'] }, { observability });
  const readers = prepareRoutineReaders({ db, scope });
  const prune = prepareHistoryRetention({ db, scope, listRuns: readers.listRuns, now, retention });
  const statements = prepareRunStatements({ db, scope, prune });
  const claimDueSlot = prepareDueSlotClaim({ db, scope, list: readers.list, statements });
  const recordSkipped = prepareSkipRecord({ db, scope, statements });
  const update = prepareRoutineUpdate({ db, scope, list: readers.list, now });
  const erase = prepareRoutineErase({ db, scope });
  const listDeleted = prepareListDeletedRoutines({ db, scope });
  const store: RoutineStore = {
    async erase(required) { return erase(required); },
    async listDeleted() { return listDeleted(); },
    async list(filter = {}, _optional = {}) { return readers.list().filter((row) => matchesRoutineFilter(row, filter)); },
    async get({ id }, _optional = {}) { return readers.list().find((r) => r.id === id) ?? null; },
    ...createRoutineMutationMethods({ db, scope, list: readers.list, now, newId, update }),
    cancelAnchor: prepareAnchorCancellation({ db, scope, list: readers.list, insertRun: statements.insertRun, now, newId }),
    ...createRoutineHistoryMethods({ db, scope, listRuns: readers.listRuns }),
  };
  const persistence = createRoutineRunPersistence({ db, scope, readers, statements, claimDueSlot, recordSkipped, holderId, now });
  return { store, persistence };
}
