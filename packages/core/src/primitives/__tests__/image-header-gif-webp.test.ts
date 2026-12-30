import { expect, test } from 'vitest';
import { readImageHeader } from '../index.js';

const text = (value: string) => [...value].map(char => char.charCodeAt(0));
const le = (value: number, bytes: number) => Array.from({ length: bytes }, (_, i) => (value >>> (8 * i)) & 0xff);
const gif = (version = 'GIF89a', width = 256, height = 80) => Uint8Array.of(...text(version), ...le(width, 2), ...le(height, 2), 0, 0, 0);
const webp = (type: string, size: number, data: number[]) =>
  Uint8Array.of(...text('RIFF'), ...le(12 + data.length, 4), ...text('WEBP'), ...text(type), ...le(size, 4), ...data);
const lossy = (width = 256, height = 80, scale = 0) =>
  webp('VP8 ', 10, [0, 0, 0, 0x9d, 0x01, 0x2a, ...le(width | (scale << 14), 2), ...le(height | (scale << 14), 2)]);
const lossless = (width = 256, height = 80, version = 0) =>
  webp('VP8L', 5, [0x2f, ...le(((width - 1) | ((height - 1) << 14) | (version << 29)) >>> 0, 4)]);
const extended = (width = 256, height = 80) => webp('VP8X', 10, [0, 0, 0, 0, ...le(width - 1, 3), ...le(height - 1, 3)]);

test.each<[string, Uint8Array, 'image/gif' | 'image/webp']>([
  ['GIF87a', gif('GIF87a'), 'image/gif'],
  ['GIF89a', gif(), 'image/gif'],
  ['lossy WebP', lossy(), 'image/webp'],
  ['lossy WebP with scaling bits', lossy(256, 80, 3), 'image/webp'],
  ['lossless WebP', lossless(), 'image/webp'],
  ['extended WebP', extended(), 'image/webp'],
])('reads %s only when its header is complete', (_name, fixture, mimeType) => {
  const body = Uint8Array.of(0, ...fixture, 0).subarray(1, fixture.length + 1);
  expect(readImageHeader({ body })).toEqual({ mimeType, width: 256, height: 80 });
  for (let size = 0; size < fixture.length; size++) {
    expect(readImageHeader({ body: body.subarray(0, size) })).toBeUndefined();
    expect(readImageHeader({ body }, { maxScanBytes: size })).toBeUndefined();
  }
});

test('reads the largest sizes each format can state', () => {
  expect(readImageHeader({ body: gif('GIF89a', 0xffff, 0xffff) })).toMatchObject({ width: 0xffff, height: 0xffff });
  expect(readImageHeader({ body: lossy(0x3fff, 0x3fff) })).toMatchObject({ width: 0x3fff, height: 0x3fff });
  expect(readImageHeader({ body: lossless(0x4000, 0x4000) })).toMatchObject({ width: 0x4000, height: 0x4000 });
  expect(readImageHeader({ body: extended(0x1000000, 1) })).toMatchObject({ width: 0x1000000, height: 1 });
});

test('refuses zero sizes and WebP chunks that do not carry a frame header', () => {
  const patch = (body: Uint8Array, offset: number, value: number) => { body[offset] = value; return body; };
  for (const body of [
    gif('GIF89a', 0, 80), gif('GIF89a', 256, 0), lossy(0, 80), lossy(256, 0),
    patch(lossy(), 20, 1), patch(lossy(), 23, 0), patch(lossy(), 16, 9),
    patch(lossless(), 20, 0), lossless(256, 80, 1), patch(lossless(), 16, 4),
    patch(extended(), 16, 9), webp('ALPH', 10, Array<number>(10).fill(1)),
  ]) {
    expect(readImageHeader({ body })).toBeUndefined();
  }
});
