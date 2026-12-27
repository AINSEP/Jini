import { SQLITE_ROUTINE_REPORTED_MATCHES_SCHEMA } from '../sql/migrations/0005_jini_routine_reported_matches.js';
import { SQLITE_ROUTINE_AHEAD_SCHEMA } from '../sql/migrations/0004_jini_routine_ahead.js';
import Database from 'better-sqlite3';
import { afterEach, expect, it } from 'vitest';
import { createSqliteRoutineStore, JINI_ROUTINES_MIGRATIONS, JINI_ROUTINES_LEDGER_TABLE,
  SQLITE_ROUTINES_SCHEMA, SQLITE_ROUTINE_CREATOR_KIND_SCHEMA, SQLITE_ROUTINE_JOBS_SCHEMA } from '../sql/routine-store.sqlite.js';
import type { RoutineRun } from '../types.js';

const clock = Date.UTC(2026, 11, 20);
const databases: Database.Database[] = [];
const draft = { name: 'Send the brief', prompt: '', target: { mode: 'create_each_run' } as const,
  schedule: { kind: 'hourly', minute: 5 } as const, job: { kind: 'host-brief', input: { channelId: 'chat' } } };

function fixture() {
  const db = new Database(':memory:');
  databases.push(db);
  db.pragma('foreign_keys = ON');
  db.exec(SQLITE_ROUTINES_SCHEMA);
  db.exec(SQLITE_ROUTINE_CREATOR_KIND_SCHEMA);
  db.exec(SQLITE_ROUTINE_JOBS_SCHEMA);
  db.exec(SQLITE_ROUTINE_AHEAD_SCHEMA);
  db.exec(SQLITE_ROUTINE_REPORTED_MATCHES_SCHEMA);
  db.exec(`CREATE TABLE ${JINI_ROUTINES_LEDGER_TABLE} (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)`);
  for (const step of JINI_ROUTINES_MIGRATIONS) {
    db.prepare(`INSERT INTO ${JINI_ROUTINES_LEDGER_TABLE} VALUES (?, ?, 'now')`).run(step.id, step.checksum);
  }
  return db;
}

function run(routineId: string, id: string, startedAt: number, slotAt = startedAt): RoutineRun {
  return { id, routineId, trigger: 'scheduled', status: 'running', startedAt, slotAt, completedAt: null,
    summary: null, error: null, errorCode: null };
}

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

it('round-trips job fields and filters by kind, enabled state and trusted tenant', async () => {
  const db = fixture();
  const options = { now: () => clock };
  const { store } = createSqliteRoutineStore({ db, scope: 'scope' }, options);
  const fields = {
    limits: { tokens: 10 }, delivery: { channels: ['chat'], severity: 'normal' as const },
    grants: { browser: 'read' as const }, spend: { autoPay: false },
    anchor: { source: 'calendar', id: 'brief', offsetMs: -1 }, importIssue: 'Event moved',
    warnings: [{ code: 'ROUTINE_ENGINE_LACKS_TOOLS', message: 'This engine does not provide tools' }],
    approvalPending: true,
  };
  const row = await store.create({ ...draft, ...fields, enabled: false, context: { skillIds: ['brief'] } },
    { creatorId: 'owner', tenant: 'first' });
  await store.create(draft, { creatorId: 'owner', tenant: 'second' });
  const reopened = createSqliteRoutineStore({ db, scope: 'scope' }, options).store;
  expect(await reopened.list({ kind: 'host-brief', enabled: false, tenant: 'first' })).toEqual([expect.objectContaining({
    id: row.id, job: draft.job, context: { skillIds: ['brief'] }, ...fields,
  })]);
  expect(await reopened.list({ kind: 'host-brief', enabled: true, tenant: 'first' })).toEqual([]);
  await reopened.update({ id: row.id, patch: { job: null, warnings: null, approvalPending: false } });
  expect(await reopened.list({ kind: 'agent-prompt', tenant: 'first' })).toEqual([
    expect.objectContaining({ id: row.id, approvalPending: false, warnings: null }),
  ]);
});

it('allocates one sequence per winning claim and preserves generic run refs, usage and entries', async () => {
  const db = fixture();
  const options = { now: () => clock, holderId: 'owner' };
  const { store, persistence } = createSqliteRoutineStore({ db, scope: 'scope' }, options);
  const sibling = createSqliteRoutineStore({ db, scope: 'scope' }, options).persistence;
  persistence.acquireLease({ holderId: 'owner', now: clock, ttlMs: 100_000 });
  const row = await store.create(draft, { creatorId: 'owner' });
  const slot = row.nextRunAt!;
  const input = { routineId: row.id, expectedNextRunAt: slot, nextRunAt: slot + 3_600_000, now: clock, holderId: 'owner' };
  expect(persistence.claimDueSlot({ ...input, run: run(row.id, 'first', clock, slot) })).toEqual({ claimed: true });
  expect(sibling.claimDueSlot({ ...input, run: run(row.id, 'loser', clock, slot) })).toEqual({ claimed: false, reason: 'slot-moved' });
  persistence.appendRunEntry!({ runId: 'first', level: 'info', text: 'Sent', createdAt: clock });
  persistence.updateRun({ id: 'first', patch: { status: 'succeeded', refs: { notificationId: 'notice' }, tokens: 24, costMicros: 78 } });
  const nextSlot = input.nextRunAt;
  expect(sibling.claimDueSlot({ ...input, expectedNextRunAt: nextSlot, nextRunAt: nextSlot + 3_600_000,
    run: run(row.id, 'second', clock + 1, nextSlot) })).toEqual({ claimed: true });
  const { items } = await store.listRuns({ routineId: row.id });
  expect(items).toHaveLength(2);
  expect(items[0]).toMatchObject({ id: 'second', sequence: 2 });
  expect(items[1]).toMatchObject({ id: 'first', sequence: 1, refs: { notificationId: 'notice' }, tokens: 24, costMicros: 78 });
  expect(items[1]).not.toHaveProperty('projectId');
  expect(await store.listRunEntries!({ runId: 'first' })).toEqual([
    { sequence: 1, level: 'info', text: 'Sent', createdAt: clock },
  ]);
});

it('keeps active history, the last terminal run and the host veto when pruning by both age and count', async () => {
  const db = fixture();
  let now = clock;
  const { store, persistence } = createSqliteRoutineStore({ db, scope: 'scope' }, {
    now: () => now, holderId: 'owner', historyLimit: 2, historyMaxAgeMs: 10, keep: (run) => run.id === 'veto',
  });
  persistence.acquireLease({ holderId: 'owner', now, ttlMs: 100_000 });
  const row = await store.create(draft, { creatorId: 'owner' });
  for (const [index, id] of ['pruned', 'veto', 'last'].entries()) {
    expect(persistence.insertRun({ run: run(row.id, id, clock + index) })).toBe(true);
    persistence.updateRun({ id, patch: { status: 'succeeded', completedAt: clock + index } });
  }
  now += 20;
  expect(persistence.insertRun({ run: run(row.id, 'active', now) })).toBe(true);
  const history = await store.listRuns({ routineId: row.id });
  expect(history.items.map(({ id }) => id)).toEqual(['active', 'last', 'veto']);
});
