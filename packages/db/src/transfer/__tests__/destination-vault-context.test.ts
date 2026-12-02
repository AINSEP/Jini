import { expect, it } from 'vitest';
import { VaultError } from '@jini-ai/core/contracts/vault';
import { authorizeDestinationVaultContext } from '../destination-store.js';

const scope = { kind: 'database-destination', ownerKey: 'host' };
const context = { ...scope, principalId: null };

it('accepts the destination kind and owner with no principal', async () => {
  await expect(authorizeDestinationVaultContext({ context, scope })).resolves.toBeUndefined();
});

it.each([
  { ...context, kind: 'vendor' },
  { ...context, ownerKey: 'another-host' },
  { ...context, principalId: 'another-principal' },
])('refuses a vault context outside the destination scope: %j', async refused => {
  await expect(authorizeDestinationVaultContext({ context: refused, scope })).rejects.toEqual(new VaultError({ code: 'context' }));
});

it('leaves workspace and binding authorization to the injected vault as before', async () => {
  const extended = { ...context, workspaceId: 'workspace', binding: 'host-binding' };
  await expect(authorizeDestinationVaultContext({ context: extended, scope })).resolves.toBeUndefined();
});
