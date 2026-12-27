import { batchCheck } from '../browser-events.js';
/** @file What a browser batch records: the work, the names and attributes, and which errors get a receipt. */
import { describe, expect, it, vi } from 'vitest';
import type { FinishedOperation, ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { deliverBatch } from '../browser-deliver.js';
import type { BrowserEvent, TimedBrowserEvent } from '../browser-events.js';

function fakePort({ admitted = true }: { admitted?: boolean } = {}) {
  const tracker = () => ({ end: vi.fn() });
  const calls = {
    finished: vi.fn<(operation: FinishedOperation) => void>(), metric: vi.fn(), reportError: vi.fn(async () => admitted),
    trackOperation: vi.fn(tracker), trackRequest: vi.fn(tracker), trackDbQuery: vi.fn(tracker),
    trackOutboundCall: vi.fn(tracker), trackAgentRun: vi.fn(tracker),
  };
  const port = { ...calls, recordFinished: calls.finished } as unknown as ObservabilityPort;
  return { calls, port };
}

const TIMED: readonly TimedBrowserEvent[] = [
  { type: 'operation', input: { name: 'save', attributes: { a: 1 } }, outcome: { outcome: 'ok', failed: false, attributes: { b: 2 } } },
  { type: 'finished', input: { kind: 'ui.load', name: 'load', attributes: {} }, outcome: { outcome: 'ok', failed: false } },
  { type: 'request', input: { method: 'GET', path: '/items/7' }, outcome: { statusCode: 503, routePattern: '/items/:id' }, requestId: 'r1' },
  { type: 'db', input: { system: 'sqlite' }, outcome: { operation: 'select * from x', table: 'items', error: 'SQLITE_BUSY' } },
  { type: 'outbound', input: { method: 'POST', url: 'https://api.test:8443/hook/token' }, outcome: { error: 'ECONNRESET' } },
  { type: 'outbound', input: { method: 'GET', url: 'not a url' }, outcome: {} },
  { type: 'agent', input: { runId: 'run-1' }, options: { agentName: 'writer' }, outcome: { status: 'failed' } },
];

const deliver = (port: ObservabilityPort, events: readonly BrowserEvent[], record = vi.fn()) =>
  deliverBatch({ observability: port, signals: { record }, errorOrigin: 'browser', now: () => 5_000 }, events);

describe('deliverBatch', () => {
  it('stores timed events as finished work with server-like names', async () => {
    const { calls, port } = fakePort();
    await deliver(port, TIMED.map(event => ({ ...event, timing: { startedAt: 1_000, durationMs: 20 } })));
    const work = calls.finished.mock.calls.map(([operation]) => operation);
    expect(work.map(({ kind, name, outcome, failed }) => [kind, name, outcome, failed])).toEqual([
      ['operation', 'save', 'ok', false], ['ui.load', 'load', 'ok', false], ['http.request', 'GET /items/:id', '503', true],
      ['db.query', 'db', 'statement', true], ['http.outbound', 'POST api.test', 'failed', true],
      ['http.outbound', 'GET unknown', 'completed', false], ['agent.run', 'invoke_agent writer', 'failed', true],
    ]);
    expect(work[3]!.attributes).not.toHaveProperty('db.operation');
    expect(JSON.stringify(work[4]!.attributes)).not.toContain('token');
    expect(work[0]).toMatchObject({ startedAt: 1_000, durationMs: 20, attributes: { a: 1, b: 2 } });
  });

  it('uses the trackers for events without timing', async () => {
    const { calls, port } = fakePort();
    await deliver(port, TIMED);
    expect(calls.finished).not.toHaveBeenCalled();
    expect(calls.trackRequest).toHaveBeenCalledWith(expect.anything(), { requestId: 'r1' });
    expect([calls.trackOperation, calls.trackDbQuery, calls.trackOutboundCall, calls.trackAgentRun].map(track => track.mock.calls.length))
      .toEqual([1, 1, 2, 1]);
  });

  it('gives a receipt only for a stored error, and passes on metrics and page paints', async () => {
    const error: BrowserEvent = { type: 'error', error: { message: 'boom' }, context: { operation: 'render', attributes: {} } };
    const stored = fakePort();
    const record = vi.fn();
    const receipts = await deliver(stored.port, [
      error,
      { type: 'metric', input: { name: 'items', value: 2 }, options: { attributes: {} } },
      { type: 'page_paint', paint: { page: '/a' } as Extract<BrowserEvent, { type: 'page_paint' }>['paint'] },
    ], record);
    expect(receipts).toEqual([{ ingressId: expect.any(String), errorId: expect.any(String) }]);
    expect(stored.calls.metric).toHaveBeenCalledOnce();
    expect(record).toHaveBeenCalledWith({ kind: 'page_paint', at: 5_000, page: '/a' });
    expect(await deliver(fakePort({ admitted: false }).port, [error])).toEqual([]);
  });
});

it('ignores the conversation field from older browser events', () => {
  const [event] = batchCheck(() => 0)([{
    type: 'agent', input: { runId: 'run-1' }, options: { conversationId: 'conversation-1', agentName: 'writer' },
    outcome: { status: 'succeeded' },
  }], 'events');
  expect(event).toMatchObject({ options: { agentName: 'writer' } });
  expect(JSON.stringify(event)).not.toContain('conversation-1');
});

it('accepts only bounded, catalogued browser activity and attaches it to the error', async () => {
  const { calls, port } = fakePort();
  const body = [{
    type: 'error', error: { message: 'operation failed' }, context: { operation: 'window.error' },
    activity: [
      { kind: 'click', label: 'save', ageMs: 20, field: 'private text' },
      { kind: 'request', label: '/items/432?token=private', ageMs: 16 },
      { kind: 'request', label: '/items/:id', ageMs: 15 },
      { kind: 'tool', label: 'save', ageMs: 1 },
    ],
  }];
  await deliver(port, batchCheck(() => 0, 'browser', { click: ['save'], request: ['/items/:id'] })(body, 'events'));
  expect(calls.reportError).toHaveBeenCalledWith(expect.objectContaining({
    context: expect.objectContaining({
      attributes: {
        'activity.1.kind': 'click', 'activity.1.label': 'save', 'activity.1.age_ms': 20,
        'activity.2.kind': 'request', 'activity.2.label': '/items/:id', 'activity.2.age_ms': 15,
      },
    }),
  }));
});

it('links timed browser work and browser errors to the opted-in test trace', async () => {
  const { calls, port } = fakePort();
  const trace = { traceId: 'ab'.repeat(16), spanId: 'cd'.repeat(8) };
  const traceparent = `00-${trace.traceId}-${trace.spanId}-01`;
  await deliverBatch({
    observability: port, errorOrigin: 'page', now: () => 10,
    testRun: { name: 'browser-save', trace, traceparent },
  }, [
    { type: 'finished', input: { kind: 'ui.load', name: 'load', attributes: {} }, outcome: { outcome: 'ok', failed: false }, timing: { startedAt: 1, durationMs: 2 } },
    { type: 'error', error: { message: 'save failed' }, context: { operation: 'save', attributes: {} } },
  ]);
  expect(calls.finished).toHaveBeenCalledWith(expect.objectContaining({ traceparent, startedAt: 1, durationMs: 2 }));
  expect(calls.reportError).toHaveBeenCalledWith(expect.objectContaining({ context: expect.objectContaining({ trace }) }));
});
