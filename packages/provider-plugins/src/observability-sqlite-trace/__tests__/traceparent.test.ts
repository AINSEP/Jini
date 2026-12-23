import { expect, it } from 'vitest';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

it('joins the trace an incoming traceparent names, and ignores all-zero ids', async () => {
  using memory = openTestTraceDatabase();
  const { db } = memory;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags: { app: 'test', scenario: 'unit', commit: 'abc' } });
  const port = createSqliteTraceObservabilityPort({ store });
  const [traceId, spanId] = ['4bf92f3577b34da6a3ce929d0e0e4736', '00f067aa0ba902b7'];
  const request = (path: string, traceparent: string) =>
    port.trackRequest({ method: 'GET', path }, { traceparent }).end({ statusCode: 200, routePattern: path });

  request('/a', `00-${traceId}-${spanId}-01`);
  request('/b', `00-${'0'.repeat(32)}-${spanId}-01`);
  request('/c', `00-${traceId}-${'0'.repeat(16)}-01`);
  await store.flush({});

  const rows = await db.query({ sql: 'SELECT trace_id, parent_span_id FROM spans ORDER BY name' });
  expect(rows[0]).toEqual({ trace_id: traceId, parent_span_id: spanId });
  for (const row of rows.slice(1)) {
    expect(row.parent_span_id).toBeNull();
    expect(row.trace_id).not.toBe(traceId);
    expect(row.trace_id).not.toBe('0'.repeat(32));
  }
  await store.close({});
});
