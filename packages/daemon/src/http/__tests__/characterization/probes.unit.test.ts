import { expect, it } from 'vitest';
import { INTERNAL_FAILURE_MARKER, type RouteHarness } from './harness.js';
import { probe } from './probes.js';

it.each([
  { message: INTERNAL_FAILURE_MARKER, suffix: ' leaks-dependency-message' },
  { message: 'The request could not be completed.', suffix: '' },
])('marks dependency-message leaks in a probe answer ($suffix)', async ({ message, suffix }) => {
  const requests: Array<{ url: string; method: string; contentType: string | null }> = [];
  const text = JSON.stringify({ error: { code: 'INTERNAL_ERROR', message } });
  const harness: RouteHarness = {
    origin: 'http://harness.invalid', routes: [], internalErrors: [], close: async () => {},
    fetch: async request => {
      requests.push({ url: request.url, method: request.method, contentType: request.headers.get('content-type') });
      return new Response(text, { status: 500, headers: { 'content-type': 'application/json' } });
    },
  };
  const answer = await probe({ harness, route: 'GET /api/runs/:runId' });
  expect(requests).toEqual([{ url: 'http://harness.invalid/api/runs/x1', method: 'GET', contentType: null }]);
  expect(answer.summary).toBe(`500 INTERNAL_ERROR${suffix}`);
  expect(answer.status).toBe(500);
  expect(answer.text).toBe(text);
  expect(answer.json).toEqual({ error: { code: 'INTERNAL_ERROR', message } });
  expect(answer.headers.get('content-type')).toBe('application/json');
});
