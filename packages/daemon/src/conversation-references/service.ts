import { nonempty, sameReference, sameScope, snapshotCitation, snapshotGrant, snapshotScope, snapshotSource } from './snapshots.js';
import type { ConversationReferencePorts, ConversationReferences, ReferenceCitation, ReferenceGrant, ReferenceScope, ReferenceResolution } from './types.js';

async function findGrant(
  { ports, scope, citation }: { ports: ConversationReferencePorts; scope: ReferenceScope; citation: ReferenceCitation }, _optional = {},
): Promise<ReferenceGrant | null> {
  const grant = await ports.store.get({ scope, grantId: citation.grantId });
  return grant && grant.id === citation.grantId && sameScope({ left: grant.scope, right: scope })
    && sameReference({ left: grant.reference, right: citation.reference }) ? grant : null;
}

async function issue(
  { ports, scope, selectionId }: { ports: ConversationReferencePorts; scope: ReferenceScope; selectionId: string }, _optional = {},
): Promise<ReferenceGrant> {
  const captured = snapshotScope(scope);
  if (!nonempty(selectionId)) throw new Error('Invalid user selection');
  const selected = await ports.verifySelection({ scope: captured, selectionId });
  if (!selected) throw new Error('User selection was not verified');
  const grant = snapshotGrant({ ...selected, id: ports.mintId({}), scope: captured, issuedAt: ports.now({}) });
  await ports.store.insert({ grant });
  return grant;
}

async function resolve(
  { ports, scope, citation }: { ports: ConversationReferencePorts; scope: ReferenceScope; citation: ReferenceCitation }, _optional = {},
): Promise<ReferenceResolution> {
  const captured = snapshotScope(scope);
  const savedCitation = snapshotCitation(citation);
  const unavailable = { status: 'unavailable', citation: savedCitation } as const;
  const grant = await findGrant({ ports, scope: captured, citation: savedCitation });
  if (!grant) return unavailable;
  const resolved = await ports.read({ scope: captured, reference: savedCitation.reference });
  if (!resolved || !sameReference({ left: resolved.reference, right: savedCitation.reference })) return unavailable;
  const source = snapshotSource(resolved);
  // A slow reader must not release content after the user has stopped sharing the source.
  if (!await findGrant({ ports, scope: captured, citation: savedCitation })) return unavailable;
  return { status: 'resolved', citation: savedCitation, source };
}

/** Host-issued grants outlive individual runs but never their principal/conversation boundary.
 * Review cards and model tools resolve through the same revocation check on every read. */
export function createConversationReferences(ports: ConversationReferencePorts, _optional = {}): ConversationReferences {
  return {
    issue: ({ scope, selectionId }, _optional = {}) => issue({ ports, scope, selectionId }),
    resolve: ({ scope, citation }, _optional = {}) => resolve({ ports, scope, citation }),
    revoke: async ({ scope, grantId }, _optional = {}) => ports.store.revoke({ scope: snapshotScope(scope), grantId }),
    list: async ({ scope }, _optional = {}) => {
      const captured = snapshotScope(scope);
      const grants = await ports.store.list({ scope: captured });
      return grants.filter(grant => sameScope({ left: grant.scope, right: captured })).map(grant => snapshotGrant(grant));
    },
  };
}
