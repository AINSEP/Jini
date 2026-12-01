import { expect, it } from 'vitest';
import { credentialTarget, storeFixture } from './store-fixture.js';
import { publishFixture } from '../../static-publish/__tests__/publish.fixture.js';

it('a credential-only target refuses deployment rather than silently publishing', () => {
  const target = credentialTarget('docs', 'vendor');
  const f = storeFixture([target]);
  expect(f.registry.list()).toEqual([target]);
  // The fixture is a storage collaborator; calling its deploy constructor is a test bug.
  expect(() => target.module.create({ kit: publishFixture().kit, credential: { token: 'fixture-token' }, config: {} }))
    .toThrow('credential storage cannot deploy');
});

it('the deterministic sealer opens only the matching key and authenticated scope', async () => {
  const { site, project } = storeFixture([credentialTarget('docs', 'vendor')]);
  const key = await site.keyring.activeKey({});
  const sealed = await site.sealer.seal({ plaintext: 'private-token', aad: 'site:docs', key });
  expect(sealed).toEqual({ keyId: 'site-key', nonce: 'site:docs', ciphertext: 'private-token', alg: 'test-only' });
  await expect(site.sealer.open({ sealed }, { aad: 'site:docs' })).resolves.toBe('private-token');
  await expect(site.sealer.open({ sealed }, { aad: 'site:foreign' })).rejects.toThrow('wrong key or scope');
  await expect(site.sealer.open({ sealed })).rejects.toThrow('wrong key or scope');
  await expect(project.sealer.open({ sealed }, { aad: 'site:docs' })).rejects.toThrow('wrong key or scope');
});

it('storage keyrings refuse derivation paths outside their deterministic sealing contract', async () => {
  const { site } = storeFixture([]);
  await expect(site.keyring.activeKey({})).resolves.toEqual({ keyId: 'site-key' });
  await expect(site.keyring.derive({ workspaceId: 'site', purpose: 'test', info: 'scope' })).rejects.toThrow('unexpected derive');
  await expect(site.keyring.deriveSigningSecret({ workspaceId: 'site', subscriptionId: 'subscription', version: 1 }))
    .rejects.toThrow('unexpected signing');
});
