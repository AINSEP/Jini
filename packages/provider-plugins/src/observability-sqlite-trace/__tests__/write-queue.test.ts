import { afterEach, expect, it, vi } from 'vitest';
import { inspect } from 'node:util';
import { migrate } from '../schema.js';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { createSqliteTraceStore } from '../store.js';
import type { SqliteTraceDiagnostic } from '../index.js';
import type { SqliteTraceDatabase } from '../contract.js';
import { createFlushWaiter, createWriteQueue } from '../write-queue.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'queue', commit: 'one' };
const sample = (ts: number) => ({ ts, role: 'daemon' as const, pid: 1, rss: 1 });

it('bounds ordinary writes and reserves capacity for incident causes', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags });
  for (let i = 0; i < 2_050; i++) store.recordResourceSample(sample(i));
  for (let i = 0; i < 130; i++) {
    store.recordError({ errorId: String(i), operation: 'dispatch', message: 'cause', occurredAt: i });
  }
  expect(store.droppedWrites({})).toBe(132);
  expect(store.recordingStats()).toMatchObject({ dropped: 132, lastSavedAt: null });
  await store.flush({});
  expect(await db.query({ sql: 'SELECT count(*) AS count FROM resource_samples' })).toEqual([{ count: 1_920 }]);
  expect(await db.query({ sql: 'SELECT count(*) AS count FROM errors' })).toEqual([{ count: 128 }]);
  expect(await db.query({ sql: 'SELECT value FROM trace_counters WHERE name = ?', params: ['dropped'] })).toEqual([{ value: 132 }]);
  await expect(store.storedLosses({})).resolves.toBe(132);
  await store.close({});
});

it('loses only a refused record, not its batch', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  await migrate({ db });
  await db.exec({ sql: `CREATE TRIGGER reject_sample BEFORE INSERT ON resource_samples
    WHEN NEW.ts = 2 BEGIN SELECT RAISE(ABORT, 'rejected for rollback test'); END` });
  const failures: SqliteTraceDiagnostic[] = [];
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags }, {
    onFailure: event => failures.push(event),
  });
  store.recordResourceSample(sample(1));
  store.recordResourceSample(sample(2));
  await store.flush({});
  expect(await db.query({ sql: 'SELECT ts FROM resource_samples' })).toEqual([{ ts: 1 }]);
  expect(failures).toHaveLength(1);
  expect(failures[0]).toMatchObject({
    kind: 'constraint', 'db.sqlite.error_code': 1811,
    error: { code: 'sqlite_trace_record_failed', message: 'SQLite trace could not save a record: a trace database constraint was violated (code 1811). The record was dropped.' },
  });
  expect(failures[0]?.error).not.toHaveProperty('cause');
  expect(inspect(failures, { depth: null, showHidden: true })).not.toMatch(/rejected for rollback test|INSERT INTO|CREATE TRIGGER/);
  expect(store.droppedWrites({})).toBe(1);
  expect(store.recordingStats()).toMatchObject({ refused: 1, failedToSave: 0, lastSavedAt: expect.any(Number) });
  store.recordResourceSample(sample(3));
  await store.flush({});
  expect(await db.query({ sql: 'SELECT ts FROM resource_samples ORDER BY ts' })).toEqual([{ ts: 1 }, { ts: 3 }]);
  expect(await db.query({ sql: 'SELECT value FROM trace_counters' })).toEqual([{ value: 1 }]);
  await store.close({});
});

it('saves a hundred good records beside one bad one', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  await migrate({ db });
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags });
  for (let i = 0; i < 100; i++) store.recordResourceSample(sample(i));
  // A fraction is refused by the strict table's integer column.
  store.recordResourceSample(sample(100.5));
  await store.flush({});
  expect(await db.query({ sql: 'SELECT count(*) AS count FROM resource_samples' })).toEqual([{ count: 100 }]);
  expect(store.droppedWrites({})).toBe(1);
  await store.close({});
});

it.each([{ disk: 'full', errcode: 13 }, { disk: 'read-only', errcode: 8 }])('drops the whole batch without retrying on a $disk disk', async ({ errcode }) => {
  using database = openTestTraceDatabase();
  const { db } = database;
  await migrate({ db });
  let inserts = 0;
  const store = createSqliteTraceStore({
    tags, path: ':memory:', open: () => ({
      ...db,
      async run(statement) {
        if (!statement.sql.includes('resource_samples')) return db.run(statement);
        inserts += 1;
        throw Object.assign(new Error('refused'), { errcode });
      },
    }),
  });
  for (let i = 0; i < 3; i++) store.recordResourceSample(sample(i));
  await store.flush({});
  expect(inserts).toBe(1);
  expect(store.droppedWrites({})).toBe(3);
  await store.close({});
});

it('flush waits for the writes already admitted without waiting for all later batches', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  await migrate({ db });
  const enteredLaterBatch = createFlushWaiter();
  const releaseLaterBatch = createFlushWaiter();
  const store = createSqliteTraceStore({
    tags, path: ':memory:', open: () => ({
      ...db,
      async run(statement) {
        if (statement.params?.includes(200)) {
          enteredLaterBatch.resolve();
          await releaseLaterBatch.promise;
        }
        return db.run(statement);
      },
    }),
  });
  try {
    store.recordResourceSample(sample(1));
    const firstFlush = store.flush({});
    for (let i = 200; i < 203; i++) store.recordResourceSample(sample(i));
    await enteredLaterBatch.promise;
    await firstFlush;
    expect(await db.query({ sql: 'SELECT ts FROM resource_samples' })).toEqual([{ ts: 1 }]);
  } finally {
    releaseLaterBatch.resolve();
    await store.close({});
  }
});

it('reports local error admission with the incident reserve and while closing', async () => {
  using database = openTestTraceDatabase();
  // Stays open after the store lets go of it, so the saved count can be read.
  const store = createSqliteTraceStore({ open: () => ({ ...database.db, close: async () => {} }), path: ':memory:', tags });
  const port = createSqliteTraceObservabilityPort({ store });
  const report = () => port.reportError({ error: new Error('cause'), context: { operation: 'dispatch' } });
  try {
    for (let i = 0; i < 1_920; i++) store.recordResourceSample(sample(i));
    const admitted = Array.from({ length: 128 }, report);
    expect(admitted).toEqual(Array(128).fill(true));
    expect(report()).toBe(false);
    expect(store.droppedWrites({})).toBe(1);
    const closing = store.close({});
    expect(report()).toBe(false);
    await closing;
    expect(report()).toBe(false);
    expect(store.droppedWrites({})).toBe(3);
    // The third refusal came after the database was let go, so only this process knows of it.
    expect(await database.db.query({ sql: "SELECT value FROM trace_counters WHERE name = 'dropped'" })).toEqual([{ value: 2 }]);
  } finally {
    await store.close({});
  }
});

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

/** Each insert takes 1 ms on a clock only the driver moves. */
function slowQueue() {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  let open: number[] = [];
  const state = {
    saved: [] as number[], transactions: [] as number[], execs: [] as string[],
    refused: -1, next: 0, losses: 0, onCommit: () => {},
  };
  const db: SqliteTraceDatabase = {
    exec: ({ sql }) => { state.execs.push(sql); },
    run: ({ sql, params = [] }) => {
      now += 1;
      if (sql.includes('trace_counters')) {
        state.losses += Number(params[0]);
        return 1;
      }
      if (params[0] === state.refused) throw new TypeError('refused');
      open.push(params[0] as number);
      return 1;
    },
    query: () => [],
    async transaction({ work }) {
      open = [];
      const result = await work();
      state.saved.push(...open);
      state.transactions.push(open.length);
      state.onCommit();
      return result;
    },
    close: () => {},
  };
  const report = vi.fn();
  const queue = createWriteQueue({
    connect: async () => db, serialize: work => work(), afterCommit: () => undefined,
    close: async () => {}, report, shutdown: () => {},
  });
  const add = (count: number) => {
    for (let i = 0; i < count; i++) {
      const value = state.next++;
      queue.write(() => ({ sql: 'insert', params: [value] }));
    }
  };
  return { queue, state, report, add };
}

const upTo = (count: number) => Array.from({ length: count }, (_, value) => value);

it('keeps a short queue to 2 ms a transaction and gives a long one a whole batch', async () => {
  const { queue, state, add } = slowQueue();
  add(10);
  await queue.flush();
  expect(state.transactions).toEqual([2, 2, 2, 2, 2]);
  add(600);
  await queue.flush();
  expect(state.transactions[5]).toBe(128);
  await queue.close();
});

it('drains a long queue faster than a busy app fills it, in order', async () => {
  const { queue, state, add } = slowQueue();
  const allSaved = createFlushWaiter();
  // 60 more arrive in every turn, thirty times what a 2 ms transaction takes.
  state.onCommit = () => {
    if (state.next < 6_000) add(60);
    else if (state.saved.length === state.next) allSaved.resolve();
  };
  add(60);
  await allSaved.promise;
  expect(queue.droppedWrites()).toBe(0);
  expect(state.saved).toEqual(upTo(6_000));
  await queue.close();
});

it('retries a refused record alone, out of a whole batch, and keeps the order', async () => {
  const { queue, state, report, add } = slowQueue();
  state.refused = 5;
  add(600);
  await queue.flush();
  expect(state.saved).toEqual(upTo(600).filter(value => value !== 5));
  expect(state.losses).toBe(1);
  expect(queue.droppedWrites()).toBe(1);
  expect(report).toHaveBeenCalledTimes(1);
  await queue.close();
});

it('has flush wait for exactly what a long queue held before it', async () => {
  const { queue, state, add } = slowQueue();
  add(600);
  const flushed = queue.flush();
  add(5);
  await flushed;
  expect(state.saved).toEqual(upTo(600));
  await queue.flush();
  expect(state.saved).toEqual(upTo(605));
  await queue.close();
});

it('checkpoints only once enough is saved and the queue has stayed empty', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { queue, state, add } = slowQueue();
  add(10);
  await queue.flush();
  await vi.advanceTimersByTimeAsync(100);
  expect(state.execs).toEqual([]);
  add(200);
  await queue.flush();
  await vi.advanceTimersByTimeAsync(99);
  expect(state.execs).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(state.execs).toEqual(['PRAGMA wal_checkpoint(PASSIVE)']);
  await queue.close();
});

it('counts failed commits separately from shortened evidence', async () => {
  const store = createSqliteTraceStore({ open: () => { throw new Error('offline'); }, path: ':memory:', tags });
  store.recordResourceSample(sample(1));
  await store.flush({});
  expect(store.recordingStats()).toMatchObject({ failedToSave: 1, lastSavedAt: null });
  await store.close({});
  using database = openTestTraceDatabase();
  const saved = createSqliteTraceStore({ open: () => database.db, path: ':memory:', tags });
  saved.recordError({ errorId: 'long', operation: 'read', occurredAt: 1, message: 'a'.repeat(9000) });
  await saved.flush({});
  expect(saved.recordingStats()).toMatchObject({ cutShort: 1, failedToSave: 0, lastSavedAt: expect.any(Number) });
  await saved.close({});
});

it('keeps the first rare failure when repeats fill the incident reserve', async () => {
  using database = openTestTraceDatabase();
  const store = createSqliteTraceStore({ open: () => database.db, path: ':memory:', tags });
  for (let i = 0; i < 1920; i++) store.recordResourceSample(sample(i));
  for (let i = 0; i < 128; i++) store.recordError({ errorId: String(i), operation: 'save', message: 'busy', occurredAt: i });
  expect(store.recordError({ errorId: 'rare', operation: 'load', message: 'missing', occurredAt: 129 })).toBe(true);
  await store.flush({});
  expect(await database.db.query({ sql: "SELECT error_id FROM errors WHERE error_id IN ('rare','0') ORDER BY error_id" }))
    .toEqual([{ error_id: '0' }, { error_id: 'rare' }]);
  await store.close({});
});

it('counts each shortened record once after commit and separates refused payloads', async () => {
  using database = openTestTraceDatabase();
  const store = createSqliteTraceStore({ open: () => database.db, path: ':memory:', tags, capture: 'full' });
  const attributes = { summary: 'word '.repeat(200), ['field'.repeat(15)]: 2 };
  const common = { operation: 'check', occurredAt: 1, message: 'ok' };
  store.recordError({ ...common, errorId: 'small', details: 'unchanged' });
  store.recordError({ ...common, errorId: 'details', details: 'word '.repeat(4000) });
  store.recordError({ ...common, errorId: 'attributes', attributes });
  store.recordSpan({ spanId: 'span', parentSpanId: null, traceId: null, name: 'work', kind: 'operation', startedAt: 2, attributes });
  store.recordAiTrace({ event: { kind: 'run_started', agentId: 'agent', traceId: 'trace', runId: 'run',
    at: 3, provider: null, model: null, sessionId: null, tags: [], input: { text: 'part', chars: 100, truncated: true } } });
  store.recordTurnPayload({ traceId: 'trace', turnId: 'turn', rawBytes: -1 });
  expect(store.recordingStats().cutShort).toBe(0);
  await store.flush({});
  expect.soft(store.recordingStats().cutShort).toBe(4);
  expect.soft(store.recordingStats().refused).toBe(1);
  expect.soft(store.droppedWrites({})).toBe(1);
  await store.close({});
});
