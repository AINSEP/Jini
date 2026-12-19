import { expect, it } from 'vitest';
import { expectAuthoredExamples } from '../../../../../scripts/testing/authored-examples.mjs';

it.each([
  { kind: 'an undefined field', example: { missing: undefined } },
  { kind: 'a Date', example: { published: new Date('2026-01-01T00:00:00.000Z') } },
])('refuses authored examples that lose $kind in JSON', ({ example }) => {
  const descriptor = { id: 'lookup', inputSchema: { type: 'object' }, inputExample: example };
  expect(() => expectAuthoredExamples([descriptor], ['lookup'])).toThrow('must preserve its authored example through JSON');
});
