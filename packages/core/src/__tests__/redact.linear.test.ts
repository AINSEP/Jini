import { describe, expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';

import { redactSecrets } from '../redact.js';

const SIZE = 64 * 1024;
const fill = (unit: string): string => unit.repeat(Math.ceil(SIZE / unit.length)).slice(0, SIZE);
// A tool result as the run log keeps it: JSON cut short, so every inner quote is escaped and none closes.
const cutJson = JSON.stringify({ text: '- link "Home" [ref=e1]\n'.repeat(SIZE / 20) }).slice(0, SIZE);
// Built at runtime; no credential literal enters the repository.
const key = ['sk', 'abcdefghijklmnopqrstuvwxyz0123'].join('-');

const fastest = (input: string): number => Math.min(...[1, 2, 3, 4, 5].map(() => {
  const start = performance.now();
  redactSecrets({ input }, { redactPii: false });
  return performance.now() - start;
}));

describe('@jini-ai/core — redact — cost on large text', () => {
  // Each pair has the same length and machine; only the hostile text has the shape that was
  // quadratic (hundreds of times its control). Linear scans stay within a few times of it.
  it.each([
    { name: 'escaped double quotes in cut-off JSON', hostile: cutJson, control: cutJson.replaceAll('\\"', '\\_') },
    { name: 'escaped single quotes', hostile: fill("\\' "), control: fill('\\_ ') },
    { name: 'key labels in one unbroken run', hostile: fill('key=a,'), control: fill('key=a ') },
  ])('costs about as much as plain text of the same length: $name', ({ hostile, control }) => {
    expect(fastest(hostile) / fastest(control)).toBeLessThan(25);
  });

  it.each([
    { name: 'a quote of the other kind after an unclosed one', input: `"cut \\" 'password: ' next`, expected: `"cut \\" '[REDACTED:labeled_secret]' next` },
    { name: 'the same with the kinds swapped', input: `'cut \\' "password: " next`, expected: `'cut \\' "[REDACTED:labeled_secret]" next` },
    { name: 'a quote after the line break that ended a failed read', input: '"cut \\" short \\\n "password: " next', expected: '"cut \\" short \\\n "[REDACTED:labeled_secret]" next' },
    { name: 'escaped quotes inside a closed value', input: `"say \\"hi\\" then password: " next`, expected: `"[REDACTED:labeled_secret]" next` },
    { name: 'an escaped backslash before the closing quote', input: `"ends in \\\\" "password: " next`, expected: `"ends in \\\\" "[REDACTED:labeled_secret]" next` },
    { name: 'an unclosed quoted password', input: `password="abc\\"def two words`, expected: `password="[REDACTED:labeled_secret]"` },
    { name: 'a key value followed by closing punctuation', input: `key=${key},}] tail`, expected: 'key=[REDACTED:labeled_secret] tail' },
  ])('masks $name', ({ input, expected }) => {
    expect(redactSecrets({ input }, { redactPii: false })).toBe(expected);
  });
});
