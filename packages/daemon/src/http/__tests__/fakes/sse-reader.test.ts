import { afterEach, expect, it, vi } from 'vitest';
import { readFrames } from './sse-reader.js';

afterEach(() => { vi.useRealTimers(); });

it('refuses a response without a body with a useful diagnostic', () => {
  expect(() => readFrames({ response: new Response(null) })).toThrow('the response has no body to read frames from');
});

it('fails a promised frame count at EOF instead of spinning, and can still drain the ended reader', async () => {
  vi.useFakeTimers();
  const frames = readFrames({ response: new Response('data: one\n\n') });
  await expect(frames.next(2)).rejects.toThrow('the stream ended after 1 of 2 frames');
  expect(await frames.rest()).toEqual([]);
  expect(await frames.stillSilent()).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it('a buffered complete frame is not silence and stays available to the next read', async () => {
  const frames = readFrames({ response: new Response('data: one\n\ndata: two\n\n') });
  expect(await frames.next()).toEqual(['data: one']);
  expect(await frames.stillSilent()).toBe(false);
  expect(await frames.rest()).toEqual(['data: two']);
});

it('a silence deadline keeps its pending read so a later frame is delivered once', async () => {
  vi.useFakeTimers();
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
  const frames = readFrames({ response: new Response(body) });
  try {
    const quiet = frames.stillSilent();
    await vi.advanceTimersByTimeAsync(24);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await quiet).toBe(true);
    const arrival = frames.stillSilent();
    source.enqueue(new TextEncoder().encode('data: late\n\n'));
    expect(await arrival).toBe(false);
    expect(await frames.next()).toEqual(['data: late']);
    source.close();
    expect(await frames.rest()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  } finally { await frames.cancel(); }
});

it('a buffered line is not silence when the reader uses a newline separator', async () => {
  vi.useFakeTimers();
  // Keep the source open: EOF would make stillSilent() return false and mask the bug.
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(new TextEncoder().encode('first\nsecond\n'));
  } });
  const frames = readFrames({ response: new Response(body) }, { separator: '\n' });
  try {
    expect(await frames.next()).toEqual(['first']);
    const silence = frames.stillSilent();
    await vi.advanceTimersByTimeAsync(25);
    expect(await silence).toBe(false);
    expect(await frames.next()).toEqual(['second']);
  } finally { await frames.cancel(); }
});
