import { readRefusalsAsInput } from '../../timing-tools.js';
import { describe, expect, it, vi } from 'vitest';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { OriginContext } from '@jini-ai/core/contracts/server';
import type { ObservabilityReader, ObservabilityRoute } from '@jini-ai/core/contracts/observability-module';
import { mountObservabilityRoutes, type ObservabilityRoutesOptions } from '../index.js';

const reader = {
  readTimings: vi.fn(async () => ({ rows: [], truncated: false })),
  readExamples: vi.fn(async () => []),
  readSlowest: vi.fn(async () => []),
} as unknown as ObservabilityReader;

function mount(options: ObservabilityRoutesOptions = {}, from: ObservabilityReader = reader) {
  const routes = new Map<string, ObservabilityRoute>();
  mountObservabilityRoutes({ host: { mount: route => { routes.set(route.id, route); } }, reader: from }, options);
  return routes;
}

async function call(route: ObservabilityRoute, path: string, body?: unknown, type = 'application/json') {
  const request = new Request(`http://app.test${path}`, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': type }, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const response = await route.handler({ request, params: {} });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

describe('mountObservabilityRoutes', () => {
  it('marks the answers of its own ingress and reads as quiet, and no write', async () => {
    const routes = mount({ clear: async () => ({ removed: 0 }), ingest: { observability: {} as ObservabilityPort }, origin: { originPolicy: { isSameOrigin: () => true } } as unknown as OriginContext });
    const request = new Request('http://app.test/browser', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '[]' });
    const accepted = await routes.get('browser_measurements')!.handler({ request, params: {} });
    expect(accepted.headers.get('x-jini-quiet-request')).toBe('1');
    const read = await routes.get('timings')!.handler({ request: new Request('http://app.test/timings'), params: {} });
    expect(read.headers.get('x-jini-quiet-request')).toBe('1');
    const clear = new Request('http://app.test/clear', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const cleared = await routes.get('clear')!.handler({ request: clear, params: {} });
    expect(cleared.status).toBe(200);
    expect(cleared.headers.get('x-jini-quiet-request')).toBeNull();
  });

  it('mounts only the reads the reader has, each with an access level', () => {
    const routes = mount();
    expect([...routes.keys()]).toEqual(['timings', 'timing_examples', 'timing_slowest']);
    expect([...routes.values()].map(route => route.access)).toEqual(['read', 'read', 'read']);
  });

  it('passes checked values to the reader and refuses bad ones with their own text', async () => {
    const timings = mount().get('timings')!;
    await call(timings, '/timings?since=0&kinds=tool_call,run&sort=p99&minCount=20&other=1');
    expect(reader.readTimings).toHaveBeenCalledWith({ since: 0, kinds: ['tool_call', 'run'], sort: 'p99', minCount: 20 });
    await expect(call(timings, '/timings?since=soon')).resolves.toEqual({
      status: 400,
      body: { error: { code: 'observability_invalid_query', message: "'since' must be a time in epoch milliseconds" } },
    });
    const examples = await call(mount().get('timing_examples')!, '/timings/examples?kind=run');
    expect(examples.status).toBe(400);
  });

  it('answers a store failure with an id, keeping a typed error\'s own text', async () => {
    const onError = vi.fn();
    const failing = (error: Error) => ({ ...reader, readTimings: async () => { throw error; } }) as ObservabilityReader;
    const raw = await call(mount({ onError }, failing(new Error('/secret/path is locked'))).get('timings')!, '/timings');
    expect(raw.status).toBe(500);
    expect(JSON.stringify(raw.body)).not.toContain('secret');
    expect(onError).toHaveBeenCalledTimes(1);
    const typed = Object.assign(new Error('limit must be at most 500'), { code: 'sqlite_trace_invalid_timing_query' });
    await expect(call(mount({}, failing(typed)).get('timings')!, '/timings')).resolves.toMatchObject({
      status: 400, body: { error: { message: 'limit must be at most 500' } },
    });
  });

  it('mounts discovery of recorded versions beside the comparison route', async () => {
    const readVersions = vi.fn(async () => ({ rows: [{ appVersion: '2.0.0' }], truncated: false }));
    const route = mount({}, { ...reader, readVersions }).get('versions');
    expect(route?.path).toBe('/versions');
    expect(await call(route!, '/versions?since=0&limit=10')).toEqual({
      status: 200, body: { rows: [{ appVersion: '2.0.0' }], truncated: false },
    });
    expect(readVersions).toHaveBeenCalledWith({ since: 0, limit: 10 });
  });

  it('clears only for a JSON body with known fields', async () => {
    const clear = vi.fn(async () => ({ removed: 2 }));
    const route = mount({ clear }).get('clear')!;
    expect(route.access).toBe('write');
    expect((await call(route, '/clear', {}, 'text/plain')).status).toBe(415);
    expect((await call(route, '/clear', { befor: 1 })).status).toBe(400);
    expect(clear).not.toHaveBeenCalled();
    await expect(call(route, '/clear', { before: 5 })).resolves.toEqual({ status: 200, body: { removed: 2 } });
    expect(clear).toHaveBeenCalledWith({ before: 5 });
  });

  it('refuses a POST from another origin when given an origin policy', async () => {
    const clear = vi.fn(async () => ({ removed: 0 }));
    const origin = { originPolicy: { isSameOrigin: () => false } } as unknown as OriginContext;
    expect((await call(mount({ clear, origin }).get('clear')!, '/clear', {})).status).toBe(403);
    expect(clear).not.toHaveBeenCalled();
  });

  it('bounds browser batches, drops unknown fields and sets the origin itself', async () => {
    const reportError = vi.fn();
    const record = vi.fn();
    const observability = { reportError } as unknown as ObservabilityPort;
    const origin = { originPolicy: { isSameOrigin: () => true } } as unknown as OriginContext;
    const route = mount({ ingest: { observability, signals: { record }, now: () => 9 }, origin }).get('browser_measurements')!;
    expect(route.access).toBe('ingest');
    const metric = { type: 'metric', input: { name: 'n', value: 1 }, options: {} };
    expect((await call(route, '/browser', Array.from({ length: 17 }, () => metric))).status).toBe(400);
    expect((await call(route, '/browser', JSON.stringify(['x'.repeat(70_000)]))).status).toBe(413);
    const answer = await call(route, '/browser', [
      { type: 'error', error: { message: 'broke' }, context: { operation: 'save', origin: 'server', extra: 1 } },
      { type: 'page_paint', paint: { page: '/posts?token=1', firstContentMs: 20, secret: 'x' } },
    ]);
    expect(answer).toMatchObject({ status: 200, body: { accepted: 2 } });
    expect(reportError.mock.calls[0]![0].context).toMatchObject({ operation: 'save', origin: 'page' });
    expect(reportError.mock.calls[0]![0].context).not.toHaveProperty('extra');
    expect(record).toHaveBeenCalledWith({
      kind: 'page_paint', at: 9, page: '/posts', firstContentMs: 20, largestContentMs: null,
      firstByteMs: null, interactionDelayMs: null, layoutShift: null,
    });
  });

  it('keeps no query string from a request event and takes an unmatched route', async () => {
    const end = vi.fn();
    const trackRequest = vi.fn(() => ({ end }));
    const observability = { trackRequest } as unknown as ObservabilityPort;
    const origin = { originPolicy: { isSameOrigin: () => true } } as unknown as OriginContext;
    const route = mount({ ingest: { observability }, origin }).get('browser_measurements')!;
    const event = (path: string) => ({ type: 'request', input: { method: 'GET', path }, outcome: { statusCode: 404, routePattern: path } });
    expect((await call(route, '/browser', [event('/posts?key=1#top'), event('unmatched')])).status).toBe(200);
    expect(trackRequest.mock.calls).toEqual([[{ method: 'GET', path: '/posts' }, {}], [{ method: 'GET', path: 'unmatched' }, {}]]);
    expect(end.mock.calls[0]).toEqual([{ statusCode: 404, routePattern: '/posts' }]);
    await expect(call(route, '/browser', [event('https://other.test/posts')])).resolves.toMatchObject({
      status: 400, body: { error: { code: 'observability_invalid_batch' } },
    });
  });

  it('skips events of a kind it does not know, counts them lost and keeps the rest', async () => {
    const count = vi.fn();
    const countLost = vi.fn();
    const ingest = {
      observability: { metric: count } as unknown as ObservabilityPort,
      signals: { record: vi.fn(), countLost },
    };
    const origin = { originPolicy: { isSameOrigin: () => true } } as unknown as OriginContext;
    const route = mount({ ingest, origin }).get('browser_measurements')!;
    const known = { type: 'metric', input: { name: 'clicks', value: 1 }, options: {} };
    const answer = await call(route, '/browser', [known, { type: 'from_the_future' }, { type: 'constructor' }, known]);
    expect(answer).toMatchObject({ status: 200, body: { accepted: 2 } });
    expect(count).toHaveBeenCalledTimes(2);
    expect(countLost.mock.calls).toEqual([[{ count: 2 }]]);
    await expect(call(route, '/browser', [known, { type: 7 }])).resolves.toMatchObject({ status: 400 });
    expect(count).toHaveBeenCalledTimes(2);
  });

  it('answers only known query codes as the caller\'s fault', async () => {
    const setting = Object.assign(new Error('bad setting'), { code: 'sqlite_trace_invalid_retention' });
    const failing = { ...reader, readTimings: async () => { throw setting; } } as ObservabilityReader;
    expect((await call(mount({}, failing).get('timings')!, '/timings')).status).toBe(500);
  });
});

it('masks the detail of a typed timing error for both HTTP and tools', async () => {
  const failure = Object.assign(new Error('Cannot read timing data for reader@example.test'), {
    code: 'sqlite_trace_file_not_found',
  });
  const readTimings = async () => { throw failure; };
  const response = await call(mount({}, { ...reader, readTimings }).get('timings')!, '/timings');
  expect(response).toMatchObject({ status: 500,
    body: { error: { code: failure.code, message: expect.stringMatching(/^Cannot read timing data for \[REDACTED/) } } });
  await expect(readRefusalsAsInput(readTimings)).rejects.toThrow(/^Cannot read timing data for \[REDACTED/);
});

it('serves one test run behind the read gate and passes its exact id to the store', async () => {
  const testRunId = 'ab'.repeat(16);
  const readTestRun = vi.fn(async () => ({ testRunId, testName: 'save', records: [], truncated: false }));
  const route = mount({}, { ...reader, readTestRun }).get('test_run')!;
  expect(route.access).toBe('read');
  expect((await call(route, route.path)).status).toBe(400);
  await expect(call(route, `${route.path}?testRunId=${testRunId}`)).resolves.toMatchObject({ body: { testRunId, testName: 'save' } });
  expect(readTestRun).toHaveBeenCalledExactlyOnceWith({ testRunId });
});

it('explains a comparison failure without exposing the route identifier', async () => {
  const readVersionComparison = async () => { throw new Error('private detail'); };
  const route = mount({}, { ...reader, readVersionComparison }).get('version_comparison')!;
  const { body } = await call(route, '/versions/comparison?releaseKind=version&baseline=1&candidate=2');
  expect(body).toMatchObject({ error: {
    message: expect.stringContaining('The releases could not be compared.'), requestId: expect.any(String),
  } });
});
