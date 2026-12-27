import { expect, it } from 'vitest';
import { createBrowserObservabilityPort } from '@jini-ai/observability';
import { mountObservabilityRoutes } from '@jini-ai/observability/routes';
import { createTracedFetch } from '@jini-ai/ui/browser';
import type { ObservabilityRoute } from '@jini-ai/core/contracts/observability-module';
import { createTraceObservabilityReader } from '../observability-reader.js';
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

it.each(['local', 'browser'])('links a server request to the saved %s outbound span', async source => {
  using memory = openTestTraceDatabase();
  const { db } = memory;
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags: { app: 'test', scenario: 'unit', commit: 'abc' } });
  const port = createSqliteTraceObservabilityPort({ store });
  const routes = new Map<string, ObservabilityRoute>();
  mountObservabilityRoutes({
    host: { mount: route => { routes.set(route.id, route); } },
    reader: createTraceObservabilityReader({ path: ':memory:' }),
  }, {
    origin: { originPolicy: { isSameOrigin: () => true } }, ingest: { observability: port },
  });
  const browser = createBrowserObservabilityPort({ path: 'https://example.test/browser' }, {
    fetch: async (input, init) => routes.get('browser_measurements')!.handler({ request: new Request(input, init), params: {} }),
  });
  const sent: string[] = [];
  const fetch = createTracedFetch({
    observability: source === 'browser' ? browser : port,
    fetch: async (_input, init) => {
      const traceparent = new Headers(init?.headers).get('traceparent')!;
      sent.push(traceparent);
      const path = `/items/${sent.length}`;
      // Keep the receiver's rows so the assertions exercise folding on the caller's side.
      port.trackRequest({ method: 'GET', path }, { traceparent, testRunName: 'outbound-link' }).end({ statusCode: 200, routePattern: path });
      return new Response(null, { status: 200 });
    },
  });
  try {
    // Go beyond the repeat-folding threshold so propagated callers must be explicitly kept.
    for (let index = 0; index < 12; index++) await fetch('https://example.test/items');
    await browser.flush();
    await store.flush({});
    // A browser report can carry any ID. Neither a replay nor a collision can replace saved evidence.
    const replay = await routes.get('browser_measurements')!.handler({
      params: {}, request: new Request('https://example.test/browser', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify([{
          type: 'outbound', input: { method: 'GET', url: 'https://example.test/items' },
          spanContext: sent[0], outcome: { statusCode: 503 }, timing: { startedAt: Date.now(), durationMs: 10 },
        }]),
      }),
    });
    expect(replay.status).toBe(200);
    await store.flush({});
    const rows = await db.query({ sql: 'SELECT span_id, trace_id, parent_span_id, kind, outcome FROM spans' });
    for (const traceparent of sent) {
      const [, traceId, spanId] = traceparent.split('-');
      expect(rows).toContainEqual({ span_id: spanId, trace_id: traceId, parent_span_id: null, kind: 'http.outbound', outcome: '200' });
      expect(rows).toContainEqual(expect.objectContaining({ trace_id: traceId, parent_span_id: spanId, kind: 'http.request' }));
    }
  } finally {
    browser.dispose();
    await store.close({});
  }
});
