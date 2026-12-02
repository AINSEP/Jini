import { expect, test } from 'vitest';
import { formatByteLimit } from '../byte-limit.js';

test.each([
  [0, '0 MB'],
  [1, '1 bytes'],
  [1048575, '1048575 bytes'],
  [1048576, '1 MB'],
  [1048577, '1048577 bytes'],
  [1572864, '1572864 bytes'],
  [5242880, '5 MB'],
] as const)('formats a %i-byte cap as %s without rounding', (bytes, expected) => {
  expect(formatByteLimit({ bytes })).toBe(expected);
});
