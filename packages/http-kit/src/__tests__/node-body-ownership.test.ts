import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { expect, it } from 'vitest';
import { readBoundedBody } from '../node-body.js';

it('returns an exact backing buffer independent of the stream chunk backing store', async () => {
  const original = Buffer.from([8, 21, 34, 55]);
  const chunk = original.subarray(1, 3);
  const incoming = Object.assign(Readable.from([chunk]), {
    headers: { 'content-length': '2' }, complete: true,
  }) as unknown as IncomingMessage;

  const result = await readBoundedBody({ incoming }, { maxBytes: 2 });
  if (!result.ok) throw new Error(result.reason);
  expect(result.bytes.buffer.byteLength).toBe(chunk.byteLength);
  expect(result.bytes.byteOffset).toBe(0);
  expect(result.bytes.buffer).not.toBe(chunk.buffer);
  chunk.fill(0);
  expect([...result.bytes]).toEqual([21, 34]);
});
