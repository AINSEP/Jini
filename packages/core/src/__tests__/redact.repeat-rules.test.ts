/** @fileoverview A rule is compiled once and reused, so no call may inherit another's position. */
import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../redact.js';

describe('redactSecrets, the same rule used again', () => {
  it('masks every occurrence on every call and leaves the caller\'s regex where it was', () => {
    const regex = /qx-\d{4}/g;
    regex.lastIndex = 7;
    const options = { extraPatterns: [{ name: 'house_key', regex }] };
    const expected = '[REDACTED:house_key] and [REDACTED:house_key]';
    expect(redactSecrets({ input: 'qx-1234 and qx-5678' }, options)).toBe(expected);
    expect(redactSecrets({ input: 'qx-1234 and qx-5678' }, options)).toBe(expected);
    expect(regex.lastIndex).toBe(7);
  });
});
