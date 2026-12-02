import { afterEach, expect, it, vi } from 'vitest';
import { INTERNAL_FAILURE_MARKER, throwingDeps, type RouteHarness } from './harness.js';
import { probe } from './probes.js';
import { openStream } from './stream-reader.js';

function harnessFor({ fetch }: { fetch: RouteHarness['fetch'] }): RouteHarness {
  return { fetch, origin: 'http://harness.invalid', routes: [], internalErrors: [], close: async () => {} };
}

afterEach(() => { vi.useRealTimers(); });

it('preserves declared dependencies while undeclared nested members throw and promise probes stay inert', async () => {
  const deps: Record<PropertyKey, unknown> & { missing: { deep(): never; then?: unknown; [Symbol.iterator]?: unknown } } = throwingDeps({ answer: 42 });
  expect(deps.answer).toBe(42);
  expect('undeclared' in deps).toBe(true);
  expect(() => deps.missing.deep()).toThrow(new Error(INTERNAL_FAILURE_MARKER));
  expect(deps.then).toBeUndefined();
  expect(deps[Symbol.iterator]).toBeUndefined();
  expect(deps.missing.then).toBeUndefined();
  expect(deps.missing[Symbol.iterator]).toBeUndefined();
  expect(await Promise.resolve(deps)).toBe(deps);
});

it.each(['GET', 'HEAD', 'POST'])('probe forwards %s with a default path and a body only for POST', async method => {
  const fetch = vi.fn<RouteHarness['fetch']>(async () => Response.json({ answer: 42 }, { status: 201 }));
  const answer = await probe({ harness: harnessFor({ fetch }), route: method }, { origin: 'http://caller.example' });
  expect(fetch).toHaveBeenCalledTimes(1);
  const request = fetch.mock.calls[0]![0];
  expect(request.url).toBe('http://harness.invalid/');
  expect(request.method).toBe(method);
  expect(request.headers.get('origin')).toBe('http://caller.example');
  expect(request.headers.get('content-type')).toBe(method === 'POST' ? 'application/json' : null);
  expect(await request.text()).toBe(method === 'POST' ? '{}' : '');
  expect(answer.summary).toBe('201 json{answer}');
  expect(answer.json).toEqual({ answer: 42 });
});

it('reports a dependency-message leak even when the response is plain text', async () => {
  const harness = harnessFor({ fetch: async () => new Response(INTERNAL_FAILURE_MARKER, { status: 500 }) });
  const answer = await probe({ harness, route: 'GET /failure' });
  expect(answer.status).toBe(500);
  expect(answer.text).toBe('characterization-internal-failure-do-not-leak');
  expect(answer.summary).toBe('500 text:characterization-internal-failure-do-not-leak leaks-dependency-message');
});

it('a bodyless streamed response drains empty and reports insufficient pieces instead of trying to read', async () => {
  vi.useFakeTimers();
  const stream = await openStream({ harness: harnessFor({ fetch: async () => new Response(null, { status: 204 }) }), route: 'GET' });
  expect(stream.response.status).toBe(204);
  expect(await stream.rest()).toEqual([]);
  await expect(stream.next()).rejects.toThrow('the stream ended with 0 of 1 pieces; pending bytes: ""');
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps a final unterminated UTF-8 piece after consuming complete pieces', async () => {
  vi.useFakeTimers();
  const bytes = new TextEncoder().encode('alpha\n\nβ');
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(bytes.subarray(0, bytes.length - 1));
    controller.enqueue(bytes.subarray(bytes.length - 1));
    controller.close();
  } });
  const stream = await openStream({ harness: harnessFor({ fetch: async () => new Response(body) }), route: 'GET /events' });
  expect(await stream.next()).toEqual(['alpha']);
  expect(await stream.rest()).toEqual(['β']);
  expect(vi.getTimerCount()).toBe(0);
});

it('reports the exact incomplete piece count and pending bytes on EOF', async () => {
  const stream = await openStream({ harness: harnessFor({ fetch: async () => new Response('first\n\ntail') }), route: 'GET /events' });
  await expect(stream.next(2)).rejects.toThrow('the stream ended with 1 of 2 pieces; pending bytes: "first\\n\\ntail"');
  expect(await stream.rest()).toEqual(['first', 'tail']);
});

it('aborts the request signal when the streaming client leaves', async () => {
  const fetch = vi.fn<RouteHarness['fetch']>(async () => new Response(null));
  const stream = await openStream({ harness: harnessFor({ fetch }), route: 'GET /events' });
  const signal = fetch.mock.calls[0]![0].signal;
  expect(signal.aborted).toBe(false);
  stream.abort();
  expect(signal.aborted).toBe(true);
});
