import { PassThrough, Readable } from 'node:stream';
import { expect, it } from 'vitest';
import { readBoundedBytes } from '../node-bridge.js';

const local = (stream: Readable) => ({ source: { kind: 'local' as const, stream } });
const options = { maxBytes: 4, timeoutMs: 100 };

it('accepts an empty local body at a zero cap', async () => {
  expect(await readBoundedBytes(local(Readable.from([])), { ...options, maxBytes: 0 }))
    .toEqual({ ok: true, bytes: new Uint8Array(0) });
});

it.each(['text', 42])('rejects non-byte chunks (%s) and disposes the stream', async (chunk) => {
  const stream = Readable.from([Buffer.of(1), chunk]);
  expect(await readBoundedBytes(local(stream), options)).toEqual({ ok: false, reason: 'invalid-chunk' });
  expect(stream.destroyed).toBe(true);
});

it('destroys an idle stream on timeout and observes errors during disposal', async () => {
  const cleanupError = new Error('cleanup failed');
  let destroyed = false;
  const stream = new Readable({
    read() {},
    destroy(_error, callback) {
      setImmediate(() => {
        destroyed = true;
        callback(cleanupError);
      });
    },
  });
  const closed = new Promise<void>((resolve) => stream.once('close', resolve));
  expect(await readBoundedBytes(local(stream), options)).toEqual({ ok: false, reason: 'timeout' });
  await closed;
  expect(destroyed).toBe(true);
  expect(stream.listenerCount('readable')).toBe(0);
  expect(stream.listenerCount('error')).toBe(0);
});

it('does not pull a pre-aborted stream, and can abort an idle read', async () => {
  let pulls = 0;
  const idle = () => new Readable({ read() { pulls += 1; } });
  const early = idle();
  expect(await readBoundedBytes(local(early), { ...options, signal: AbortSignal.abort() }))
    .toEqual({ ok: false, reason: 'aborted' });
  expect(pulls).toBe(0);
  expect(early.destroyed).toBe(true);

  const controller = new AbortController();
  const stream = idle();
  const result = readBoundedBytes(local(stream), { ...options, signal: controller.signal });
  controller.abort();
  expect(await result).toEqual({ ok: false, reason: 'aborted' });
  expect(stream.destroyed).toBe(true);
});

it('never exposes partial data from a stream that closes before end', async () => {
  const stream = new Readable({ read() {} });
  stream.push(Buffer.of(1));
  const result = readBoundedBytes(local(stream), options);
  stream.destroy();
  expect(await result).toEqual({ ok: false, reason: 'interrupted' });
});

it('refuses overflow before EOF and leaves a borrowed stream under caller control', async () => {
  const stream = new PassThrough();
  try {
    const reading = readBoundedBytes(local(stream), { ...options, leaveOpenOnOverflow: true });
    stream.write(Buffer.alloc(options.maxBytes + 1));
    expect(await reading).toEqual({ ok: false, reason: 'too-large' });
    expect(stream.destroyed).toBe(false);
    expect(stream.listenerCount('readable')).toBe(0);
    const remaining = readBoundedBytes(local(stream), options);
    stream.end(Buffer.of(0, 255));
    expect(await remaining).toEqual({ ok: true, bytes: new Uint8Array([0, 255]) });
  } finally {
    stream.destroy();
  }
});
