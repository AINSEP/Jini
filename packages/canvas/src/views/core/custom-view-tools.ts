import { arg, defineTool, ToolInputError, type ToolPolicy, type ToolRegistration } from '@jini-ai/core';
import { z } from 'zod/v3';
import type { createCustomViews } from './custom-view.js';

const id = z.string().min(1).max(256);
const inspectInput = z.object({ id }).strict();
const rebaseInput = inspectInput.extend({ expectedRevision: id });
const updateInput = rebaseInput.extend({ document: z.record(z.unknown()) });

function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new ToolInputError({ message: 'Invalid custom view arguments.' });
  return parsed.data;
}

export function createCustomViewToolRegistrations({ views, policy }: {
  readonly views: ReturnType<typeof createCustomViews>;
  readonly policy: ToolPolicy;
}): ToolRegistration[] {
  const key = arg.string({ description: 'Saved custom view ID.' }, { minLength: 1, maxLength: 256 });
  const revision = arg.string({ description: 'Current revision from view.inspect.' }, { minLength: 1, maxLength: 256 });
  const writeProperties = { id: key, expectedRevision: revision };
  return [
    {
      policy,
      descriptor: defineTool({
        id: 'view.inspect', purpose: 'Read a saved custom view structure and its revision.',
        description: 'Read the structure and current and latest base revisions for a custom view.',
        readOnly: true, sideEffects: 'none', inputExample: { id: 'example-view' },
        inputSchema: { type: 'object', properties: { id: key }, required: ['id'], additionalProperties: false },
      }),
      handler: ({ input, principal, signal }) => {
        signal.throwIfAborted();
        return views.inspect({ ...parseInput(inspectInput, input), scope: principal.id });
      },
    },
    {
      policy,
      descriptor: defineTool({
        id: 'view.update', purpose: 'Save a custom view structure against its current revision.',
        description: 'Edit a custom view using the document and revision from view.inspect. Keep its root ID and approved binding targets.',
        readOnly: false, sideEffects: 'mutates-durable-state',
        inputSchema: { type: 'object', properties: {
          ...writeProperties, document: { type: 'object', description: 'The Canvas document with component nodes and literal fallback props.' },
        }, required: ['id', 'expectedRevision', 'document'], additionalProperties: false },
      }),
      handler: ({ input, principal, signal }) => {
        signal.throwIfAborted();
        return views.update({ ...parseInput(updateInput, input), scope: principal.id });
      },
    },
    {
      policy,
      descriptor: defineTool({
        id: 'view.rebase', purpose: 'Move a custom view onto the latest base while keeping its edits and approvals.',
        description: 'Merge the latest host base into a saved custom view. Conflicts leave the saved view intact.',
        readOnly: false, sideEffects: 'mutates-durable-state', inputExample: { id: 'example-view', expectedRevision: '1' },
        inputSchema: { type: 'object', properties: writeProperties, required: ['id', 'expectedRevision'], additionalProperties: false },
      }),
      handler: ({ input, principal, signal }) => {
        signal.throwIfAborted();
        return views.rebase({ ...parseInput(rebaseInput, input), scope: principal.id });
      },
    },
  ];
}
