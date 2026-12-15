import { randomUUID } from 'node:crypto';
import { ToolInputError } from '@jini-ai/core';
import { ClientFacingError } from '@jini-ai/core/contracts/server';
import { observeNativeSqlite, type NativeSqliteObservability, type SqliteDb } from '@jini-ai/core/contracts/storage';
import type { RoutineStore, RoutineCreateInput, RoutineUpdateInput } from '../routine-store.js';
import { summarizeLastRun } from '../routine-store.js';
import type { ClaimResult, DurableRoutine, DurableRoutineRun, RoutineDurablePersistence, RoutineRun } from '../types.js';
import { nextRunAtForSchedule } from '../schedule.js';
import { JINI_ROUTINES_LEDGER_TABLE, JINI_ROUTINES_MIGRATIONS } from './migrations/index.js';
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

function assertRevision(row: DurableRoutine, expectedRevision: number | undefined): void {
  if (expectedRevision !== undefined && row.revision !== expectedRevision) throw new ClientFacingError({ apiError:
    { code: 'CONFLICT', message: 'Routine changed', details: { reason: 'ROUTINE_CHANGED' } } });
}

const pick = <T>(patched: T | undefined, current: T): T => (patched === undefined ? current : patched);
const orNull = <T>(value: T | undefined): T | null => value ?? null;

/** The jini_routine_runs INSERT parameters, in column order; absent optional fields store NULL. */
function runInsertParams(scope: string, run: RoutineRun) {
  return [scope, run.id, run.routineId, run.trigger, run.status, Number(run.catchUp ?? false), orNull(run.slotAt),
    run.holderId, run.projectId, run.conversationId, run.agentRunId, orNull(run.assistantMessageId),
    orNull(run.agentId), orNull(run.model), run.startedAt, run.completedAt, run.summary, run.error, run.errorCode,
    run.approvalState ?? 'none', orNull(run.approvalRef), orNull(run.approvalSince), orNull(run.missedCount), orNull(run.lastSlotAt)] as const;
}

/** The jini_routines INSERT parameters for a new routine, in column order. */
function routineInsertParams({ scope, id, input, creatorId, createdByKind, tenant, time }: {
  scope: string; id: string; input: RoutineCreateInput; creatorId: string; createdByKind: string; tenant: string | null; time: number;
}) {
  const enabled = input.enabled ?? true;
  const next = enabled ? orNull(nextRunAtForSchedule({ schedule: input.schedule }, { now: new Date(time) })?.getTime()) : null;
  return [scope, id, input.name, input.prompt, JSON.stringify(input.schedule), JSON.stringify(input.target), orNull(input.skillId),
    orNull(input.agentId), orNull(input.model), JSON.stringify(input.context ?? {}), creatorId, createdByKind, Number(enabled), next,
    input.missedRun ?? 'catch-up-one', tenant, time, time] as const;
}

function updatedNextRunAt(row: DurableRoutine, patch: RoutineUpdateInput, now: () => number): number | null {
  if (patch.schedule === undefined && patch.enabled === undefined) return row.nextRunAt;
  const enabled = patch.enabled ?? row.enabled;
  return enabled ? nextRunAtForSchedule({ schedule: patch.schedule ?? row.schedule }, { now: new Date(now()) })?.getTime() ?? null : null;
}

type RunsPosition = { s: number; i: string };

/** Decodes an opaque history cursor; any malformed cursor is the same client error. */
function decodeRunsCursor(cursor: string): RunsPosition {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error();
    const decoded = Buffer.from(cursor, 'base64url');
    if (decoded.toString('base64url') !== cursor) throw new Error();
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded));
    if (!value || Object.keys(value).sort().join(',') !== 'i,s' || !Number.isSafeInteger(value.s)
      || typeof value.i !== 'string' || !value.i) throw new Error();
    return value;
  } catch { throw new ToolInputError({ message: 'Invalid routine history cursor' }); }
}

function isBeforePosition(run: DurableRoutineRun, position: RunsPosition | undefined): boolean {
  return !position || run.startedAt < position.s || (run.startedAt === position.s && run.id < position.i);
}

function encodeRunsCursor(last: DurableRoutineRun): string {
  return Buffer.from(JSON.stringify({ s: last.startedAt, i: last.id })).toString('base64url');
}

type StoredRun = Omit<DurableRoutineRun, 'catchUp' | 'missedCount' | 'lastSlotAt'> &
  { catchUp: number; missedCount: number | null; lastSlotAt: number | null };

/** The skip window columns exist only on `skipped` runs; other runs read back without the keys, as before 0003. */
function storedRunToRun({ catchUp, missedCount, lastSlotAt, ...run }: StoredRun): DurableRoutineRun {
  return { ...run, catchUp: Boolean(catchUp), ...(missedCount === null ? {} : { missedCount }),
    ...(lastSlotAt === null ? {} : { lastSlotAt }) };
}

function prepareRoutineReaders({ db, scope }: { db: SqliteDb; scope: string }) {
  const rows = db.prepare<[string], Omit<DurableRoutine, 'schedule' | 'target' | 'context' | 'enabled'> &
    { schedule: string; target: string; context: string; enabled: number }>(`SELECT id,name,prompt,schedule,target,
      skill_id AS skillId,agent_id AS agentId,model,context,creator_id AS creatorId,created_by_kind AS createdByKind,enabled,next_run_at AS nextRunAt,
      missed_run AS missedRun,tenant,revision,created_at AS createdAt,updated_at AS updatedAt FROM jini_routines WHERE scope=? AND deleted_at IS NULL ORDER BY created_at,id`);
  const runRows = db.prepare<[string, string], StoredRun>(`SELECT id,routine_id AS routineId,
    trigger,status,catch_up AS catchUp,slot_at AS slotAt,holder_id AS holderId,project_id AS projectId,
    conversation_id AS conversationId,agent_run_id AS agentRunId,assistant_message_id AS assistantMessageId,
    agent_id AS agentId,model,started_at AS startedAt,completed_at AS completedAt,summary,error,error_code AS errorCode,
    approval_state AS approvalState,approval_ref AS approvalRef,approval_since AS approvalSince,
    missed_count AS missedCount,last_slot_at AS lastSlotAt
    FROM jini_routine_runs WHERE scope=? AND routine_id=? ORDER BY started_at DESC,id DESC`);
  const listRuns = (routineId: string): DurableRoutineRun[] => runRows.all(scope, routineId).map(storedRunToRun);
  const list = (): DurableRoutine[] => rows.all(scope).map((r) => ({ ...r, schedule: JSON.parse(r.schedule),
    target: JSON.parse(r.target), context: JSON.parse(r.context), enabled: Boolean(r.enabled),
    lastRun: summarizeLastRun({ run: listRuns(r.id)[0] ?? null }) }));
  return { list, listRuns };
}

function prepareRunStatements({ db, scope, historyLimit }: { db: SqliteDb; scope: string; historyLimit: number }) {
  const lease = db.prepare<[string, string, number], { holder_id: string }>(
    'SELECT holder_id FROM jini_routine_leases WHERE scope=? AND holder_id=? AND expires_at>?');
  const insert = db.prepare(`INSERT INTO jini_routine_runs (scope,id,routine_id,trigger,status,catch_up,slot_at,holder_id,
    project_id,conversation_id,agent_run_id,assistant_message_id,agent_id,model,started_at,completed_at,summary,error,error_code,
    approval_state,approval_ref,approval_since,missed_count,last_slot_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const advance = db.prepare(`UPDATE jini_routines SET next_run_at=? WHERE scope=? AND id=? AND deleted_at IS NULL
    AND next_run_at IS ? AND enabled=1`);
  const active = db.prepare<[string, string], { id: string }>("SELECT id FROM jini_routine_runs WHERE scope=? AND routine_id=? AND status IN ('queued','running')");
  const duplicate = db.prepare<[string, string, number], { id: string }>(
    "SELECT id FROM jini_routine_runs WHERE scope=? AND routine_id=? AND trigger='scheduled' AND slot_at=?");
  const prune = db.prepare(`DELETE FROM jini_routine_runs WHERE scope=? AND routine_id=? AND status NOT IN ('queued','running')
    AND id NOT IN (SELECT id FROM jini_routine_runs WHERE scope=? AND routine_id=? ORDER BY started_at DESC,id DESC LIMIT ?)`);
  const insertRun = (run: RoutineRun) => {
    insert.run(...runInsertParams(scope, run));
    prune.run(scope, run.routineId, scope, run.routineId, historyLimit);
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
    insertRun(input.run);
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
    assertRevision(row, expectedRevision);
    const schedule = patch.schedule ?? row.schedule;
    const enabled = patch.enabled ?? row.enabled;
    const next = updatedNextRunAt(row, patch, now);
    db.prepare(`UPDATE jini_routines SET name=?,prompt=?,schedule=?,target=?,skill_id=?,agent_id=?,model=?,context=?,enabled=?,
      missed_run=?,next_run_at=?,revision=revision+1,updated_at=? WHERE scope=? AND id=? AND deleted_at IS NULL`).run(
      patch.name ?? row.name, patch.prompt ?? row.prompt, JSON.stringify(schedule), JSON.stringify(patch.target ?? row.target),
      pick(patch.skillId, row.skillId), pick(patch.agentId, row.agentId),
      pick(patch.model, row.model), JSON.stringify(patch.context ?? row.context), Number(enabled),
      patch.missedRun ?? row.missedRun, next, now(), scope, id);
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
      return db.transaction(() => {
        if (list().length >= 200) throw new ClientFacingError({ apiError: { code: 'BAD_REQUEST', message: 'Routine limit reached', details: { reason: 'ROUTINES_LIMIT' } } });
        const id = `routine-${newId()}`;
        db.prepare(`INSERT INTO jini_routines (scope,id,name,prompt,schedule,target,skill_id,agent_id,model,context,creator_id,created_by_kind,
          enabled,next_run_at,missed_run,tenant,revision,created_at,updated_at,deleted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,NULL)`).run(
          ...routineInsertParams({ scope, id, input: { ...required, ...options }, creatorId, createdByKind, tenant, time: now() }));
        return list().find((r) => r.id === id)!;
      }).immediate();
    },
    async update(required, optional = {}) { return update.immediate(required, optional); },
    async setEnabled({ id, enabled }, optional = {}) { return update.immediate({ id, patch: { enabled } }, optional); },
    async delete({ id }, { expectedRevision } = {}) {
      return db.transaction(() => {
        const row = list().find((r) => r.id === id);
        if (!row) return false;
        assertRevision(row, expectedRevision);
        db.prepare('UPDATE jini_routines SET deleted_at=?,enabled=0,next_run_at=NULL,revision=revision+1,updated_at=? WHERE scope=? AND id=?').run(now(), now(), scope, id);
        return true;
      }).immediate();
    },
  };
}

function createRoutineHistoryMethods({ db, scope, listRuns }: {
  db: SqliteDb; scope: string; listRuns: RoutineReaders['listRuns'];
}): Pick<RoutineStore, 'listRuns' | 'getLatestRun' | 'setApproval'> {
  return {
    async listRuns({ routineId, limit: legacyLimit }, { cursor, limit = legacyLimit ?? 20 } = {}) {
      const position = cursor == null ? undefined : decodeRunsCursor(cursor);
      if (!Number.isSafeInteger(limit) || limit < 1) throw new ToolInputError({ message: 'Invalid routine history limit' });
      const size = Math.min(50, limit);
      const found = listRuns(routineId).filter((r) => isBeforePosition(r, position));
      const items = found.slice(0, size);
      const last = items.at(-1);
      return { items, nextCursor: found.length > size && last ? encodeRunsCursor(last) : null };
    },
    async getLatestRun({ routineId }) { return listRuns(routineId)[0] ?? null; },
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

function updateRecordedRun({ db, scope, prune, historyLimit, required }: {
  db: SqliteDb; scope: string; prune: RunStatements['prune']; historyLimit: number;
  required: Parameters<RoutineDurablePersistence['updateRun']>[0];
}): void {
  const { id, patch } = required;
  db.transaction(() => {
    const fields: Record<string, string> = { status: 'status', projectId: 'project_id', conversationId: 'conversation_id',
      agentRunId: 'agent_run_id', assistantMessageId: 'assistant_message_id', agentId: 'agent_id', model: 'model',
      completedAt: 'completed_at', summary: 'summary', error: 'error', errorCode: 'error_code' };
    const entries = Object.entries(patch).filter(([key, value]) => fields[key] !== undefined && value !== undefined);
    if (entries.length) db.prepare(`UPDATE jini_routine_runs SET ${entries.map(([key]) => `${fields[key]}=?`).join(',')}
      WHERE scope=? AND id=? AND status IN ('queued','running')`).run(...entries.map(([, value]) => value), scope, id);
    if (patch.status && !['queued', 'running'].includes(patch.status)) {
      db.prepare("UPDATE jini_routine_runs SET approval_state='expired' WHERE scope=? AND id=? AND approval_state='waiting'").run(scope, id);
      const row = db.prepare<[string, string], { routine_id: string }>('SELECT routine_id FROM jini_routine_runs WHERE scope=? AND id=?').get(scope, id);
      if (row) prune.run(scope, row.routine_id, scope, row.routine_id, historyLimit);
    }
  }).immediate();
}

function createRoutineRunPersistence({ db, scope, readers, statements, claimDueSlot, recordSkipped, holderId, now, historyLimit }: {
  db: SqliteDb; scope: string; readers: RoutineReaders; statements: RunStatements;
  claimDueSlot: ReturnType<typeof prepareDueSlotClaim>; recordSkipped: ReturnType<typeof prepareSkipRecord>;
  holderId: string | undefined; now: () => number; historyLimit: number;
}): RoutineDurablePersistence {
  const { list, listRuns } = readers;
  const { lease, advance, active, prune, insertRun } = statements;
  return {
    list,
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
    updateRun(required) { updateRecordedRun({ db, scope, prune, historyLimit, required }); },
    getLatestRun({ routineId }) { return listRuns(routineId)[0] ?? null; },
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
    markInterrupted({ runIds, now: time, holderId: holder }, _optional = {}) {
      db.transaction(() => {
        const owns = Boolean(lease.get(scope, holder, time));
        const statement = db.prepare(`UPDATE jini_routine_runs SET status='interrupted',completed_at=?,
          approval_state=CASE WHEN approval_state='waiting' THEN 'expired' ELSE approval_state END
          WHERE scope=? AND id=? AND status IN ('queued','running') AND (holder_id=? OR ?=1)`);
        for (const id of runIds) statement.run(time, scope, id, holder, Number(owns));
      }).immediate();
    },
    acquireLease({ holderId: holder, now: time, ttlMs }, _optional = {}) {
      return db.transaction(() => Number(db.prepare(`INSERT INTO jini_routine_leases (scope,holder_id,expires_at) VALUES (?,?,?)
        ON CONFLICT(scope) DO UPDATE SET holder_id=excluded.holder_id,expires_at=excluded.expires_at
        WHERE jini_routine_leases.holder_id=excluded.holder_id OR jini_routine_leases.expires_at<=?`).run(scope, holder, time + ttlMs, time).changes) === 1).immediate();
    },
    releaseLease({ holderId: holder }, _optional = {}) {
      db.transaction(() => { db.prepare('DELETE FROM jini_routine_leases WHERE scope=? AND holder_id=?').run(scope, holder); }).immediate();
    },
  };
}

export function createSqliteRoutineStore(
  { db: borrowed, scope }: { db: SqliteDb; scope: string },
  { now = Date.now, newId = randomUUID, holderId, schemaSetup = 'host', historyLimit = 100, observability }:
  { now?: () => number; newId?: () => string; holderId?: string; schemaSetup?: 'host'; historyLimit?: number; observability?: NativeSqliteObservability } = {},
): { store: RoutineStore; persistence: RoutineDurablePersistence } {
  assertMigrationHistory({ db: borrowed, schemaSetup });
  const db = observeNativeSqlite({ db: borrowed, tables: ['jini_routines', 'jini_routine_runs', 'jini_routine_leases'] }, { observability });
  const readers = prepareRoutineReaders({ db, scope });
  const statements = prepareRunStatements({ db, scope, historyLimit });
  const claimDueSlot = prepareDueSlotClaim({ db, scope, list: readers.list, statements });
  const recordSkipped = prepareSkipRecord({ db, scope, statements });
  const update = prepareRoutineUpdate({ db, scope, list: readers.list, now });
  const store: RoutineStore = {
    async list(_required = {}, _optional = {}) { return readers.list(); },
    async get({ id }, _optional = {}) { return readers.list().find((r) => r.id === id) ?? null; },
    ...createRoutineMutationMethods({ db, scope, list: readers.list, now, newId, update }),
    ...createRoutineHistoryMethods({ db, scope, listRuns: readers.listRuns }),
  };
  const persistence = createRoutineRunPersistence({ db, scope, readers, statements, claimDueSlot, recordSkipped, holderId, now, historyLimit });
  return { store, persistence };
}
