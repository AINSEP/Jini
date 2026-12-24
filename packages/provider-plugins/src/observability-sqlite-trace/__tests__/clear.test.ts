import { expect, it } from 'vitest';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'unit', commit: 'abc' };

it('removes what is older than the bound, then everything, and keeps the current launch', async () => {
  using memory = openTestTraceDatabase();
  const db = { ...memory.db, close: () => {} };
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags },
    { launch: { readComputerModel: async () => undefined } });
  const span = (spanId: string, startedAt: number) =>
    store.recordSpan({ spanId, traceId: 't1', parentSpanId: null, kind: 'custom', name: 'work', startedAt });
  const spans = async () => (await db.query({ sql: 'SELECT span_id FROM spans ORDER BY span_id' })).map(row => row.span_id);

  span('old', 1_000);
  span('new', 9_000);
  // Still queued, so clear has to write them first.
  await expect(store.clear({ before: 5_000 })).resolves.toEqual({ removed: 1 });
  expect(await spans()).toEqual(['new']);

  await expect(store.clear({})).resolves.toEqual({ removed: 1 });
  expect(await spans()).toEqual([]);
  expect(await db.query({ sql: 'SELECT count(*) AS launches FROM launches' })).toEqual([{ launches: 1 }]);
  await store.close({});
  await expect(store.clear({})).rejects.toThrow('The trace is closed.');
});

it('does not restore earlier losses on the first write after a full clear', async () => {
  using database = openTestTraceDatabase();
  const store = createSqliteTraceStore({ tags, path: ':memory:', open: () => database.db });
  await store.open();
  store.countLost({});
  await store.clear({});
  store.countLost({});
  store.recordError({ errorId: 'current', operation: 'dispatch', message: 'new record', occurredAt: 100 });
  await store.flush({});
  expect(await store.storedLosses({})).toBe(1);
  await store.close({});
});
