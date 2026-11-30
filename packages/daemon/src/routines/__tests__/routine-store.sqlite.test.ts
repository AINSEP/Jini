import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSqliteRoutineStore, SQLITE_ROUTINES_SCHEMA, SQLITE_ROUTINE_CREATOR_KIND_SCHEMA } from '../routine-store.sqlite.js';
import { pinnedChecksum, JINI_ROUTINES_LEDGER_TABLE, JINI_ROUTINES_MIGRATIONS } from '../migrations/index.js';
import type { RoutineRun } from '../types.js';
import { ToolInputError } from '@jini-ai/core';
import { ClientFacingError } from '@jini-ai/core/contracts/server';

const clock = Date.UTC(2026, 10, 24, 12);
const handles: Database.Database[] = [];
const dirs: string[] = [];
function fixture(scope = 'a', file = ':memory:') {
  const db = new Database(file); handles.push(db); db.pragma('foreign_keys = ON');
  if (!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='jini_routines'").get()) {
    db.exec(SQLITE_ROUTINES_SCHEMA);
    db.exec(SQLITE_ROUTINE_CREATOR_KIND_SCHEMA);
  }
  db.exec(`CREATE TABLE IF NOT EXISTS ${JINI_ROUTINES_LEDGER_TABLE} (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)`);
  for (const step of JINI_ROUTINES_MIGRATIONS) {
    db.prepare(`INSERT OR IGNORE INTO ${JINI_ROUTINES_LEDGER_TABLE} VALUES (?, ?, 'now')`).run(step.id, step.checksum);
  }
  let id = 0;
  const adapter = createSqliteRoutineStore({ db, scope }, { now: () => clock, newId: () => `${scope}-${++id}`, holderId: scope });
  adapter.persistence.acquireLease({ holderId: scope, now: clock, ttlMs: 90_000 }, {});
  return { db, ...adapter };
}
const draft = { name: 'Brief', prompt: 'Brief', schedule: { kind: 'hourly', minute: 0 } as const, target: { mode: 'create_each_run' } as const };
function run(routineId: string, id = 'run'): RoutineRun {
  return { id, routineId, trigger: 'scheduled', status: 'running', projectId: '', conversationId: 'real-chat', agentRunId: '',
    startedAt: clock, completedAt: null, summary: null, error: null, errorCode: null, holderId: 'a', catchUp: false,
    slotAt: clock, approvalState: 'none', approvalRef: null, approvalSince: null, assistantMessageId: 'm' };
}
afterEach(() => { for (const db of handles.splice(0)) if (db.open) db.close(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true }); });

it('missing routines and histories remain absent across mutation and claim attempts', async () => {
  const { store, persistence } = fixture();
  expect(await store.update({ id: 'missing', patch: { name: 'new' } })).toBeNull();
  expect(await store.delete({ id: 'missing' })).toBe(false);
  expect(await store.getLatestRun({ routineId: 'missing' })).toBeNull();
  expect(persistence.getLatestRun({ routineId: 'missing' })).toBeNull();
  expect(persistence.insertRun({ run: run('missing') })).toBe(false);
  expect(persistence.claimDueSlot({ routineId: 'missing', expectedNextRunAt: clock,
    nextRunAt: clock + 3_600_000, run: run('missing'), holderId: 'a', now: clock }))
    .toEqual({ claimed: false, reason: 'gone' });
  expect(persistence.list()).toEqual([]);
  expect(await store.listRuns({ routineId: 'missing' })).toEqual({ items: [], nextCursor: null });
});

it('requires a trusted creator before any routine is inserted', async () => {
  const { store, persistence } = fixture();
  for (const options of [{}, { creatorId: '' }]) {
    await expect(store.create(draft, options)).rejects.toMatchObject({ name: 'ClientFacingError',
      apiError: { code: 'UNAUTHORIZED', message: 'A trusted creator is required' } });
  }
  expect(persistence.list()).toEqual([]);
});

it('admits 200 routines and refuses the next without changing the catalog', async () => {
  const { store, persistence } = fixture();
  for (let index = 0; index < 200; index++) await store.create({ ...draft, name: `Brief ${index}` }, { creatorId: 'owner' });
  await expect(store.create({ ...draft, name: 'overflow' }, { creatorId: 'owner' })).rejects.toMatchObject({
    apiError: { code: 'BAD_REQUEST', message: 'Routine limit reached', details: { reason: 'ROUTINES_LIMIT' } },
  });
  expect(new Set(persistence.list().map(row => row.name))).toEqual(new Set(Array.from({ length: 200 }, (_, index) => `Brief ${index}`)));
});

it('patches schedule and nullable options while keeping a disabled routine unarmed', async () => {
  const { store, persistence } = fixture();
  const created = await store.create({ ...draft, enabled: false, skillId: 'skill', agentId: 'agent', model: 'model' }, { creatorId: 'owner' });
  expect(created.nextRunAt).toBeNull();
  const patch = { schedule: { kind: 'hourly' as const, minute: 15 }, skillId: null, agentId: null, model: null };
  await store.update({ id: created.id, patch });
  expect(persistence.list()).toEqual([{ ...created, ...patch, revision: 2 }]);
  await store.setEnabled({ id: created.id, enabled: true });
  expect(persistence.list()[0]).toMatchObject({ enabled: true, nextRunAt: clock + 15 * 60_000, revision: 3 });
});

it('an unresolvable wall-clock schedule stores a null slot on create and on update', async () => {
  const { store, persistence } = fixture();
  const schedule = { kind: 'daily' as const, time: '25:00', timezone: 'UTC' };
  const row = await store.create({ ...draft, schedule }, { creatorId: 'owner' });
  expect(persistence.list()).toEqual([{ ...row, schedule, nextRunAt: null }]);
  await store.update({ id: row.id, patch: { schedule: draft.schedule } });
  expect((await store.get({ id: row.id }))?.nextRunAt).toBe(clock + 3_600_000);
  await store.update({ id: row.id, patch: { schedule } });
  expect(persistence.list()).toEqual([{ ...row, schedule, nextRunAt: null, revision: 3 }]);
});

it('a minimal completed run stores nullable defaults and rejects a replay of its scheduled slot', async () => {
  const { store, persistence, db } = fixture();
  const routine = await store.create(draft, { creatorId: 'owner' });
  const minimal: RoutineRun = { id: 'minimal', routineId: routine.id, trigger: 'manual', status: 'succeeded',
    projectId: 'project', conversationId: 'chat', agentRunId: 'agent', startedAt: clock,
    completedAt: clock + 1, summary: 'done', error: null, errorCode: null };
  expect(persistence.insertRun({ run: minimal })).toBe(true);
  expect(await store.getLatestRun({ routineId: routine.id })).toEqual({ ...minimal, catchUp: false, slotAt: null,
    holderId: 'a', assistantMessageId: null, agentId: null, model: null,
    approvalState: 'none', approvalRef: null, approvalSince: null });
  const slot = routine.nextRunAt!;
  const claim = { routineId: routine.id, expectedNextRunAt: slot, nextRunAt: slot + 3_600_000,
    run: { ...run(routine.id, 'scheduled'), status: 'succeeded' as const, slotAt: slot }, holderId: 'a', now: clock };
  expect(persistence.claimDueSlot(claim)).toEqual({ claimed: true });
  // Restoring an old next_run_at must not let a historical slot execute twice.
  db.prepare('UPDATE jini_routines SET next_run_at=? WHERE id=?').run(slot, routine.id);
  expect(persistence.claimDueSlot({ ...claim, run: { ...claim.run, id: 'replay' } }))
    .toEqual({ claimed: false, reason: 'slot-moved' });
  expect((await store.listRuns({ routineId: routine.id })).items.map(row => row.id)).toEqual(['scheduled', 'minimal']);
  expect((await store.get({ id: routine.id }))?.nextRunAt).toBe(slot);
});

describe('durable routine storage', () => {
  it('reopen keeps routines and nextRunAt', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'routine-')); dirs.push(dir); const file = join(dir, 'r.db');
    const f = fixture('a', file); const row = await f.store.create(draft, { creatorId: 'owner' });
    f.db.close(); const g = fixture('a', file);
    expect(await g.store.get({ id: row.id }, {})).toEqual(row); expect(row.nextRunAt).toBe(clock + 3_600_000);
  });
  it('claim and advance roll back together', async () => {
    const f = fixture(); const row = await f.store.create(draft, { creatorId: 'owner' });
    f.db.exec("CREATE TRIGGER reject_run BEFORE INSERT ON jini_routine_runs BEGIN SELECT RAISE(ABORT, 'reject'); END");
    expect(() => f.persistence.claimDueSlot({ routineId: row.id, expectedNextRunAt: row.nextRunAt!, nextRunAt: clock + 7_200_000,
      run: run(row.id), holderId: 'a', now: clock }, {})).toThrow('reject');
    expect((await f.store.get({ id: row.id }))?.nextRunAt).toBe(row.nextRunAt);
  });
  it('duplicate claim loses', async () => {
    const f = fixture(); const row = await f.store.create(draft, { creatorId: 'owner' });
    const claim = { routineId: row.id, expectedNextRunAt: row.nextRunAt!, nextRunAt: clock + 7_200_000, run: run(row.id), holderId: 'a', now: clock };
    expect(f.persistence.claimDueSlot(claim, {})).toEqual({ claimed: true });
    expect(f.persistence.claimDueSlot({ ...claim, run: run(row.id, 'second') }, {})).toEqual({ claimed: false, reason: 'slot-moved' });
    expect((await f.store.listRuns({ routineId: row.id }, {})).items).toHaveLength(1);
    expect(f.persistence.claimDueSlot({ ...claim, expectedNextRunAt: claim.nextRunAt, nextRunAt: clock + 10_800_000,
      run: run(row.id, 'active-slot') }, {})).toEqual({ claimed: false, reason: 'active-run' });
    expect((await f.store.get({ id: row.id }))?.nextRunAt).toBe(clock + 10_800_000);
  });
  it('scope isolation', async () => {
    const f = fixture(); const other = createSqliteRoutineStore({ db: f.db, scope: 'b' });
    const row = await f.store.create(draft, { creatorId: 'owner' });
    expect(await other.store.list({}, {})).toEqual([]); expect(await other.store.get({ id: row.id })).toBeNull();
  });
  it('pause clears nextRunAt, resume sets the next future slot', async () => {
    const f = fixture(); const row = await f.store.create(draft, { creatorId: 'owner' });
    expect((await f.store.setEnabled({ id: row.id, enabled: false }, { expectedRevision: 1 }))?.nextRunAt).toBeNull();
    expect((await f.store.setEnabled({ id: row.id, enabled: true }, { expectedRevision: 2 }))?.nextRunAt).toBe(clock + 3_600_000);
  });
  it('delete keeps run history links', async () => {
    const f = fixture(); const row = await f.store.create(draft, { creatorId: 'owner' });
    f.persistence.insertRun({ run: { ...run(row.id), trigger: 'manual' } }, { holderId: 'a', now: clock });
    await f.store.delete({ id: row.id }, { expectedRevision: 1 });
    expect(await f.store.get({ id: row.id })).toBeNull();
    expect((await f.store.listRuns({ routineId: row.id }, {})).items[0]?.conversationId).toBe('real-chat');
  });
  it('concurrent pause versus claim', async () => {
    const f = fixture(); const row = await f.store.create(draft, { creatorId: 'owner' });
    await f.store.setEnabled({ id: row.id, enabled: false }, { expectedRevision: 1 });
    expect(f.persistence.claimDueSlot({ routineId: row.id, expectedNextRunAt: row.nextRunAt!, nextRunAt: clock + 7_200_000,
      run: run(row.id), holderId: 'a', now: clock }, {})).toEqual({ claimed: false, reason: 'disabled' });
    expect((await f.store.listRuns({ routineId: row.id }, {})).items).toEqual([]);
  });
  it('late completion does not overwrite interrupted', async () => {
    const f = fixture(); const row = await f.store.create(draft, { creatorId: 'owner' });
    f.persistence.insertRun({ run: run(row.id) }, { holderId: 'a', now: clock });
    f.persistence.markInterrupted({ runIds: ['run'], holderId: 'a', now: clock }, {});
    f.persistence.updateRun({ id: 'run', patch: { status: 'succeeded' } });
    expect((await f.store.getLatestRun({ routineId: row.id }))?.status).toBe('interrupted');
  });
  it('CRUD write is visible to the scheduler adapter', async () => {
    const f = fixture(); const row = await f.store.create(draft, { creatorId: 'owner' });
    expect(f.persistence.list()).toEqual([row]); await f.store.update({ id: row.id, patch: { name: 'New' } });
    expect(f.persistence.list()[0]?.name).toBe('New');
  });
  it('update cannot change creator', async () => {
    const f = fixture(); const row = await f.store.create(draft, { creatorId: 'owner' });
    const patch = { name: 'New', creatorId: 'attacker' };
    await f.store.update({ id: row.id, patch }); expect((await f.store.get({ id: row.id }))?.creatorId).toBe('owner');
  });
  it('old exchange answer cannot clear a newer waiting ref', async () => {
    const f = fixture(); const row = await f.store.create(draft, { creatorId: 'owner' });
    f.persistence.insertRun({ run: run(row.id) }, { holderId: 'a', now: clock });
    await f.store.setApproval({ runId: 'run', state: 'waiting' }, { ref: 'old', since: clock });
    await f.store.setApproval({ runId: 'run', state: 'waiting' }, { ref: 'new', since: clock });
    await f.store.setApproval({ runId: 'run', state: 'approved' }, { expectedRef: 'old' });
    expect(await f.store.getLatestRun({ routineId: row.id })).toMatchObject({ approvalState: 'waiting', approvalRef: 'new' });
  });
  it('refuses missing stamp, pin mismatch, and future history', () => {
    const f = fixture(); f.db.exec(`DELETE FROM ${JINI_ROUTINES_LEDGER_TABLE}`);
    expect(() => createSqliteRoutineStore({ db: f.db, scope: 'a' })).toThrow();
    f.db.prepare(`INSERT INTO ${JINI_ROUTINES_LEDGER_TABLE} VALUES (?, ?, 'now')`).run('0001_jini_routines_v1', 'wrong');
    expect(() => createSqliteRoutineStore({ db: f.db, scope: 'a' })).toThrow();
    f.db.prepare(`UPDATE ${JINI_ROUTINES_LEDGER_TABLE} SET checksum=?`).run(pinnedChecksum({ id: '0001_jini_routines_v1' }));
    f.db.prepare(`INSERT INTO ${JINI_ROUTINES_LEDGER_TABLE} VALUES (?, ?, 'now')`).run('0002_jini_routine_creator_kind', pinnedChecksum({ id: '0002_jini_routine_creator_kind' }));
    f.db.exec(`INSERT INTO ${JINI_ROUTINES_LEDGER_TABLE} VALUES ('9999_future', 'future', 'now')`);
    expect(() => createSqliteRoutineStore({ db: f.db, scope: 'a' })).toThrow();
  });
  it('second-handle takeover rejects a stale-holder manual insert', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'routine-')); dirs.push(dir); const file = join(dir, 'r.db');
    const f = fixture('a', file); const row = await f.store.create(draft, { creatorId: 'owner' });
    const db = new Database(file); handles.push(db);
    const g = createSqliteRoutineStore({ db, scope: 'a' }, { holderId: 'b' });
    expect(g.persistence.acquireLease({ holderId: 'b', now: clock + 90_001, ttlMs: 90_000 }, {})).toBe(true);
    expect(f.persistence.claimDueSlot({ routineId: row.id, expectedNextRunAt: row.nextRunAt!, nextRunAt: clock + 7_200_000,
      run: run(row.id), holderId: 'a', now: clock + 90_001 }, {})).toEqual({ claimed: false, reason: 'lease-lost' });
    expect(() => f.persistence.insertRun({ run: run(row.id) }, { holderId: 'a', now: clock + 90_001 })).toThrow('Routine lease lost');
    expect(g.persistence.insertRun({ run: { ...run(row.id), holderId: 'b' } }, { holderId: 'b', now: clock + 90_001 })).toBe(true);
  });
  it('scope-isolated pruning retains conversations', async () => {
    const f = fixture(); f.db.exec('CREATE TABLE conversations (id TEXT PRIMARY KEY); INSERT INTO conversations VALUES (\'real-chat\')');
    const a = createSqliteRoutineStore({ db: f.db, scope: 'a' }, { now: () => clock, holderId: 'a', historyLimit: 2 });
    const row = await a.store.create(draft, { creatorId: 'owner' });
    const b = createSqliteRoutineStore({ db: f.db, scope: 'b' }, { now: () => clock, holderId: 'b' });
    const other = await b.store.create(draft, { creatorId: 'owner' });
    b.persistence.acquireLease({ holderId: 'b', now: clock, ttlMs: 90_000 }, {});
    b.persistence.insertRun({ run: { ...run(other.id, 'other'), holderId: 'b' } }, { holderId: 'b', now: clock });
    for (let i = 0; i < 4; i++) {
      a.persistence.insertRun({ run: { ...run(row.id, `r${i}`), startedAt: clock + i, slotAt: clock + i } }, { holderId: 'a', now: clock });
      a.persistence.updateRun({ id: `r${i}`, patch: { status: 'succeeded' } });
    }
    expect((await a.store.listRuns({ routineId: row.id }, {})).items).toHaveLength(2);
    expect((await b.store.listRuns({ routineId: other.id }, {})).items).toHaveLength(1);
    expect(f.db.prepare('SELECT id FROM conversations').all()).toEqual([{ id: 'real-chat' }]);
  });
});

describe('routine sidecar migration through the real ADR-066 runner', () => {
  it('migrates a borrowed handle, opens the host-mode store, and a rerun applies nothing', async () => {
    const { runMigrations } = await import('@jini-ai/db/migrate');
    const { sqliteKernel } = await import('@jini-ai/db/kernel/sqlite');
    const { migrateJiniRoutines } = await import('../routine-store.sqlite.js');
    const db = new Database(':memory:'); handles.push(db); db.pragma('foreign_keys = ON');
    const kernel = sqliteKernel<unknown>({ source: db });
    const first = await migrateJiniRoutines({ kernel, runMigrations }, {});
    expect(first.applied).toEqual(['0001_jini_routines_v1', '0002_jini_routine_creator_kind']);
    expect((await migrateJiniRoutines({ kernel, runMigrations }, {})).applied).toEqual([]);
    const { store } = createSqliteRoutineStore({ db, scope: 'a' }, { now: () => clock, holderId: 'a' });
    expect((await store.create(draft, { creatorId: 'owner' })).revision).toBe(1);
  });
  it('a database without the ledger stamp is refused before any read', () => {
    const db = new Database(':memory:'); handles.push(db); db.exec(SQLITE_ROUTINES_SCHEMA);
    db.exec(`CREATE TABLE ${JINI_ROUTINES_LEDGER_TABLE} (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)`);
    expect(() => createSqliteRoutineStore({ db, scope: 'a' }, { holderId: 'a' })).toThrow('Routine migration history mismatch');
  });
});

it('rejects stale edits and deletes without rewriting the current revision', async () => {
  const { store } = fixture();
  const { id } = await store.create(draft, { creatorId: 'owner' });
  await store.update({ id, patch: { name: 'Current' } }, { expectedRevision: 1 });
  for (const change of [
    () => store.update({ id, patch: { name: 'Stale' } }, { expectedRevision: 1 }),
    () => store.delete({ id }, { expectedRevision: 1 }),
  ]) {
    const result = change();
    await expect(result).rejects.toBeInstanceOf(ClientFacingError);
    await expect(result).rejects.toMatchObject({
      apiError: { code: 'CONFLICT', message: 'Routine changed', details: { reason: 'ROUTINE_CHANGED' } },
    });
    expect(await store.get({ id })).toMatchObject({ name: 'Current', revision: 2 });
  }
});

it('rejects a sole migration stamp with the right checksum under the wrong id', () => {
  const { db } = fixture();
  db.prepare(`DELETE FROM ${JINI_ROUTINES_LEDGER_TABLE} WHERE id=?`).run('0002_jini_routine_creator_kind');
  db.prepare(`UPDATE ${JINI_ROUTINES_LEDGER_TABLE} SET id=?`).run('0001_wrong_routine_migration');
  expect(() => createSqliteRoutineStore({ db, scope: 'a' })).toThrow('Routine migration history mismatch');
});

it('pages past tied start times by run id without repeating or losing runs', async () => {
  const { store, persistence } = fixture();
  const { id } = await store.create(draft, { creatorId: 'owner' });
  for (const [runId, startedAt] of [['z-old', clock - 1], ['a-tie', clock], ['q-new', clock + 1], ['b-tie', clock]] as const) {
    expect(persistence.insertRun({ run: { ...run(id, runId), trigger: 'manual', status: 'succeeded', startedAt, slotAt: null } })).toBe(true);
  }
  const first = await store.listRuns({ routineId: id }, { limit: 2 });
  expect(first.items.map(({ id: runId }) => runId)).toEqual(['q-new', 'b-tie']);
  expect(first.nextCursor).toBe(Buffer.from(JSON.stringify({ s: clock, i: 'b-tie' })).toString('base64url'));
  const last = await store.listRuns({ routineId: id }, { limit: 2, cursor: first.nextCursor });
  expect(last.items.map(({ id: runId }) => runId)).toEqual(['a-tie', 'z-old']);
  expect(last.nextCursor).toBeNull();
});

const cursorOf = (text: string) => Buffer.from(text).toString('base64url');
const canonical = cursorOf('{"i":"ab","s":1}');
it.each([
  ['bad alphabet', `${canonical}=`],
  ['noncanonical trailing bits', `${canonical.slice(0, -1)}R`],
  ['invalid UTF-8 embedded in an otherwise valid position', Buffer.concat([Buffer.from('{"i":"'), Buffer.from([255]), Buffer.from('","s":1}')]).toString('base64url')],
  ['invalid JSON', cursorOf('{')],
  ['null position', cursorOf('null')],
  ['extra field', cursorOf('{"i":"ab","s":1,"x":0}')],
  ['fractional timestamp', cursorOf('{"i":"ab","s":1.5}')],
  ['numeric id', cursorOf('{"i":7,"s":1}')],
  ['empty id', cursorOf('{"i":"","s":1}')],
])('rejects a history cursor with %s', async (_label, cursor) => {
  const { store } = fixture();
  const result = store.listRuns({ routineId: 'any-routine' }, { cursor });
  await expect(result).rejects.toBeInstanceOf(ToolInputError);
  await expect(result).rejects.toThrow('Invalid routine history cursor');
});

it.each([0, -1, 1.5, NaN])('refuses an invalid routine history page size (%s)', async (limit) => {
  const { store } = fixture();
  const result = store.listRuns({ routineId: 'routine-with-no-runs' }, { limit });
  await expect(result).rejects.toBeInstanceOf(ToolInputError);
  await expect(result).rejects.toThrow('Invalid routine history limit');
});

it('writes the next slot only for the live holder with the current expected slot', async () => {
  const { store, persistence } = fixture();
  const { id } = await store.create({ ...draft, schedule: { kind: 'daily', time: '13:00', timezone: 'UTC' } }, { creatorId: 'owner' });
  const update = { routineId: id, expected: clock + 3_600_000, nextRunAt: clock + 7_200_000, holderId: 'a', now: clock };
  expect(persistence.setNextRunAt({ ...update, holderId: 'other' })).toBe(false);
  expect(persistence.setNextRunAt({ ...update, expected: clock })).toBe(false);
  expect((await store.get({ id }))?.nextRunAt).toBe(clock + 3_600_000);
  expect(persistence.setNextRunAt(update)).toBe(true);
  expect((await store.get({ id }))?.nextRunAt).toBe(clock + 7_200_000);
});

it('releases only the matching lease and lists in-flight runs across holder handover', async () => {
  const { store, persistence } = fixture();
  const first = await store.create(draft, { creatorId: 'owner' });
  const second = await store.create(draft, { creatorId: 'owner' });
  const successor = { holderId: 'b', now: clock, ttlMs: 60_000 };
  expect(persistence.insertRun({ run: { ...run(first.id, 'finished'), trigger: 'manual', status: 'succeeded', slotAt: null } })).toBe(true);
  expect(persistence.insertRun({ run: run(first.id, 'old-holder') })).toBe(true);
  persistence.releaseLease({ holderId: 'b' });
  expect(persistence.acquireLease(successor)).toBe(false);
  persistence.releaseLease({ holderId: 'a' });
  expect(persistence.acquireLease(successor)).toBe(true);
  expect(persistence.insertRun({ run: { ...run(second.id, 'new-holder'), status: 'queued' } }, { holderId: 'b' })).toBe(true);
  expect(persistence.listInFlight({}).map(({ id, holderId }) => [id, holderId]).sort()).toEqual([
    ['new-holder', 'b'], ['old-holder', 'a'],
  ]);
  expect(persistence.listInFlight({ excludeHolderId: 'b' }).map(({ id }) => id)).toEqual(['old-holder']);
});

it('requires the active approval reference before changing a waiting run and expires it on completion', async () => {
  const { store, persistence } = fixture();
  const { id } = await store.create(draft, { creatorId: 'owner' });
  expect(persistence.insertRun({ run: run(id) })).toBe(true);
  await store.setApproval({ runId: 'run', state: 'waiting' }, { ref: 'visible-card', since: clock });
  await store.setApproval({ runId: 'run', state: 'declined' });
  expect(await store.getLatestRun({ routineId: id })).toMatchObject({
    status: 'running', approvalState: 'waiting', approvalRef: 'visible-card', approvalSince: clock,
  });
  persistence.updateRun({ id: 'run', patch: { status: 'succeeded', completedAt: clock + 200 } });
  await store.setApproval({ runId: 'run', state: 'approved' }, { expectedRef: 'visible-card' });
  expect(persistence.getLatestRun({ routineId: id })).toMatchObject({
    status: 'succeeded', completedAt: clock + 200, approvalState: 'expired', approvalRef: 'visible-card', approvalSince: clock,
  });
});

it('persists creator kind across reopen and refuses to change it through an edit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'routine-kind-')); dirs.push(dir);
  const file = join(dir, 'r.db');
  const first = fixture('a', file);
  const agent = await first.store.create(draft, { creatorId: 'agent-1', createdByKind: 'agent' });
  const person = await first.store.create(draft, { creatorId: 'person-1', createdByKind: 'person' });
  first.db.close();
  const reopened = fixture('a', file);
  const patch = { name: 'Renamed', createdByKind: 'person' as const };
  await reopened.store.update({ id: agent.id, patch });
  expect((await reopened.store.get({ id: agent.id }))?.createdByKind).toBe('agent');
  expect((await reopened.store.get({ id: person.id }))?.createdByKind).toBe('person');
  expect(reopened.persistence.list().find(row => row.id === agent.id)?.createdByKind).toBe('agent');
});

it('upgrades a pinned v1 database without rewriting its routines or history', async () => {
  const { runMigrations } = await import('@jini-ai/db/migrate');
  const { sqliteKernel } = await import('@jini-ai/db/kernel/sqlite');
  const { JINI_ROUTINES_MIGRATIONS, migrateJiniRoutines } = await import('../migrations/index.js');
  const db = new Database(':memory:'); handles.push(db);
  const kernel = sqliteKernel<unknown>({ source: db });
  await runMigrations(kernel, JINI_ROUTINES_MIGRATIONS.slice(0, 1), { ledgerTable: JINI_ROUTINES_LEDGER_TABLE, historyCheck: 'ordered-prefix' });
  db.prepare(`INSERT INTO jini_routines (scope,id,name,prompt,schedule,target,context,creator_id,enabled,revision,created_at,updated_at)
    VALUES ('a','legacy','Brief','Brief',?,?,'{}','owner',1,1,1,1)`).run(JSON.stringify(draft.schedule), JSON.stringify(draft.target));
  db.exec(`INSERT INTO jini_routine_runs (scope,id,routine_id,trigger,status,catch_up,holder_id,
    project_id,conversation_id,agent_run_id,started_at,completed_at,approval_state)
    VALUES ('a','legacy-run','legacy','manual','succeeded',0,'old-host','p','c','run',1,2,'none')`);
  const before = db.prepare('SELECT * FROM jini_routines').get();
  const history = db.prepare('SELECT * FROM jini_routine_runs').all();
  expect((await migrateJiniRoutines({ kernel, runMigrations })).applied).toEqual(['0002_jini_routine_creator_kind']);
  expect(db.prepare('SELECT * FROM jini_routines').get()).toEqual({ ...(before as Record<string, unknown>), created_by_kind: 'person' });
  expect(db.prepare('SELECT * FROM jini_routine_runs').all()).toEqual(history);
  const { store } = createSqliteRoutineStore({ db, scope: 'a' });
  expect((await store.get({ id: 'legacy' }))?.createdByKind).toBe('person');
  expect((await migrateJiniRoutines({ kernel, runMigrations })).applied).toEqual([]);
});
