import type { ConversationReference, ReferenceCitation, ReferenceGrant, ReferenceScope, ResolvedReference } from './types.js';

export function nonempty(value: unknown, _optional = {}): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function record(value: unknown, _optional = {}): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validReference(value: unknown, _optional = {}): value is ConversationReference {
  if (!record(value)) return false;
  return typeof value.kind === 'string' && ['library-file', 'source-note', 'generated-draft'].includes(value.kind)
    && nonempty(value.id) && nonempty(value.revision);
}

export function snapshotReference(reference: ConversationReference, _optional = {}): ConversationReference {
  if (!validReference(reference)) throw new Error('Invalid conversation reference');
  return Object.freeze({ kind: reference.kind, id: reference.id, revision: reference.revision });
}

export function snapshotScope(scope: ReferenceScope, _optional = {}): ReferenceScope {
  if (!nonempty(scope?.principalId) || !nonempty(scope?.conversationId)) throw new Error('Invalid reference scope');
  return Object.freeze({ principalId: scope.principalId, conversationId: scope.conversationId });
}

export function sameScope({ left, right }: { left: ReferenceScope; right: ReferenceScope }, _optional = {}): boolean {
  return left.principalId === right.principalId && left.conversationId === right.conversationId;
}

export function sameReference({ left, right }: { left: ConversationReference; right: ConversationReference }, _optional = {}): boolean {
  return left.kind === right.kind && left.id === right.id && left.revision === right.revision;
}

export function snapshotCitation(citation: ReferenceCitation, _optional = {}): ReferenceCitation {
  if (!nonempty(citation.grantId)) throw new Error('Invalid reference grant identifier');
  return Object.freeze({ grantId: citation.grantId, reference: snapshotReference(citation.reference) });
}

export function snapshotGrant(grant: ReferenceGrant, _optional = {}): ReferenceGrant {
  if (!nonempty(grant.id) || !Number.isFinite(grant.issuedAt)) throw new Error('Invalid reference grant identifier or time');
  if (typeof grant.title !== 'string') throw new Error('Invalid reference title');
  return Object.freeze({ id: grant.id, scope: snapshotScope(grant.scope), reference: snapshotReference(grant.reference),
    title: grant.title, issuedAt: grant.issuedAt });
}

export function snapshotSource(source: ResolvedReference, _optional = {}): ResolvedReference {
  if (typeof source.title !== 'string' || typeof source.text !== 'string') throw new Error('Invalid reference content');
  return Object.freeze({ reference: snapshotReference(source.reference), title: source.title, text: source.text,
    ...(source.href === undefined ? {} : { href: source.href }),
    ...(source.mediaType === undefined ? {} : { mediaType: source.mediaType }),
  });
}
