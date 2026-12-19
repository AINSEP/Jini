import { expect, test } from 'vitest';
import type { ToolRegistration } from '@jini-ai/core';
import { expectCommandConformance, inspectCommand } from './command-conformance.js';

const schema = {
  type: 'object',
  properties: { slug: { type: 'string', default: 'getting-started' } },
  required: ['slug'],
  additionalProperties: false,
};

const registration: ToolRegistration = {
  descriptor: { id: 'cms.fixture.read', inputSchema: schema },
  handler: async () => 'not executed by conformance',
  policy: { authorize: () => 'deny' },
};

test('rejects a raw registration even when command preparation can generate its example', () => {
  const prepared = inspectCommand(registration.descriptor);
  expect(prepared.descriptor.inputExample).toEqual({ slug: 'getting-started' });

  expect(() => expectCommandConformance([registration])).toThrow(/cms\.fixture\.read.*needs a valid input example/);
});

test('accepts a validated example authored directly in the input schema', () => {
  const descriptor = {
    ...registration.descriptor,
    inputSchema: { ...schema, examples: [{ slug: 'about' }] },
  };

  expectCommandConformance([{ ...registration, descriptor }]);
});
