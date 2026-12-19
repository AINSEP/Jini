import { expect, it } from 'vitest';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

it('upgrades only a synthetic incident and preserves the first real cause across flushes', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags: { app: 'test', scenario: 'incident', commit: 'one' } });
  const port = createSqliteTraceObservabilityPort({ store });
  const report = (error: Error) => port.reportError({ error, context: { incidentId: 'error-1', operation: 'dispatch' } });
  const stored = () => db.query({ sql: 'SELECT message, synthetic FROM errors' });

  report(new Error('dispatch'));
  await store.flush({});
  expect(await stored()).toEqual([{ message: 'dispatch', synthetic: 1 }]);

  report(new Error('dispatch', { cause: new Error('real failure') }));
  report(new Error('later failure'));
  report(new Error('dispatch'));
  await store.flush({});
  expect(await stored()).toEqual([{ message: 'dispatch', synthetic: 0 }]);
  await store.close({});
});
