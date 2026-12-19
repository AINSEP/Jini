import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import {
  createKernelSqliteEventLog, createSqliteEventLog, SQLITE_EVENT_LOG_SCHEMA,
  type SqliteEventLogDatabase,
} from '../sql/sqlite.js';

// A package test supplies its own clock port; the system clock lives in the platform package.
const testClock = { nowMs: () => Date.now() };

interface HostDatabase extends SqliteEventLogDatabase {
  projection: { id: string; value: number };
}

it('awaits readiness, routes through the injected kernel, and never closes it', async () => {
  const db = new Database(':memory:');
  const real = sqliteKernel<HostDatabase>({ source: db });
  let release!: () => void;
  const run = vi.spyOn(real, 'run');
  const transaction = vi.spyOn(real, 'transaction');
  const close = vi.fn(async () => {});
  const kernel: KyselyKernel<HostDatabase> = {
    ...real, ready: new Promise<void>(resolve => { release = resolve; }), close,
  };
  try {
    const pending = createKernelSqliteEventLog({ kernel, clock: { nowMs: () => 987 } });
    await Promise.resolve();
    expect(run).not.toHaveBeenCalled();
    release();
    const log = await pending;
    run.mockClear();
    expect(await log.appendWithResult({ runId: 'r', event: 'e', data: { n: 1 } }))
      .toEqual({ kind: 'inserted', entry: { id: '1', event: 'e', data: { n: 1 }, recordedAt: 987 } });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(await log.replay({ runId: 'r', afterCursor: null })).toEqual({
      kind: 'ok', entries: [{ id: '1', event: 'e', data: { n: 1 }, recordedAt: 987 }],
    });
    await log.listRunIds({});
    await log.drop({ runId: 'r' });
    expect(transaction).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(4);
    expect(db.prepare('SELECT * FROM jini_event_log_runs').all()).toEqual([]);
    await log.close({}); await log.close({});
    expect(close).not.toHaveBeenCalled();
    expect(db.open).toBe(true);
  } finally { release(); db.close(); }
});

it('commits event and projection together and rolls back both on projection failure or host refusal', async () => {
  const db = new Database(':memory:');
  db.exec(`${SQLITE_EVENT_LOG_SCHEMA} CREATE TABLE projection (id TEXT PRIMARY KEY, value INTEGER NOT NULL);`);
  const kernel = sqliteKernel<HostDatabase>({ source: db });
  try {
    const log = await createKernelSqliteEventLog({ kernel, clock: testClock }, { schemaSetup: 'host' });
    const event = { runId: 'r', event: 'e', data: 1 };
    await kernel.transaction(async () => {
      await log.append(event);
      await kernel.run(tx => tx.insertInto('projection').values({ id: 'p', value: 1 }).execute());
    });
    expect(db.prepare('SELECT id, value FROM projection').all()).toEqual([{ id: 'p', value: 1 }]);
    expect(db.prepare('SELECT cursor FROM jini_event_log_entries').all()).toEqual([{ cursor: 1 }]);
    await expect(kernel.transaction(async () => {
      await log.append({ ...event, data: 2 });
      await kernel.run(tx => tx.insertInto('projection').values({ id: 'p', value: 2 }).execute());
    })).rejects.toThrow(/UNIQUE/);
    // A refusal is a value; the host chooses to abort using its existing exception path.
    const denied = new Error('host rejected capacity receipt');
    const full = await createKernelSqliteEventLog({ kernel, clock: testClock }, { maxEntriesPerRun: 1, schemaSetup: 'host' });
    await expect(kernel.transaction(async () => {
      await kernel.run(tx => tx.updateTable('projection').set({ value: 3 }).where('id', '=', 'p').execute());
      const result = await full.appendWithResult(event, { retentionPolicy: 'reject' });
      expect(result).toEqual({ kind: 'capacity-exceeded', maxEntriesPerRun: 1 });
      throw denied;
    })).rejects.toBe(denied);
    expect(db.prepare('SELECT id, value FROM projection').all()).toEqual([{ id: 'p', value: 1 }]);
    expect(db.prepare('SELECT cursor, data FROM jini_event_log_entries').all()).toEqual([{ cursor: 1, data: '1' }]);
    expect((await log.append({ ...event, data: 3 })).id).toBe('2');
    // Drop participates in the same outer transaction too.
    await expect(kernel.transaction(async () => { await log.drop({ runId: 'r' }); throw denied; })).rejects.toBe(denied);
    expect(await log.listRunIds({})).toEqual(['r']);
  } finally { db.close(); }
});

it('blocks concurrent callers until an outer transaction completes, then allocates contiguous cursors', async () => {
  const db = new Database(':memory:');
  const kernel = sqliteKernel<SqliteEventLogDatabase>({ source: db });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const inside = new Promise<void>(resolve => { entered = resolve; });
  try {
    const log = await createKernelSqliteEventLog({ kernel, clock: testClock });
    const outer = kernel.transaction(async () => {
      const first = await log.append({ runId: 'r', event: 'e', data: 1 });
      entered();
      await gate;
      const second = await log.append({ runId: 'r', event: 'e', data: 2 });
      return [first.id, second.id];
    });
    await inside;
    const concurrent = log.append({ runId: 'r', event: 'e', data: 3 });
    release();
    expect(await outer).toEqual(['1', '2']);
    expect((await concurrent).id).toBe('3');
    const rest = await Promise.all(Array.from({ length: 8 }, (_, n) => log.append({ runId: 'r', event: 'e', data: n + 4 })));
    expect(rest.map(entry => entry.id)).toEqual(['4', '5', '6', '7', '8', '9', '10', '11']);
  } finally { release(); db.close(); }
});

it('replay reads one snapshot: run, oldest retained cursor and entries come from a single statement', async () => {
  const db = new Database(':memory:');
  try {
    const log = await createKernelSqliteEventLog({ kernel: sqliteKernel<SqliteEventLogDatabase>({ source: db }), clock: testClock }, { maxEntriesPerRun: 3 });
    for (const n of [1, 2, 3, 4, 5]) await log.append({ runId: 'r', event: 'e', data: n });
    const prepare = vi.spyOn(db, 'prepare');
    // One statement leaves no point where another process could evict between gap check and read.
    expect(await log.replay({ runId: 'r', afterCursor: '2' })).toEqual({
      kind: 'ok', entries: [3, 4, 5].map(n => ({ id: String(n), event: 'e', data: n, recordedAt: expect.any(Number) })),
    });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(await log.replay({ runId: 'r', afterCursor: '1' })).toEqual({ kind: 'replay-gap', requestedCursor: '1', oldestAvailableCursor: '3' });
    expect(await log.replay({ runId: 'r', afterCursor: '5' })).toEqual({ kind: 'ok', entries: [] });
    expect(await log.replay({ runId: 'r', afterCursor: null }))
      .toMatchObject({ kind: 'ok', truncated: true, entries: [{ id: '3' }, { id: '4' }, { id: '5' }] });
    expect(await log.replay({ runId: 'missing', afterCursor: null })).toEqual({ kind: 'unknown-run' });
    await log.drop({ runId: 'r' });
    await log.append({ runId: 'empty', event: 'e', data: 1 });
    db.prepare("DELETE FROM jini_event_log_entries WHERE run_id = 'empty'").run();
    // Every entry evicted: the gap is measured from next_cursor, with no oldest cursor to report.
    expect(await log.replay({ runId: 'empty', afterCursor: '0' }))
      .toEqual({ kind: 'replay-gap', requestedCursor: '0', oldestAvailableCursor: null });
    expect(await log.replay({ runId: 'empty', afterCursor: null })).toEqual({ kind: 'ok', entries: [] });
  } finally { db.close(); }
});

it('replays through a read-only kernel with host-managed schema', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jini-event-log-'));
  const path = join(dir, 'log.db');
  try {
    const writer = new Database(path);
    const seeded = await createKernelSqliteEventLog({ kernel: sqliteKernel<SqliteEventLogDatabase>({ source: writer }), clock: testClock });
    await seeded.append({ runId: 'r', event: 'e', data: 1 });
    writer.close();
    const reader = new Database(path, { readonly: true, fileMustExist: true });
    try {
      const log = await createKernelSqliteEventLog({ kernel: sqliteKernel<SqliteEventLogDatabase>({ source: reader }), clock: testClock }, { schemaSetup: 'host' });
      expect(await log.replay({ runId: 'r', afterCursor: null }))
        .toMatchObject({ kind: 'ok', entries: [{ id: '1', event: 'e', data: 1 }] });
    } finally { reader.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('replays inside a host run() body on the same executor', async () => {
  const db = new Database(':memory:');
  const kernel = sqliteKernel<SqliteEventLogDatabase>({ source: db });
  try {
    const log = await createKernelSqliteEventLog({ kernel, clock: testClock });
    await log.append({ runId: 'r', event: 'e', data: 1 });
    const result = await kernel.run(() => log.replay({ runId: 'r', afterCursor: null }));
    expect(result).toMatchObject({ kind: 'ok', entries: [{ id: '1' }] });
  } finally { db.close(); }
});

it('rejects non-SQLite kernels and propagates readiness failures without querying or closing', async () => {
  const db = new Database(':memory:');
  const real = sqliteKernel<SqliteEventLogDatabase>({ source: db });
  const run = vi.spyOn(real, 'run');
  const close = vi.fn(async () => {});
  try {
    await expect(createKernelSqliteEventLog({ kernel: { ...real, dialect: 'postgres', close }, clock: testClock }))
      .rejects.toThrow(/SQLite better-sqlite3 kernel/);
    await expect(createKernelSqliteEventLog({ kernel: { ...real, transport: 'pglite', close }, clock: testClock }))
      .rejects.toThrow(/SQLite better-sqlite3 kernel/);
    const failure = new Error('migration failed');
    await expect(createKernelSqliteEventLog({ kernel: { ...real, ready: Promise.reject(failure), close }, clock: testClock }))
      .rejects.toBe(failure);
    expect(run).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  } finally { db.close(); }
});


it('host schema mode only validates columns and never executes local DDL', async () => {
  const db = new Database(':memory:');
  db.exec(SQLITE_EVENT_LOG_SCHEMA);
  const prepare = vi.spyOn(db, 'prepare');
  try {
    const log = await createKernelSqliteEventLog({ kernel: sqliteKernel<SqliteEventLogDatabase>({ source: db }), clock: testClock }, { schemaSetup: 'host' });
    expect(prepare.mock.calls.map(([sql]) => sql)).toEqual([
      'select "run_id", "next_cursor" from "jini_event_log_runs" limit ?',
      'select "run_id", "cursor", "event", "data", "recorded_at", "dedupe_key" from "jini_event_log_entries" limit ?',
    ]);
    expect(await log.listRunIds({})).toEqual([]);
  } finally { db.close(); }
});

it.each(['kernel', 'synchronous'])('pages retained events and looks up run-scoped ids (%s)', async adapter => {
  const db = new Database(':memory:');
  const clock = { nowMs: () => 91 };
  try {
    const options = { maxEntriesPerRun: 3 };
    const log = adapter === 'kernel'
      ? await createKernelSqliteEventLog({ kernel: sqliteKernel<SqliteEventLogDatabase>({ source: db }), clock }, options)
      : createSqliteEventLog({ db, clock }, options);
    const entries = [];
    for (const n of [1, 2, 3, 4]) entries.push(await log.append({ runId: 'r', event: 'test', data: n }, { dedupeKey: 'host-' + n }));
    const page = { runId: 'r', afterCursor: null };
    expect(await log.replay(page, { limit: 2 })).toEqual({ kind: 'ok', truncated: true, entries: entries.slice(1, 3) });
    expect(await log.replay({ ...page, afterCursor: '3' }, { limit: 2 })).toEqual({ kind: 'ok', entries: entries.slice(3) });
    expect(await log.replay({ ...page, afterCursor: '0' }, { limit: 1 }))
      .toEqual({ kind: 'replay-gap', requestedCursor: '0', oldestAvailableCursor: '2' });
    expect(await log.replay(page)).toEqual({ kind: 'ok', truncated: true, entries: entries.slice(1) });
    await expect(log.replay(page, { limit: 0 })).rejects.toThrow(RangeError);
    expect(await log.getEvent({ runId: 'r', eventId: '3' })).toEqual(entries[2]);
    expect(await log.getEvent({ runId: 's', eventId: '3' })).toBeUndefined();
    expect(await log.getEvent({ runId: 'r', eventId: '1' })).toBeUndefined();
    expect(await log.getEvent({ runId: 'r', eventId: 'host-3' }, { by: 'dedupe-key' })).toEqual(entries[2]);
    expect(await log.getEvent({ runId: 'r', eventId: 'host-1' }, { by: 'dedupe-key' })).toBeUndefined();
    await expect(log.getEvent({ runId: 'r', eventId: 'host-3' })).rejects.toThrow('invalid replay cursor');
  } finally { db.close(); }
});
