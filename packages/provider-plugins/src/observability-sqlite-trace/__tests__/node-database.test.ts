import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import * as traceLoader from '../load.js';
import { createLaunchRecorder } from '../launch.js';
import { adaptTraceDriver, enableTraceWal } from '../node-database.js';
import { migrate } from '../schema.js';
import { createSqliteObservabilityProvider, createSqliteTraceProvider } from '../index.js';

it('keeps the WAL setup failure when closing also fails', async () => {
  const wal = new Error('cannot set WAL mode');
  const cleanup = new Error('cannot close database');
  const prepare = vi.fn(() => ({ get: () => ({ user_version: 0 }) }));
  const exec = vi.fn(() => { throw wal; });
  const close = vi.fn(() => { throw cleanup; });
  await expect(Promise.resolve().then(() => enableTraceWal({ exec, close, prepare }))).rejects.toBe(wal);
  expect(exec).toHaveBeenCalledExactlyOnceWith('PRAGMA journal_mode = WAL');
  expect(close).toHaveBeenCalledTimes(1);
});

it('prepares a write once, keeps a bounded number and lets them go on close', () => {
  const prepare = vi.fn(() => ({ run: () => ({ changes: 1 }), all: () => [] }));
  const db = adaptTraceDriver({ exec: () => {}, prepare, inTransaction: () => false, close: () => {} });
  db.run({ sql: 'first' });
  db.run({ sql: 'first' });
  expect(prepare).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 128; i++) db.run({ sql: `other ${i}` });
  db.run({ sql: 'first' });
  expect(prepare).toHaveBeenCalledTimes(130);
  db.close();
  db.run({ sql: 'other 127' });
  expect(prepare).toHaveBeenCalledTimes(131);
});

it('exports the real synchronous database opener and uses it in the trace loader', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jini-trace-opener-'));
  try {
    const settings = { path: join(root, 'nested', 'trace.sqlite') };
    const open = traceLoader.openSqliteTraceDatabase;
    const db = open(settings);
    try {
      db.exec({ sql: 'CREATE TABLE sample (name TEXT)' });
      expect(db.run({ sql: 'INSERT INTO sample VALUES (?)', params: ['trace'] })).toBe(1);
      expect(db.query({ sql: 'SELECT name FROM sample' })).toEqual([{ name: 'trace' }]);
      expect(db.query({ sql: 'PRAGMA synchronous' })).toEqual([{ synchronous: 1 }]);
      expect(db.query({ sql: 'PRAGMA wal_autocheckpoint' })).toEqual([{ wal_autocheckpoint: 4000 }]);
    } finally {
      db.close();
    }
    const loadProviders = vi.fn(async () => ({ ports: new Map(), dispose: async () => {} }));
    const trace = await traceLoader.openSqliteTrace({ settings, loadProviders }, { manifestPath: 'trace-manifest.json' });
    try {
      expect(loadProviders).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ settings }),
        { factoryOptions: expect.objectContaining({ open }) },
      );
    } finally {
      await trace.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([['off', 0], ['normal', 1], ['full', 2], ['extra', 3]] as const)(
  'applies the host synchronous mode %s to the provider connection',
  async (synchronous, mode) => {
    const db = traceLoader.openSqliteTraceDatabase({ path: ':memory:' });
    const provider = createSqliteObservabilityProvider({ path: ':memory:', synchronous }, { open: () => db });
    const close = db.close;
    let observed: unknown;
    // Read the actual writer connection after the queued incident has been persisted.
    db.close = () => {
      observed = db.query({ sql: 'PRAGMA synchronous' });
      close();
    };
    provider.port.reportError({ error: new Error('Trace test incident'), context: { operation: 'example' } });
    await provider.dispose({});
    expect(observed).toEqual([{ synchronous: mode }]);
  },
);

it('preserves the caller aggregate message and both failures when rollback fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jini-trace-rollback-'));
  const db = traceLoader.openSqliteTraceDatabase({ path: join(root, 'trace.sqlite') });
  const exec = DatabaseSync.prototype.exec;
  const rollback = new Error('rollback unavailable');
  const original = new AggregateError([new Error('write failed')], 'Could not persist trace rows.');
  const spy = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql: string) {
    // Fail only cleanup so SQLite still starts a real transaction.
    if (sql === 'ROLLBACK') throw rollback;
    return exec.call(this, sql);
  });
  try {
    const failure = await db.transaction({ work: () => { throw original; } }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AggregateError);
    expect(failure).toMatchObject({ message: original.message, errors: [original, rollback] });
    expect(spy).toHaveBeenCalledWith('ROLLBACK');
  } finally {
    spy.mockRestore();
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

it.each(['DELETE', 'WAL'])('defers schema validation to the provider in %s mode when requested', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'jini-trace-defer-schema-'));
  try {
    const path = join(root, 'trace.sqlite');
    const original = new DatabaseSync(path);
    try {
      original.exec(`PRAGMA journal_mode = ${mode}; PRAGMA user_version = 999`);
      expect(() => traceLoader.openSqliteTraceDatabase({ path })).toThrow(/schema/i);
      const db = traceLoader.openSqliteTraceDatabase({ path }, { validateSchema: false });
      try {
        expect(db.query({ sql: 'PRAGMA user_version' })).toEqual([{ user_version: 999 }]);
      } finally {
        db.close();
      }
    } finally {
      original.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('builds the lookup index inline for a new file and off thread for an existing populated file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'trace-index-'));
  const db = traceLoader.openSqliteTraceDatabase({ path: join(root, 'trace.sqlite') });
  try {
    const buildIndex = vi.spyOn(db, 'buildIndex');
    const lookup = { sql: 'EXPLAIN QUERY PLAN SELECT span_id FROM spans WHERE trace_id = ?', params: ['trace'] };
    await migrate({ db });
    expect(buildIndex).not.toHaveBeenCalled();
    expect(db.query(lookup)).toEqual([expect.objectContaining({ detail: expect.stringContaining('USING INDEX spans_by_trace_id') })]);

    for (const table of ['turns', 'tool_calls'] as const) {
      const plan = db.query({ sql: `EXPLAIN QUERY PLAN SELECT * FROM ${table} WHERE trace_id = ?`, params: ['trace'] });
      expect(plan).toEqual([expect.objectContaining({ detail: expect.stringContaining(`USING INDEX ${table}_by_trace_id`) })]);
    }

    db.exec({ sql: 'DROP INDEX spans_by_trace_id' });
    db.run({ sql: `INSERT INTO spans (app, scenario, "commit", span_id, trace_id, kind, name, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, params: ['a', 's', 'c', 'span', 'trace', 'operation', 'sample', 1] });
    await migrate({ db });
    expect(buildIndex).toHaveBeenCalledTimes(1);
    // SQLite refreshes the connection's schema after the external DDL on a real statement.
    expect(db.query({ sql: 'SELECT span_id FROM spans WHERE trace_id = ?', params: ['trace'] })).toEqual([{ span_id: 'span' }]);
    expect(db.query(lookup)).toEqual([expect.objectContaining({ detail: expect.stringContaining('USING INDEX spans_by_trace_id') })]);
    await migrate({ db });
    expect(buildIndex).toHaveBeenCalledTimes(1);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('keeps the trace database usable when the optional index worker fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'trace-index-'));
  const db = traceLoader.openSqliteTraceDatabase({ path: join(root, 'trace.sqlite') });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await db.buildIndex!({ sql: 'CREATE INDEX optional_idx ON missing_table (trace_id)' });
    expect(warn).toHaveBeenCalledExactlyOnceWith('Could not build the optional SQLite trace index.');
    expect(db.query({ sql: 'SELECT 1 AS ready' })).toEqual([{ ready: 1 }]);
  } finally {
    warn.mockRestore();
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('validates factory launch options and shares a launch until both providers close', async () => {
  const root = await mkdtemp(join(tmpdir(), 'trace-launch-'));
  const path = join(root, 'trace.sqlite');
  const open = traceLoader.openSqliteTraceDatabase;
  const settings = { path, app: 'test', scenario: 'launch', commit: 'test' };
  for (const factory of [createSqliteTraceProvider, createSqliteObservabilityProvider]) {
    expect(() => factory(settings, { open, launch: { appVersion: 1 } })).toThrow(/launch.appVersion/);
    expect(() => factory(settings, { open, launch: { windowsRoot: 'relative' } })).toThrow(/launch.windowsRoot/);
  }
  const options = { open, launch: { appVersion: '2.1.0' } };
  const ai = createSqliteTraceProvider(settings, options);
  const observability = createSqliteObservabilityProvider(settings, options);
  let reader: DatabaseSync | undefined;
  try {
    // Dispose is queued behind each store's opening write.
    await ai.dispose({});
    reader = new DatabaseSync(path, { readOnly: true });
    const launches = reader.prepare('SELECT app_version, stopped_at, active_connections FROM launches');
    await vi.waitFor(() => expect(launches.all()).toEqual([{ app_version: '2.1.0', stopped_at: null, active_connections: 1 }]));
    await observability.dispose({});
    expect(launches.all()).toEqual([{ app_version: '2.1.0', stopped_at: expect.any(Number), active_connections: 0 }]);
  } finally {
    reader?.close();
    await Promise.all([ai.dispose({}), observability.dispose({})]);
    await rm(root, { recursive: true, force: true });
  }
});

it('rolls back launch row stamps when the launch record cannot be stored', async () => {
  const root = await mkdtemp(join(tmpdir(), 'trace-launch-'));
  const db = traceLoader.openSqliteTraceDatabase({ path: join(root, 'trace.sqlite') });
  try {
    await migrate({ db });
    const recorder = createLaunchRecorder({ tags: { app: 'test', scenario: 'launch', commit: 'test' } });
    vi.spyOn(db, 'run').mockImplementationOnce(() => { throw new Error('Launch write failed'); });
    await expect(recorder.attach(db)).rejects.toThrow('Launch write failed');
    expect(await db.query({ sql: "SELECT name FROM sqlite_temp_schema WHERE type = 'trigger'" })).toEqual([]);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
