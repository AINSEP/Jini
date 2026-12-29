import { expect, test } from 'vitest';
import { exponentialBackoffMs } from '../backoff.js';

test('exponentialBackoffMs grows by the factor and stops at the cap', () => {
  expect([0, 1, 2, 3].map((step) => exponentialBackoffMs({ baseMs: 10, step }))).toEqual([10, 20, 40, 80]);
  expect(exponentialBackoffMs({ baseMs: 10, step: 3 }, { maxMs: 50 })).toBe(50);
  expect(exponentialBackoffMs({ baseMs: 10, step: 2 }, { factor: 3 })).toBe(90);
});
