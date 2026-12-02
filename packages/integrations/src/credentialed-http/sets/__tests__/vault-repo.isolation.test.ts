import { expect, test, vi } from 'vitest';
import { credentialSetVaultScope } from '../vault-repo.js';

// HTTP credential sets must load without importing vendor persistence or its host policy.
vi.mock('../../../vendor-credentials/vault-adapter.js', () => { throw new Error('vendor adapter loaded by credentialed-http'); });

test.each(['vendor', 'custom'] as const)('scopes %s credentials without loading the vendor adapter', kind => {
  expect(credentialSetVaultScope({ workspaceId: 'ws', ownerKey: 'host', id: 'key', kind })).toEqual({
    workspaceId: 'ws', ownerKey: 'host', id: 'key', kind, principalId: null, binding: null,
  });
});
