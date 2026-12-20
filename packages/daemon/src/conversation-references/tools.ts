import { ToolInputError, type ToolExecutionContext, type ToolRegistration } from '@jini-ai/core';
import { nonempty, record, sameScope, snapshotCitation, snapshotScope, validReference } from './snapshots.js';
import type { ConversationReferences, ReferenceCitation, ReferenceScope } from './types.js';

type Pad = Record<string, never>;
export interface ConversationReferenceToolPorts {
  readonly references: Pick<ConversationReferences, 'list' | 'resolve'>;
  /** Look up the existing host's captured run scope. Missing/ended runs return null. */
  scopeOfRun(required: { runId: string }, optional?: Pad): ReferenceScope | null;
}

function parseCitation({ input }: { input: unknown }, _optional = {}): ReferenceCitation {
  if (!record(input) || !nonempty(input.grantId) || !validReference(input.reference)) {
    throw new ToolInputError({ message: 'A grantId and a typed reference are required' });
  }
  const fields = Object.keys(input).every(key => ['grantId', 'reference'].includes(key));
  const referenceFields = Object.keys(input.reference).every(key => ['kind', 'id', 'revision'].includes(key));
  if (!fields || !referenceFields) throw new ToolInputError({ message: 'Unexpected reference fields' });
  return snapshotCitation({ grantId: input.grantId, reference: input.reference });
}

function liveScope(
  { ports, runId, principalId }: { ports: ConversationReferenceToolPorts; runId: string; principalId: string }, _optional = {},
): ReferenceScope | null {
  const scope = ports.scopeOfRun({ runId });
  return scope?.principalId === principalId && nonempty(scope.conversationId) ? snapshotScope(scope) : null;
}

async function invoke(
  { ports, call, resolve }: { ports: ConversationReferenceToolPorts; call: ToolExecutionContext; resolve: boolean }, _optional = {},
): Promise<unknown> {
  const request = { ports, runId: call.run.id, principalId: call.principal.id };
  const scope = liveScope(request);
  if (!scope || call.signal.aborted) throw new ToolInputError({ message: 'Reference scope is unavailable' });
  const result = resolve
    ? await ports.references.resolve({ scope, citation: parseCitation({ input: call.input }) })
    : { grants: await ports.references.list({ scope }) };
  // Run release or rebinding during a read must not expose content to a different chat.
  const current = liveScope(request);
  if (call.signal.aborted || !current || !sameScope({ left: scope, right: current })) {
    throw new ToolInputError({ message: 'Reference scope is unavailable' });
  }
  return result;
}

const referenceSchema = {
  type: 'object', required: ['kind', 'id', 'revision'], additionalProperties: false,
  properties: { kind: { type: 'string', enum: ['library-file', 'source-note', 'generated-draft'] },
    id: { type: 'string', minLength: 1 }, revision: { type: 'string', minLength: 1 } },
};

/** Register these local reads through tools.build, then apply the existing tools.catalogFor.
 * Issuing/revoking grants is deliberately absent: only the authenticated host picker owns that API. */
export function buildConversationReferenceTools(ports: ConversationReferenceToolPorts, _optional: Pad = {}): readonly ToolRegistration[] {
  const policy: ToolRegistration['policy'] = { authorize: ({ run, principal }) =>
    liveScope({ ports, runId: run.id, principalId: principal.id }) ? 'allow' : 'deny' };
  return [
    { descriptor: { id: 'chat_references_list', readOnly: true, sideEffects: 'none',
      purpose: 'List the files, notes, and drafts the user selected for this conversation.',
      description: `Lists every reference grant the user has selected for the current conversation, along with its grant ID, title, and pinned revision.
Use when: Seeing which Library files, source notes, or generated drafts the user shared with this chat before reading one or citing it on a review card.
Don't use when: Reading the actual text of a selected source — use chat_reference_resolve instead.
Arguments: Takes no arguments (empty object {}).
Returns: { grants } where each entry contains { id, scope, issuedAt, reference: { kind, id, revision }, title }. Pass entry.id as grantId together with entry.reference to chat_reference_resolve or review card citations.
Side effects: None; read-only lookup scoped to the active run and conversation.
Fails when: Run scope authorization denies the call, or ToolInputError ("Reference scope is unavailable") if the run has ended, its conversation scope is missing or rebound, or the request signal is aborted.`,
      metadata: {
        search: {
          keywords: 'attached files shared sources conversation references library notes',
          queries: [
            'What files or notes did I share with this chat?',
            'List the sources I attached to this conversation.',
          ],
        },
      },
      inputExample: {},
      inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    policy, handler: (call, _optional = {}) => invoke({ ports, call, resolve: false }) },
    { descriptor: { id: 'chat_reference_resolve', readOnly: true, sideEffects: 'none',
      purpose: 'Read the text of one user-selected file, note, or draft in this conversation.',
      description: `Resolves and reads the bounded text of one Library file, source note, or generated draft that the user selected for this conversation.
Use when: Reading the contents of a specific source returned by chat_references_list.
Don't use when: Discovering which sources are attached to this conversation — use chat_references_list instead.
Arguments: grantId (non-empty string) and reference ({ kind: 'library-file' | 'source-note' | 'generated-draft', id, revision }), copied together from the same entry returned by chat_references_list. Extra fields on input or reference are rejected.
Returns: { status: 'resolved', citation, source: { reference, title, text, href?, mediaType? } } when accessible, or { status: 'unavailable', citation } when revoked, removed, or changed (the user must share the source again).
Side effects: None; read-only lookup that rechecks scope and revision without modifying grants or files.
Fails when: Run scope authorization denies the call, or ToolInputError for unavailable/aborted/rebound scope ("Reference scope is unavailable"), missing/invalid grantId or reference ("A grantId and a typed reference are required"), or extra properties ("Unexpected reference fields").`,
      metadata: {
        search: {
          keywords: 'read attached file open shared note view conversation source',
          queries: [
            'Read the file I attached to this conversation.',
            'Open the source note I shared with you.',
          ],
        },
      },
      inputExample: { grantId: 'example-grant', reference: { kind: 'library-file', id: 'example-file', revision: 'example-revision' } },
      usageNotes: 'Copy the grantId and the entire reference from the same entry returned by chat_references_list.',
      inputSchema: { type: 'object', required: ['grantId', 'reference'], additionalProperties: false,
        properties: { grantId: { type: 'string', minLength: 1 }, reference: referenceSchema } } },
    policy, handler: (call, _optional = {}) => invoke({ ports, call, resolve: true }) },
  ];
}
