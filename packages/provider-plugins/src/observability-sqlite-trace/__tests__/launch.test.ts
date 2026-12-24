import { expect, it } from 'vitest';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'unit', commit: 'abc' };

it('records one launch, stamps the rows written during it and records the clean stop', async () => {
  using memory = openTestTraceDatabase();
  // The store closes its connection; the assertions need it afterwards.
  const db = { ...memory.db, close: () => {} };
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags },
    { launch: { appVersion: '1.2.3', readComputerModel: async () => 'Model-1' } });
  store.recordSpan({ spanId: 's1', traceId: 't1', parentSpanId: null, kind: 'custom', name: 'work', startedAt: 1_000 });
  await store.flush({});
  await store.close({});

  const launches = await db.query({ sql: 'SELECT launch_id, app_version, computer_model, stopped_at IS NOT NULL AS stopped FROM launches' });
  expect(launches).toEqual([{ launch_id: expect.any(String), app_version: '1.2.3', computer_model: 'Model-1', stopped: 1 }]);
  const spans = await db.query({ sql: 'SELECT launch_id FROM spans' });
  expect(spans).toEqual([{ launch_id: launches[0]!.launch_id }]);
});

it('does not count a repeated stop or a late model lookup as a dropped record', async () => {
  using database = openTestTraceDatabase();
  let deliverModel!: (value: string) => void;
  const model = new Promise<string>(resolve => { deliverModel = resolve; });
  const store = createSqliteTraceStore({ tags, path: ':memory:', open: () => database.db },
    { launch: { readComputerModel: () => model } });
  await store.flush({});
  await store.close({});
  await store.close({});
  deliverModel('Example model');
  await model;
  expect(store.droppedWrites({})).toBe(0);
});
