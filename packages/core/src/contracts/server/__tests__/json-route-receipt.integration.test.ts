import { expect, it } from 'vitest';
import { createRecordingReporter } from '../../../errors/testing.js';
import { err, ok } from '../result.js';
import { jsonRoute, markRouteErrorAnswer, recordRouteIncident } from '../json-route.js';

const id = 'ERR-AAAA-BBBB-CCCC-0001';
const forged = 'ERR-FFFF-FFFF-FFFF-FFFF';

function describedError(reporter: ReturnType<typeof createRecordingReporter>['reporter']) {
  const failure = reporter.describe({
    error: new Error('private fixture'), operation: 'http.route', scope: 'http', step: 'Read item',
    fallback: { message: 'The item could not be loaded.', action: 'Try again.' },
    tracker: { run: work => work(), end() {} },
  });
  return markRouteErrorAnswer({ answer: failure.error, failure });
}

it.each(['producer', 'described', 'bare', 'fabricated'] as const)('gives a %s result exactly one owned HTTP incident', async mode => {
  const { reporter, entries, reports } = createRecordingReporter({
    ids: [id, 'ERR-AAAA-BBBB-CCCC-0002'], iso: '2026-01-01T00:00:00Z',
  });
  const route = jsonRoute({
    deps: {}, reportInternalError: () => { throw new Error('legacy fallback used'); },
    spec: {
      method: 'get', path: '/item', parse: () => ok({ value: null }),
      handle: () => err({ error: mode === 'producer'
        ? recordRouteIncident({ error: new Error('private fixture'), step: 'Read item', message: 'The item could not be loaded.', reporter })
        : mode === 'described' ? describedError(reporter) : { code: 'INTERNAL_ERROR', message: 'private fixture', ...(mode === 'fabricated' ? { requestId: forged } : {}) },
      }),
    },
  }, { host: { errors: { reporter, observability: { trackOperation: () => ({ run: work => work(), end() {} }) } },
    originPolicy: { isSameOrigin: () => true } } });
  const response = await route.handler({ request: new Request('https://example.test/item'), params: {} });
  const body = await response.json();
  expect(response.status).toBe(500);
  expect(body).toMatchObject({ error: { requestId: id } });
  expect(JSON.stringify(body)).not.toMatch(/private fixture|ERR-FFFF/);
  expect(entries.map(entry => entry.meta?.errorId)).toEqual([id]);
  expect(reports.map(report => report.context.incidentId)).toEqual([id]);
});
