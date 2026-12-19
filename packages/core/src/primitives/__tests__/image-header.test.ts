import { expect, test } from 'vitest';
import { readImageHeader } from '../index.js';

const png = Uint8Array.of(
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13,
  0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 0, 80, 8, 6, 0, 0, 0, 0, 0, 0, 0,
);
const frame = (marker = 0xc0) => [0xff, marker, 0, 11, 8, 0, 80, 1, 0, 1, 1, 0x11, 0];
const jpeg = (...segments: number[]) => Uint8Array.of(0xff, 0xd8, ...segments);
const pngHeader = { mimeType: 'image/png', width: 256, height: 80 };
const jpegHeader = { mimeType: 'image/jpeg', width: 256, height: 80 };

test.each<[Uint8Array, typeof pngHeader]>([
  [png, pngHeader],
  [jpeg(...frame()), jpegHeader],
  [jpeg(0xff, 0xff, 0xe1, 0, 8, 0x45, 0x78, 0x69, 0x66, 0, 0, 0xff, 0xd0, 0xff, 0x01, ...frame(0xc2)), jpegHeader],
])('reads a complete header from a view at the exact scan cutoff', (fixture, expected) => {
  const body = Uint8Array.of(0, ...fixture, 0).subarray(1, fixture.length + 1);
  expect(readImageHeader({ body })).toEqual(expected);
  expect(readImageHeader({ body }, { maxScanBytes: fixture.length })).toEqual(expected);
  for (let size = 0; size < fixture.length; size++) {
    expect(readImageHeader({ body }, { maxScanBytes: size })).toBeUndefined();
    expect(readImageHeader({ body: body.subarray(0, size) })).toBeUndefined();
  }
});

test('checks the leading PNG chunk and both 31-bit dimensions', () => {
  for (const [offset, value] of [[11, 12], [12, 0], [16, 0x80], [20, 0x80], [18, 0], [23, 0]] as const) {
    const body = png.slice();
    body[offset] = value;
    expect(readImageHeader({ body })).toBeUndefined();
  }
  const body = png.slice();
  body.set([0x7f, 0xff, 0xff, 0xff, 0x7f, 0xff, 0xff, 0xff], 16);
  expect(readImageHeader({ body })).toEqual({ mimeType: 'image/png', width: 0x7fffffff, height: 0x7fffffff });
});

test('skips non-frame segments and rejects invalid JPEG segment and frame data', () => {
  expect(readImageHeader({ body: jpeg(0xff, 0xc4, 0, 2, 0xff, 0xc8, 0, 2, 0xff, 0xcc, 0, 2, ...frame(0xcf)) }))
    .toEqual(jpegHeader);
  for (const prefix of [
    [0xff, 0xe1, 0, 0], [0xff, 0xe1, 0xff, 0xff], [0xff, 0x00], [0xff, 0xd8], [0xff, 0xd9], [0xff, 0xda],
    [0xff, 0xd7, 0], [0xff, 0xc0, 0, 2],
  ]) {
    expect(readImageHeader({ body: jpeg(...prefix, ...frame()) })).toBeUndefined();
  }
  for (const [offset, value] of [[3, 10], [6, 0], [7, 0], [9, 0], [9, 2]] as const) {
    const segment = frame();
    segment[offset] = value;
    expect(readImageHeader({ body: jpeg(...segment) })).toBeUndefined();
  }
});

test('uses a 256 KiB default JPEG scan limit', () => {
  const segmentLength = 65_537;
  const start = [0xff, 0xe1, 0xff, 0xff];
  const body = new Uint8Array(2 + segmentLength * 4 + frame().length);
  body.set([0xff, 0xd8]);
  for (let i = 0; i < 4; i++) body.set(start, 2 + i * segmentLength);
  body.set(frame(), body.length - frame().length);
  expect(readImageHeader({ body })).toBeUndefined();
  expect(readImageHeader({ body }, { maxScanBytes: body.length - 1 })).toBeUndefined();
  expect(readImageHeader({ body }, { maxScanBytes: body.length })).toEqual(jpegHeader);
});
