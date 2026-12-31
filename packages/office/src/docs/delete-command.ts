import { createApprovalHandler, defineTool, type ApprovalSteps, type ToolPolicy, type ToolRegistry } from '@jini-ai/core';
import { z } from 'zod';
import { OfficeError } from '../core/errors.js';
import { matchRevision, requireRow } from '../core/rows.js';
import type { RevisionedStore, Versioned } from '../storage.js';
import type { DocRef } from './types.js';

const target = z.strictObject({ id: z.string().min(1), revision: z.number().int().positive() });
type Target = { id: DocRef; revision: number };
type DeletePlan = Target & { summary: string };

function checkTrash<Row>({ id, revision }: Target, value: Versioned<Row, DocRef> | undefined) {
  const current = requireRow(id, value);
  matchRevision(id, revision, current.revision);
  if (!current.trashed) throw new OfficeError('invalid-data', 'Only a document in trash can be permanently deleted.');
}

/** Bind a workspace's document store and existing delete approval transport.
 * @complexity Two row reads and one transactional deletion including history. */
export function registerDocDeleteCommand<Row>({ registry, policy, store, askHuman }: {
  registry: ToolRegistry;
  policy: ToolPolicy;
  store: RevisionedStore<Row, DocRef>;
  askHuman?: ApprovalSteps<Target, DeletePlan>['askHuman'];
}) {
  const inputSchema = z.toJSONSchema(target);
  registry.register({
    policy,
    descriptor: defineTool({
      id: 'doc.delete', purpose: 'Permanently delete a trashed document and its history.',
      description: `Permanently delete a document from trash.
Use when: the user asks to permanently remove a trashed document.
Don't use when: moving an active document to trash or removing part of its text.
Arguments: id is the document identifier and revision is its current revision in trash.
Returns: the document id and deleted flag.
Side effects: removes the document and all saved history after approval. This cannot be undone.
Fails when: approval is unavailable or declined, the revision changed, or the document is missing or outside trash.`,
      inputSchema, readOnly: false, sideEffects: 'mutates-durable-state',
      metadata: { title: 'Permanently delete document', actionVerb: 'Delete',
        approval: { class: 'delete', confirmation: 'plan' } },
    }),
    invocationSchema: inputSchema,
    handler: createApprovalHandler<Target, DeletePlan>({
      async prepare({ ctx }) {
        const { id, revision } = target.parse(ctx.input);
        const prepared = { id: id as DocRef, revision };
        checkTrash(prepared, await store.read(prepared.id));
        return prepared;
      },
      describe: ({ prepared }) => ({ ask: true, description: { ...prepared,
        summary: `Permanently delete document “${prepared.id}” at revision ${prepared.revision} and all its history.` } }),
      askHuman: askHuman ?? (() => { throw new OfficeError('missing-capability', 'Document deletion requires host approval.'); }),
      notConfirmed() { throw new OfficeError('cancelled', 'Document deletion was not approved.'); },
      // Never hold a transaction while the person decides. They may restore the document meanwhile.
      run: ({ prepared, ctx }) => store.transact(async tx => {
        if (!tx.delete) throw new OfficeError('missing-capability', 'The store cannot permanently delete documents.');
        const { id, revision } = prepared;
        checkTrash(prepared, await tx.read(id));
        ctx.signal.throwIfAborted();
        await tx.delete(id, revision);
        return { id, deleted: true };
      }),
    }),
  });
}
