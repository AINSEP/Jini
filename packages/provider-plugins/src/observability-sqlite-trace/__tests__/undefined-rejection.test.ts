import { expect, it } from 'vitest';
import { instrumentStorageKernel, trackFetch, type InstrumentableKernel } from '@jini-ai/observability';
import { createTracker } from '@jini-ai/observability/node';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

it('records rejected work even without a rejection reason', async () => {
  using memory = openTestTraceDatabase();
  const store = createSqliteTraceStore({ open: () => memory.db, path: ':memory:', tags: { app: 'test', scenario: 'unit', commit: 'abc' } });
  const observability = createSqliteTraceObservabilityPort({ store }, { recordDbQueries: 'failed' });
  const reject = () => Promise.reject(undefined);
  const kernel: InstrumentableKernel = { dialect: 'sqlite', run: reject, transaction: reject, query: reject, execute: reject };
  instrumentStorageKernel({ kernel, observability });
  const send = trackFetch({ fetch: (_url: string) => reject(), observability });
  const tracker = createTracker({ observability });
  await expect(kernel.query({})).rejects.toBeUndefined();
  await expect(send('https://example.org')).rejects.toBeUndefined();
  await expect(tracker.trace({ name: 'save', run: reject })).rejects.toBeUndefined();
  await store.flush({});
  expect(memory.sqlite.prepare('SELECT kind, failed FROM spans ORDER BY kind').all()).toEqual([
    { kind: 'db.query', failed: 1 }, { kind: 'http.outbound', failed: 1 }, { kind: 'operation', failed: 1 },
  ]);
  await store.close({});
});
