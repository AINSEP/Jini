import { expect, it } from 'vitest';
import { formatW3cTraceparent, parseW3cTraceparent } from '../observability.js';

const traceId = 'a'.repeat(32);
const spanId = 'b'.repeat(16);

it('round-trips nonzero W3C version 00 IDs and accepts unsampled parents', () => {
  const ids = { traceId, spanId };
  expect(formatW3cTraceparent(ids)).toBe(`00-${traceId}-${spanId}-01`);
  expect(parseW3cTraceparent({ value: `00-${traceId}-${spanId}-00` })).toEqual(ids);
});

it.each([
  null,
  `00-${'0'.repeat(32)}-${spanId}-01`,
  `00-${traceId}-${'0'.repeat(16)}-01`,
  `00-${traceId.toUpperCase()}-${spanId}-01`,
  `00-${traceId}-${spanId}-01\n`,
  `ff-${traceId}-${spanId}-01`,
])('refuses malformed or reserved traceparent %s', value => {
  expect(parseW3cTraceparent({ value })).toBeUndefined();
});

it('does not format an invalid span identifier', () => {
  expect(formatW3cTraceparent({ traceId, spanId: 'not-a-span' })).toBeUndefined();
});
