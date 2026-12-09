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
      description: 'List sources the user selected for this conversation. Carry grantId and reference together when citing a source in a review card.',
      inputExample: {},
      inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    policy, handler: (call, _optional = {}) => invoke({ ports, call, resolve: false }) },
    { descriptor: { id: 'chat_reference_resolve', readOnly: true, sideEffects: 'none',
      description: 'Read one selected Library file, source note or generated draft in this conversation. Unavailable means the user must select or share the source again.',
      inputExample: { grantId: 'example-grant', reference: { kind: 'library-file', id: 'example-file', revision: 'example-revision' } },
      usageNotes: 'Copy the grantId and the entire reference from the same entry returned by chat_references_list.',
      inputSchema: { type: 'object', required: ['grantId', 'reference'], additionalProperties: false,
        properties: { grantId: { type: 'string', minLength: 1 }, reference: referenceSchema } } },
    policy, handler: (call, _optional = {}) => invoke({ ports, call, resolve: true }) },
  ];
}
