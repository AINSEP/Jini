import { expect, it } from 'vitest';
import { mountObservabilityRoutes } from '@jini-ai/observability/routes';
import type { ObservabilityRoute } from '@jini-ai/core/contracts/observability-module';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { createTraceObservabilityReader } from '../observability-reader.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

it('keeps the catalogued browser activity trail in the saved error attributes', async () => {
  using memory = openTestTraceDatabase();
  const { db } = memory;
  const store = createSqliteTraceStore({
    open: () => db, path: ':memory:', tags: { app: 'test', scenario: 'unit', commit: 'abc' },
  });
  const observability = createSqliteTraceObservabilityPort({ store });
  const routes = new Map<string, ObservabilityRoute>();
  mountObservabilityRoutes({
    host: { mount: route => { routes.set(route.id, route); } },
    reader: createTraceObservabilityReader({ path: ':memory:' }),
  }, {
    origin: { originPolicy: { isSameOrigin: () => true } },
    ingest: { observability, activityLabels: { click: ['save'], request: ['/items/:id'] } },
  });
  const request = new Request('https://example.test/browser', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify([{
      type: 'error', error: { message: 'Operation failed' }, context: { operation: 'window.error' },
      activity: [
        { kind: 'click', label: 'save', ageMs: 20, extra: 'private text' },
        { kind: 'request', label: '/items/1?token=private', ageMs: 16 },
        { kind: 'request', label: '/items/:id', ageMs: 15 },
      ],
    }]),
  });
  try {
    const response = await routes.get('browser_measurements')!.handler({ request, params: {} });
    expect(response.status).toBe(200);
    await store.flush({});
    const rows = await db.query({ sql: 'SELECT attributes FROM errors' });
    expect(rows.map(row => JSON.parse(String(row.attributes)))).toEqual([{
      'activity.1.kind': 'click', 'activity.1.label': 'save', 'activity.1.age_ms': 20,
      'activity.2.kind': 'request', 'activity.2.label': '/items/:id', 'activity.2.age_ms': 15,
    }]);
  } finally {
    await store.close({});
  }
});
