import { expect, test } from 'vitest';
import { detectUnicodeEncoding } from '../text-encoding.js';

test.each([
  ['a UTF-16LE mark', [0xff, 0xfe, 0x41, 0x00], 'utf-16le'],
  ['a UTF-16BE mark', [0xfe, 0xff, 0x00, 0x41], 'utf-16be'],
  ['a UTF-8 mark', [0xef, 0xbb, 0xbf, 0x41], 'utf-8'],
  ['no mark', [0x41, 0x42], 'utf-8'],
  ['half a mark', [0xff], 'utf-8'],
  ['no bytes', [], 'utf-8'],
])('names the encoding for %s', (_label, bytes, encoding) => {
  expect(detectUnicodeEncoding({ bytes: Uint8Array.from(bytes) })).toBe(encoding);
});
