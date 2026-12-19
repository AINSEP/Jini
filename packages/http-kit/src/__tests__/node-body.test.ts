import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { expect, it } from 'vitest';
import { readBoundedBody } from '../node-body.js';

it('returns only the body in an owned backing buffer, even for small requests', async () => {
  const incoming = Object.assign(Readable.from([Buffer.from('hi'), Buffer.from('!')]), {
    headers: { 'content-length': '3' }, complete: true,
  }) as unknown as IncomingMessage;

  const result = await readBoundedBody({ incoming }, { maxBytes: 3 });
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.reason);
  expect([...result.bytes]).toEqual([104, 105, 33]);
  expect(result.bytes.byteOffset).toBe(0);
  expect(result.bytes.buffer.byteLength).toBe(result.bytes.length);
});
