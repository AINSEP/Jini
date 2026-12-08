import { expect, it } from 'vitest';
import { REPLY_LENGTH_OPTIONS, replyLengthGuidance } from '../reply-length.js';

it('gives Short, Normal, and Detailed distinct nonempty instructions', () => {
  const guidance = REPLY_LENGTH_OPTIONS.map(({ value }) => replyLengthGuidance({ replyLength: value }));
  expect(guidance.every(text => text.trim().length > 0)).toBe(true);
  expect(new Set(guidance).size).toBe(3);
  expect(replyLengthGuidance()).toBe(replyLengthGuidance({ replyLength: 'short' }));
});

it.each([
  ['short', /few sentences.*expand only when asked.*end with one clear next step/i],
  ['normal', /balanced.*the context needed.*without unnecessary detail/i],
  ['detailed', /full explanation/i],
] as const)('explains what a %s reply should do', (replyLength, instructions) => {
  expect(replyLengthGuidance({ replyLength })).toMatch(instructions);
});
