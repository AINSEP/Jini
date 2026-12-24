import { describe, expect, it } from 'vitest';
import { shannonEntropy } from '../../redaction/secrets-only.js';

describe('shannonEntropy', () => {
  it.each([
    ['', 0],
    ['aaaa', 0],
    ['aaab', 0.8112781244591328],
    ['abcd', 2],
    ['a🙂a🙂', 1],
  ])('returns entropy per symbol for %j', (content, expected) => {
    expect(shannonEntropy({ content })).toBeCloseTo(expected);
  });
});
