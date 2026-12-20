import { expect, it, vi } from 'vitest';
import type { GrantKey, IssuanceV2 } from '../../issuance.js';
import { migrateGrant } from '../migrate-grant.js';
import { createHostedGrantFence, type HostedGrantWriter, type StoredGrant } from '../oauth-row-writes.js';

const key: GrantKey = { owner: 'owner', server: 'server', incarnation: 'first', grant: 'grant' };
const envelope = { alg: 'test', keyId: 'key', nonce: 'nonce', ciphertext: 'legacy' };
const revision = { editVersion: 5, grantRevision: 0 };
const legacy = { kind: 'sealed', envelope, schema: 1, state: 'usable', revision } as const;
const issuance: IssuanceV2 = {
  key, schema: 2, issuer: 'https://issuer.example',
  client: { clientId: 'client', authMethod: 'none' },
  registration: { kind: 'static', revision: 'issued-revision' },
  tokenEndpoint: 'https://issuer.example/issued-token', resource: null, scopes: ['read'],
};
const replacement = { ...envelope, ciphertext: 'migrated' };

function fixture(initial: StoredGrant = legacy, evidence: IssuanceV2 | null = issuance) {
  let stored = initial;
  const read = vi.fn(async () => stored);
  const writer: HostedGrantWriter = {
    exclusive: async (_key, work) => work(1),
    read,
    async compareAndWrite(_key, epoch, decide) {
      expect(epoch).toBe(1);
      const next = decide(stored);
      if (next === null) return false;
      stored = next;
      return true;
    },
  };
  const verified = vi.fn(async () => evidence);
  const reseal = vi.fn(async () => replacement);
  const openCurrent = vi.fn(async (): Promise<unknown> => issuance);
  return { store: createHostedGrantFence(writer, () => {}), read, source: { verified }, reseal, openCurrent,
    replaceUnderEdit: () => { stored = { ...legacy, revision: { ...revision, editVersion: 6 } }; } };
}

it('seals exactly the verified static issuance and returns current on an authenticated rerun', async () => {
  const deps = fixture();
  expect(await migrateGrant(key, deps)).toBe('migrated');
  expect(deps.source.verified).toHaveBeenCalledWith(key, { ...revision, sealedOAuth: envelope });
  expect(deps.reseal).toHaveBeenCalledWith({ ...revision, sealedOAuth: envelope }, issuance);
  expect(await deps.read()).toEqual({ ...legacy, schema: 2, envelope: replacement, revision: { ...revision, grantRevision: 1 } });
  expect(await migrateGrant(key, deps)).toBe('current');
  expect(deps.openCurrent).toHaveBeenCalledWith(key, { ...revision, grantRevision: 1, sealedOAuth: replacement });
  expect(deps.source.verified).toHaveBeenCalledTimes(1);
});

it('preserves a dynamic registration response and the original resource', async () => {
  const dynamic: IssuanceV2 = {
    ...issuance, resource: 'https://resource.example/issued-path',
    registration: {
      kind: 'dynamic', endpoint: 'https://issuer.example/registration',
      registered: { clientId: 'client', clientSecret: null, tokenEndpointAuthMethod: 'none',
        registrationClientUri: null, clientIdIssuedAt: 1, clientSecretExpiresAt: null },
    },
  };
  const deps = fixture(legacy, dynamic);
  expect(await migrateGrant(key, deps)).toBe('migrated');
  expect(deps.reseal).toHaveBeenCalledWith({ ...revision, sealedOAuth: envelope }, dynamic);
});

it.each([null, { ...issuance, key: { ...key, incarnation: 'other' } }])('blocks missing or cross-incarnation evidence %#', async evidence => {
  const deps = fixture(legacy, evidence);
  expect(await migrateGrant(key, deps)).toBe('reauthorize');
  expect(await deps.read()).toEqual({ ...legacy, state: 'blocked', revision: { ...revision, grantRevision: 1 } });
  expect(await migrateGrant(key, deps)).toBe('reauthorize');
  expect(deps.source.verified).toHaveBeenCalledTimes(1);
  expect(deps.reseal).not.toHaveBeenCalled();
});

it('does not consult legacy evidence when v2 fails authentication', async () => {
  const current = { ...legacy, schema: 2 } as const;
  const deps = fixture(current);
  deps.openCurrent.mockResolvedValueOnce(null);
  expect(await migrateGrant(key, deps)).toBe('reauthorize');
  expect(deps.source.verified).not.toHaveBeenCalled();
  expect(await deps.read()).toEqual(current);
});

it('returns a conflict when editing races resealing and preserves the concurrent edit', async () => {
  const deps = fixture();
  deps.reseal.mockImplementationOnce(async () => {
    deps.replaceUnderEdit();
    return replacement;
  });
  expect(await migrateGrant(key, deps)).toBe('conflict');
  expect(await deps.read()).toEqual({ ...legacy, revision: { ...revision, editVersion: 6 } });
});

it('fails closed on a transient read failure without blocking or resealing the grant', async () => {
  const deps = fixture();
  const failure = new Error('fixture-private-oauth-value');
  deps.read.mockRejectedValueOnce(failure);
  const rejected = await migrateGrant(key, deps).catch((error: unknown) => error);
  expect(rejected).toEqual(Object.assign(new Error('Hosted OAuth grant storage is unavailable.'), { code: 'OAUTH_GRANT_STORAGE_UNAVAILABLE' }));
  expect(rejected).not.toHaveProperty('cause');
  expect(String(rejected)).not.toContain(failure.message);
  expect(await deps.read()).toEqual(legacy);
  expect(deps.source.verified).not.toHaveBeenCalled();
  expect(deps.reseal).not.toHaveBeenCalled();
});
