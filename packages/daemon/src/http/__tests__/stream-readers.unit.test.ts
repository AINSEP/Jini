import { afterEach, expect, it, vi } from 'vitest';
import { readFrames } from './fakes/sse-reader.js';
import { openStream } from './characterization/stream-reader.js';
import type { RouteHarness } from './characterization/harness.js';

afterEach(() => { vi.useRealTimers(); });

function harnessFor({ response }: { response: Response }): RouteHarness {
  return { fetch: async () => response, close: async () => {}, origin: 'http://harness.invalid', routes: [], internalErrors: [] };
}

it('rejects frame reading when a response has no body', () => {
  expect(() => readFrames({ response: new Response(null) })).toThrow('the response has no body to read frames from');
});

it('treats buffered frames and EOF as non-silent and reports a short frame stream', async () => {
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: controller => {
    source = controller;
    controller.enqueue(new TextEncoder().encode('first\n\nsecond\n\n'));
  } });
  const reader = readFrames({ response: new Response(body) });
  expect(await reader.next()).toEqual(['first']);
  expect(await reader.stillSilent()).toBe(false);
  source.close();
  expect(await reader.rest()).toEqual(['second']);
  expect(await reader.stillSilent()).toBe(false);
  await expect(reader.next(2)).rejects.toThrow('the stream ended after 0 of 2 frames');
});

it('keeps an outstanding read after a silence check so later bytes are not lost', async () => {
  vi.useFakeTimers();
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: controller => { source = controller; } });
  const reader = readFrames({ response: new Response(body) });
  const quiet = reader.stillSilent();
  await vi.advanceTimersByTimeAsync(25);
  expect(await quiet).toBe(true);
  source.enqueue(new TextEncoder().encode('later\n\n'));
  source.close();
  expect(await reader.next()).toEqual(['later']);
  expect(await reader.rest()).toEqual([]);
});

it('reports the complete pieces and pending tail when a requested stream ends early', async () => {
  const harness = harnessFor({ response: new Response('one\n\ntail') });
  const stream = await openStream({ harness, route: 'GET /events' });
  await expect(stream.next(2)).rejects.toThrow('the stream ended with 1 of 2 pieces; pending bytes: "one\\n\\ntail"');
  expect(await stream.rest()).toEqual(['one', 'tail']);
});

it('returns no trailing piece for a terminated stream and rejects reads from a bodyless response', async () => {
  const complete = await openStream({ harness: harnessFor({ response: new Response('one\n\n') }), route: 'GET /events' });
  expect(await complete.next()).toEqual(['one']);
  expect(await complete.rest()).toEqual([]);
  const empty = await openStream({ harness: harnessFor({ response: new Response(null) }), route: 'GET /events' });
  expect(await empty.rest()).toEqual([]);
  await expect(empty.next()).rejects.toThrow('the stream ended with 0 of 1 pieces; pending bytes: ""');
});
