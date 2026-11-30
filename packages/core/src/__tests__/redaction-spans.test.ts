import { expect, it } from 'vitest';
import { trailingValue } from '../redaction-spans.js';

it.each([
  { text: 'token=secret', expected: { start: 13, end: 19, category: 'credential' } },
  { text: 'token=', expected: { start: 13, end: 13, category: 'credential' } },
])('an optional trailing capture in "$text" produces only its actual value range', ({ text, expected }) => {
  const match = /token=([a-z]+)?/.exec(text);
  if (!match) throw new Error('fixture must match the label');
  expect(trailingValue({ category: 'credential', group: 1 })(match, 7)).toEqual(expected);
});
