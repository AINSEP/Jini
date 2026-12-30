import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { sha256Hex } from '../sha256.js';

test('sha256Hex agrees with node:crypto across block boundaries and on multi-byte UTF-8', () => {
  for (const text of ['', 'abc', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'x'.repeat(100_000), 'site ü 日本 😀', 'lone \ud800']) {
    expect(sha256Hex({ text })).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
  }
});
