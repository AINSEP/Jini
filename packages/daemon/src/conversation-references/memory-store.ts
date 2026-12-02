import { sameScope, snapshotGrant, snapshotScope } from './snapshots.js';
import type { ReferenceGrant, ReferenceGrantStore, ReferenceScope } from './types.js';

/** Reference implementation; a host injects durable storage when chats survive process restarts. */
export function createInMemoryReferenceGrantStore(_required: Record<string, never>, _optional = {}): ReferenceGrantStore {
  const grants = new Map<string, ReferenceGrant>();
  const revoked = new Set<string>();
  const get = ({ scope, grantId }: { scope: ReferenceScope; grantId: string }, _optional = {}): ReferenceGrant | null => {
    const currentScope = snapshotScope(scope);
    const grant = grants.get(grantId);
    return grant && !revoked.has(grantId) && sameScope({ left: grant.scope, right: currentScope }) ? grant : null;
  };
  return {
    insert: ({ grant }, _optional = {}) => {
      const saved = snapshotGrant(grant);
      // Keeping the record after revoke prevents a stale review card from acquiring new authority.
      if (grants.has(saved.id)) throw new Error('Reference grant identifier already used');
      grants.set(saved.id, saved);
    },
    get,
    list: ({ scope }, _optional = {}) => {
      const currentScope = snapshotScope(scope);
      return [...grants.values()].filter(grant => !revoked.has(grant.id) && sameScope({ left: grant.scope, right: currentScope }));
    },
    revoke: ({ scope, grantId }, _optional = {}) => {
      if (!get({ scope, grantId })) return false;
      revoked.add(grantId);
      return true;
    },
  };
}
