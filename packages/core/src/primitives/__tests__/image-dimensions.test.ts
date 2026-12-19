import { expect, test } from 'vitest';
import { readJpegDimensions, readPngDimensions } from '../index.js';

test('reads a PNG IHDR from a byte view and refuses incomplete or invalid dimensions', () => {
  const body = Uint8Array.from([
    0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13,
    0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 0, 80, 8, 6, 0, 0, 0, 0, 0, 0, 0,
  ]).subarray(1);
  expect(readPngDimensions({ body })).toEqual({ width: 256, height: 80 });
  expect(readPngDimensions({ body: body.subarray(0, 32) })).toBeUndefined();
  body[16] = 0x80;
  expect(readPngDimensions({ body })).toBeUndefined();
  body[12] = 0;
  expect(readPngDimensions({ body })).toBeUndefined();
});

const frame = [0xff, 0xc2, 0, 11, 8, 0, 80, 1, 0, 1, 1, 0x11, 0];

test('reads progressive JPEG frames after metadata and refuses truncated segments', () => {
  const body = Uint8Array.of(0xff, 0xd8, 0xff, 0xff, 0xe0, 0, 4, 0, 0, ...frame);
  expect(readJpegDimensions({ body })).toEqual({ width: 256, height: 80 });
  expect(readJpegDimensions({ body: body.subarray(0, -1) })).toBeUndefined();
  body[4] = 0xda;
  expect(readJpegDimensions({ body })).toBeUndefined();
});

test('refuses JPEG frames beyond the header budget', () => {
  const segment = new Uint8Array(65_537);
  segment.set([0xff, 0xe1, 0xff, 0xff]);
  const body = new Uint8Array(2 + 4 * segment.length + frame.length);
  body.set([0xff, 0xd8]);
  for (let i = 0; i < 4; i++) body.set(segment, 2 + i * segment.length);
  body.set(frame, body.length - frame.length);
  expect(readJpegDimensions({ body })).toBeUndefined();
});
