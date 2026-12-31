import { expect, it } from 'vitest';
import { spanRecord } from '../server/export/records.js';

it.each([
  ['200', 'succeeded'], ['401', 'refused'], ['403', 'refused'], ['404', 'refused'],
  ['409', 'refused'], ['429', 'limited'], ['503', 'failed'],
])('classifies HTTP %s without losing status', (outcome, result) => {
  const span = spanRecord({ at: 1, role: 'server', appVersion: null }, {
    traceId: 'trace', spanId: 'span', parentSpanId: null, operation: 'http.request', name: 'GET /test',
    durationMs: 1, outcome, failed: false, errorCode: null,
  });
  expect(span).toMatchObject({ outcome, result, reasonCode: 'HTTP_' + outcome, failed: result !== 'succeeded' });
});

it('distinguishes absent ends from interruption and cancellation', async () => {
  const { recordedOutcome } = await import('@jini-ai/core/contracts/observability-module');
  expect(recordedOutcome({ missing: true })).toEqual({ result: 'no end recorded', reasonCode: 'NO_END_RECORDED' });
  expect(recordedOutcome({ outcome: 'failed', code: 'RUN_INTERRUPTED' }).result).toBe('interrupted');
  expect(recordedOutcome({ outcome: 'canceled' }).result).toBe('cancelled');
});
