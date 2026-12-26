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

const inspectDescription = `Read a saved custom view structure and its revision.
Use when: You need the document for review or the revision before an edit.
Don't use when: You already have the current revision and want to rebase. Use view.rebase.
Arguments: Pass the ID of a custom view in your scope.
Returns: The structure, root ID, view revision, and base revisions, or null if the view is missing.
Side effects: Reads the stored view and base revisions.
Fails when: The ID is missing or invalid, or the host refuses the read.`;

const updateDescription = `Save a custom view structure against its current revision.
Use when: You want to edit the title, layout or literal props of a saved view.
Don't use when: You want to move the view onto a newer base. Use view.rebase.
Arguments: Pass the ID and expectedRevision from view.inspect and the edited Canvas document. Keep the root ID and approved binding targets.
Returns: The saved structure and new revision, a validation or conflict issue, or null if the view is missing or stale.
Side effects: Writes the view structure in host storage.
Fails when: The input is malformed, the edited structure is invalid, or the host refuses the write.`;

const rebaseDescription = `Move a custom view onto the latest base while keeping its edits and approvals.
Use when: view.inspect reports a newer base for a saved view.
Don't use when: You want to edit the structure directly. Use view.update.
Arguments: Pass the ID and expectedRevision from view.inspect.
Returns: The rebased structure and revision, a validation or conflict issue, or null if the view is missing or stale.
Side effects: Writes the merged structure and advances its base revision. Conflicts leave the saved view intact.
Fails when: The input is malformed, the merge conflicts, or the host refuses the write.`;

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
        description: inspectDescription,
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
        description: updateDescription,
        inputExample: {
          id: 'example-view', expectedRevision: '1',
          document: { version: 1, catalogId: 'example-catalog', rootId: 'panel', title: 'Overview',
            nodes: [{ id: 'panel', component: 'Text', props: { text: 'Overview' } }] },
        },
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
        description: rebaseDescription,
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
