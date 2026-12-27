import { expect, it, vi } from 'vitest';
import { traceIdsFromTraceparent } from '@jini-ai/core/contracts/observability';
import { assertObservabilityTestRun, createObservabilityTestRun } from '../test-run.js';

it('adds a unique request parent without changing the test identity or existing headers', async () => {
  const test = createObservabilityTestRun({ testName: 'save-record' });
  const request = new Request('https://example.test/save', { headers: { accept: 'application/json' } });
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response());
  const fetch = test.wrapFetch(send);
  await Promise.all([fetch(request), fetch(request)]);
  const sent = send.mock.calls.map(([, init]) => new Headers(init?.headers));
  const parents = sent.map(headers => traceIdsFromTraceparent({ traceparent: headers.get('traceparent') ?? undefined }));
  expect(sent.map(headers => headers.get('x-observability-test-name'))).toEqual(['save-record', 'save-record']);
  expect(sent[0]?.get('accept')).toBe('application/json');
  expect(parents.map(parent => parent?.traceId)).toEqual([test.testRunId, test.testRunId]);
  expect(parents[0]?.spanId).not.toBe(parents[1]?.spanId);
  expect(send.mock.calls[0]?.[1]?.mode).toBe('same-origin');
});

it('fails on a missing record, an unexpected error, and an over-budget measurement', () => {
  const test = createObservabilityTestRun({ testName: 'save-record' });
  const report = { ...test, truncated: false, records: [
    { kind: 'span', id: 'request', traceId: test.testRunId, name: 'save', at: 1, durationMs: 12, failed: false },
    { kind: 'error', id: 'incident', traceId: test.testRunId, name: 'write', at: 2, durationMs: null, failed: true },
  ] } as const;
  expect(() => assertObservabilityTestRun(report, {
    ...test, knownFailureIds: ['incident'], records: [{ kind: 'span', name: 'save', maxDurationMs: 12 }],
  })).not.toThrow();
  expect(() => assertObservabilityTestRun(report, { ...test, records: [
    { kind: 'tool', name: 'insert' }, { kind: 'span', name: 'save', maxDurationMs: 11 },
  ] })).toThrow(/Unexpected error failure.*\n.*expected at least 1 records, found 0\n.*exceeded 11 ms/);
});
