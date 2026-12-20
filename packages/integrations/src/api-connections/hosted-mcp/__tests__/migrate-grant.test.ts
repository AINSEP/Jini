import { createOAuthUrlGuard } from '@jini-ai/oauth';
import { expect, it, vi } from 'vitest';
import type { GrantKey, IssuanceV2, LegacyDynamicIssuance, LegacyStaticIssuance } from '../../issuance.js';
import { migrateGrant, type GrantMigrationDeps } from '../migrate-grant.js';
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

function fixture(initial: StoredGrant = legacy, evidence: IssuanceV2 | LegacyDynamicIssuance | LegacyStaticIssuance | null = issuance) {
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
  const deps = { ...fixture(legacy, dynamic), discovery: discoveryFixture() };
  expect(await migrateGrant(key, deps)).toBe('migrated');
  expect(deps.discovery.fetchFn).not.toHaveBeenCalled();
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

const legacyDynamic: LegacyDynamicIssuance = {
  kind: 'legacy-dynamic', key, scopes: ['read'],
  client: { clientId: 'registered', clientSecret: 'sealed-client-secret', authMethod: 'client_secret_basic' },
  resource: 'https://resource.example/mcp/',
  tokenEndpoint: 'https://tokens.example/issued-token',
};
const legacyStatic: LegacyStaticIssuance = { ...legacyDynamic, kind: 'legacy-static' };
const resourceLessStatic: LegacyStaticIssuance = {
  kind: 'legacy-static', key, client: legacyStatic.client, tokenEndpoint: legacyStatic.tokenEndpoint, scopes: legacyStatic.scopes,
};
const discoveryUrl = legacyDynamic.resource;
const legacyEvidence = [legacyDynamic, legacyStatic] as const;
const discoveredIssuer = 'https://issuer.example/tenant';
const metadataUrls = [
  'https://resource.example/.well-known/oauth-protected-resource/mcp/',
  'https://issuer.example/.well-known/oauth-authorization-server/tenant',
] as const;
const resourceMetadata = { resource: legacyDynamic.resource, authorization_servers: [discoveredIssuer] };
const serverMetadata = { issuer: discoveredIssuer, token_endpoint: legacyDynamic.tokenEndpoint };

function discoveryFixture() {
  const assertAllowed = vi.fn();
  const guard = createOAuthUrlGuard({ assertAllowed });
  const fetchFn = vi.fn<NonNullable<GrantMigrationDeps['discovery']>['fetchFn']>(async ({ url }) => {
    expect(metadataUrls).toContain(url);
    return Response.json(url === metadataUrls[0] ? resourceMetadata : serverMetadata);
  });
  return { guard, fetchFn, assertAllowed };
}

it.each(legacyEvidence)('reseals $kind using guarded RFC metadata and preserves authenticated fields', async evidence => {
  const deps = { ...fixture(legacy, evidence), discovery: discoveryFixture(), discoveryUrl: 'https://unused.example/mcp',
    configuredIssuer: 'https://unused.example/issuer' };
  expect(await migrateGrant(key, deps)).toBe('migrated');
  expect(deps.discovery.fetchFn.mock.calls.map(([{ url }]) => url)).toEqual(metadataUrls);
  for (const url of metadataUrls) {
    expect(deps.discovery.assertAllowed).toHaveBeenCalledWith(expect.objectContaining({ url: new URL(url) }));
  }
  for (const [, init] of deps.discovery.fetchFn.mock.calls) {
    expect(init).toEqual({
      method: 'GET', headers: { Accept: 'application/json' }, redirect: 'manual', signal: expect.any(AbortSignal),
    });
  }
  const expected: IssuanceV2 = {
    schema: 2, key, issuer: discoveredIssuer,
    // Existing dynamic envelopes retain their original marker.
    registration: evidence.kind === 'legacy-static'
      ? { kind: 'legacy-verified', clientKind: 'static' } : { kind: 'legacy-verified' },
    client: legacyDynamic.client, tokenEndpoint: legacyDynamic.tokenEndpoint,
    resource: legacyDynamic.resource, scopes: legacyDynamic.scopes,
  };
  expect(deps.reseal).toHaveBeenCalledWith({ ...revision, sealedOAuth: envelope }, expected);
  expect(await deps.read()).toEqual({ ...legacy, schema: 2, envelope: replacement, revision: { ...revision, grantRevision: 1 } });
  deps.openCurrent.mockResolvedValueOnce(expected);
  expect(await migrateGrant(key, deps)).toBe('current');
  expect(deps.discovery.fetchFn).toHaveBeenCalledTimes(2);
});

it.each([
  ['different issuer', { ...serverMetadata, issuer: 'https://issuer.example/other' }],
  ['different token endpoint', { ...serverMetadata, token_endpoint: 'https://tokens.example/replaced' }],
  ['token endpoint with added whitespace', { ...serverMetadata, token_endpoint: ` ${legacyDynamic.tokenEndpoint}` }],
])('blocks legacy dynamic evidence with %s', async (_label, document) => {
  const deps = { ...fixture(legacy, legacyDynamic), discovery: discoveryFixture() };
  deps.discovery.fetchFn
    .mockResolvedValueOnce(Response.json(resourceMetadata))
    .mockResolvedValueOnce(Response.json(document));
  expect(await migrateGrant(key, deps)).toBe('reauthorize');
  expect(await deps.read()).toEqual({ ...legacy, state: 'blocked', revision: { ...revision, grantRevision: 1 } });
  expect(deps.reseal).not.toHaveBeenCalled();
});

it.each([
  ['missing protected-resource metadata', () => new Response(null, { status: 404 })],
  ['malformed protected-resource metadata', () => new Response('invalid JSON')],
  ['another resource', () => Response.json({ ...resourceMetadata, resource: 'https://resource.example/other' })],
  ['ambiguous issuer', () => Response.json({
    ...resourceMetadata, authorization_servers: [discoveredIssuer, 'https://other.example'],
  })],
  ['redirect', () => Response.redirect('https://other.example/metadata')],
] as const)('blocks on %s before contacting an issuer', async (_label, response) => {
  const deps = { ...fixture(legacy, legacyDynamic), discovery: discoveryFixture() };
  deps.discovery.fetchFn.mockResolvedValueOnce(response());
  expect(await migrateGrant(key, deps)).toBe('reauthorize');
  expect(await deps.read()).toEqual({ ...legacy, state: 'blocked', revision: { ...revision, grantRevision: 1 } });
  expect(deps.discovery.fetchFn).toHaveBeenCalledTimes(1);
  expect(deps.reseal).not.toHaveBeenCalled();
});

it('blocks when the host egress guard refuses the advertised issuer', async () => {
  const deps = { ...fixture(legacy, legacyDynamic), discovery: discoveryFixture() };
  deps.discovery.assertAllowed.mockImplementation(({ url }: { url: URL }) => {
    if (url.hostname === 'issuer.example') throw new Error('fixture-private-policy-detail');
  });
  expect(await migrateGrant(key, deps)).toBe('reauthorize');
  expect(await deps.read()).toEqual({ ...legacy, state: 'blocked', revision: { ...revision, grantRevision: 1 } });
  expect(deps.discovery.fetchFn).toHaveBeenCalledTimes(1);
});

it.each([...legacyEvidence, resourceLessStatic])('returns a sanitized retryable error for legacy evidence %#', async evidence => {
  const deps = { ...fixture(legacy, evidence), discovery: discoveryFixture(), discoveryUrl };
  const failure = new Error(`private-access-token ${legacyDynamic.client.clientSecret}`);
  deps.discovery.fetchFn.mockResolvedValueOnce(Response.json(resourceMetadata)).mockRejectedValueOnce(failure);
  const rejected = await migrateGrant(key, deps).catch((error: unknown) => error);
  expect(rejected).toEqual(Object.assign(new Error('Hosted OAuth grant metadata discovery is unavailable. Retry migration.'), {
    code: 'OAUTH_GRANT_DISCOVERY_UNAVAILABLE',
  }));
  expect(rejected).not.toHaveProperty('cause');
  expect(String(rejected)).not.toContain('private-access-token');
  expect(String(rejected)).not.toContain(legacyDynamic.client.clientSecret);
  expect(await deps.read()).toEqual(legacy);
  expect(deps.reseal).not.toHaveBeenCalled();
  expect(await migrateGrant(key, deps)).toBe('migrated');
  expect(deps.discovery.fetchFn.mock.calls.map(([{ url }]) => url)).toEqual([...metadataUrls, ...metadataUrls]);
});

it('blocks static evidence when the discovered token endpoint differs by a trailing slash', async () => {
  const deps = { ...fixture(legacy, legacyStatic), discovery: discoveryFixture() };
  deps.discovery.fetchFn
    .mockResolvedValueOnce(Response.json(resourceMetadata))
    .mockResolvedValueOnce(Response.json({ ...serverMetadata, token_endpoint: `${legacyStatic.tokenEndpoint}/` }));
  expect(await migrateGrant(key, deps)).toBe('reauthorize');
  expect(deps.discovery.fetchFn.mock.calls.map(([{ url }]) => url)).toEqual(metadataUrls);
  expect(await deps.read()).toEqual({ ...legacy, state: 'blocked', revision: { ...revision, grantRevision: 1 } });
  expect(deps.reseal).not.toHaveBeenCalled();
});

it('blocks a legacy row whose source claims the migration marker without discoverable evidence', async () => {
  const deps = { ...fixture(legacy, {
    ...issuance, resource: legacyDynamic.resource, registration: { kind: 'legacy-verified' },
  }), discovery: discoveryFixture() };
  expect(await migrateGrant(key, deps)).toBe('reauthorize');
  expect(await deps.read()).toEqual({ ...legacy, state: 'blocked', revision: { ...revision, grantRevision: 1 } });
  expect(deps.discovery.fetchFn).not.toHaveBeenCalled();
  expect(deps.reseal).not.toHaveBeenCalled();
});

it('blocks when the injected fetch refuses egress after the URL check', async () => {
  const deps = { ...fixture(legacy, legacyDynamic), discovery: discoveryFixture() };
  deps.discovery.fetchFn.mockRejectedValueOnce(Object.assign(new Error('fixture-private-policy-detail'), {
    name: 'EgressRefusedError',
  }));
  expect(await migrateGrant(key, deps)).toBe('reauthorize');
  expect(await deps.read()).toEqual({ ...legacy, state: 'blocked', revision: { ...revision, grantRevision: 1 } });
  expect(deps.reseal).not.toHaveBeenCalled();
});


it.each([resourceLessStatic, { ...resourceLessStatic, resource: null }])(
  'discovers a static grant issued without a resource using the guarded server URL %#',
  async evidence => {
    const deps = { ...fixture(legacy, evidence), discovery: discoveryFixture(), discoveryUrl,
      configuredIssuer: 'https://unused.example/issuer' };
    expect(await migrateGrant(key, deps)).toBe('migrated');
    expect(deps.discovery.fetchFn.mock.calls.map(([{ url }]) => url)).toEqual(metadataUrls);
    for (const url of [discoveryUrl, ...metadataUrls]) {
      expect(deps.discovery.assertAllowed).toHaveBeenCalledWith(expect.objectContaining({ url: new URL(url) }));
    }
    expect(deps.reseal).toHaveBeenCalledExactlyOnceWith({ ...revision, sealedOAuth: envelope }, {
      schema: 2, key, issuer: discoveredIssuer, client: evidence.client, tokenEndpoint: evidence.tokenEndpoint,
      resource: null, scopes: evidence.scopes, registration: { kind: 'legacy-verified', clientKind: 'static' },
    });
  },
);

it.each([
  ['token endpoint mismatch', () => Response.json(resourceMetadata),
    () => Response.json({ ...serverMetadata, token_endpoint: `${resourceLessStatic.tokenEndpoint}/` }), 2],
  ['ambiguous issuers', () => Response.json({ ...resourceMetadata,
    authorization_servers: [discoveredIssuer, 'https://other.example'],
  }), () => Response.json(serverMetadata), 1],
] as const)('blocks a resource-less static grant on %s', async (_label, resource, server, requests) => {
  const deps = { ...fixture(legacy, resourceLessStatic), discovery: discoveryFixture(), discoveryUrl,
    configuredIssuer: discoveredIssuer };
  deps.discovery.fetchFn.mockResolvedValueOnce(resource()).mockResolvedValueOnce(server());
  expect(await migrateGrant(key, deps)).toBe('reauthorize');
  expect(await deps.read()).toEqual({ ...legacy, state: 'blocked', revision: { ...revision, grantRevision: 1 } });
  expect(deps.discovery.fetchFn).toHaveBeenCalledTimes(requests);
  expect(deps.reseal).not.toHaveBeenCalled();
});

it('blocks a resource-less static grant without a discovery URL and makes no requests', async () => {
  const deps = { ...fixture(legacy, resourceLessStatic), discovery: discoveryFixture() };
  expect(await migrateGrant(key, deps)).toBe('reauthorize');
  expect(await deps.read()).toEqual({ ...legacy, state: 'blocked', revision: { ...revision, grantRevision: 1 } });
  expect(deps.discovery.fetchFn).not.toHaveBeenCalled();
  expect(deps.reseal).not.toHaveBeenCalled();
});

it('blocks before discovery when the host egress guard refuses the supplied server URL', async () => {
  const deps = { ...fixture(legacy, resourceLessStatic), discovery: discoveryFixture(), discoveryUrl };
  deps.discovery.assertAllowed.mockImplementationOnce(() => { throw new Error('fixture-private-policy-detail'); });
  expect(await migrateGrant(key, deps)).toBe('reauthorize');
  expect(await deps.read()).toEqual({ ...legacy, state: 'blocked', revision: { ...revision, grantRevision: 1 } });
  expect(deps.discovery.fetchFn).not.toHaveBeenCalled();
  expect(deps.reseal).not.toHaveBeenCalled();
});

const oidcMetadataUrl = 'https://issuer.example/tenant/.well-known/openid-configuration';

function configuredIssuerFixture() {
  return {
    ...fixture(legacy, resourceLessStatic), discovery: discoveryFixture(), configuredIssuer: discoveredIssuer,
  };
}

it('migrates a local static grant directly from guarded authorization server metadata', async () => {
  const deps = configuredIssuerFixture();
  expect(await migrateGrant(key, deps)).toBe('migrated');
  expect(deps.discovery.fetchFn.mock.calls.map(([{ url }]) => url)).toEqual([metadataUrls[1]]);
  for (const url of [discoveredIssuer, metadataUrls[1]]) {
    expect(deps.discovery.assertAllowed).toHaveBeenCalledWith(expect.objectContaining({ url: new URL(url) }));
  }
  expect(deps.reseal).toHaveBeenCalledExactlyOnceWith({ ...revision, sealedOAuth: envelope }, {
    schema: 2, key, issuer: discoveredIssuer, client: resourceLessStatic.client,
    tokenEndpoint: resourceLessStatic.tokenEndpoint, resource: null, scopes: resourceLessStatic.scopes,
    registration: { kind: 'legacy-verified', clientKind: 'static' },
  });
});

it('falls back to guarded OIDC metadata under the configured issuer path after an RFC 8414 404', async () => {
  const deps = configuredIssuerFixture();
  deps.discovery.fetchFn
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json(serverMetadata));
  expect(await migrateGrant(key, deps)).toBe('migrated');
  expect(deps.discovery.fetchFn.mock.calls.map(([{ url }]) => url)).toEqual([metadataUrls[1], oidcMetadataUrl]);
  expect(deps.discovery.assertAllowed).toHaveBeenCalledWith(expect.objectContaining({ url: new URL(oidcMetadataUrl) }));
});

it.each([
  ['issuer mismatch', { ...serverMetadata, issuer: `${discoveredIssuer}/` }],
  ['token endpoint mismatch', { ...serverMetadata, token_endpoint: `${resourceLessStatic.tokenEndpoint}/` }],
])('blocks configured issuer discovery on %s without consulting OIDC metadata', async (_label, metadata) => {
  const deps = configuredIssuerFixture();
  deps.discovery.fetchFn.mockResolvedValueOnce(Response.json(metadata));
  expect(await migrateGrant(key, deps)).toBe('reauthorize');
  expect(await deps.read()).toEqual({ ...legacy, state: 'blocked', revision: { ...revision, grantRevision: 1 } });
  expect(deps.discovery.fetchFn.mock.calls.map(([{ url }]) => url)).toEqual([metadataUrls[1]]);
  expect(deps.reseal).not.toHaveBeenCalled();
});

it('does not fetch metadata for a configured issuer refused by the host egress guard', async () => {
  const deps = configuredIssuerFixture();
  deps.discovery.assertAllowed.mockImplementationOnce(() => { throw new Error('fixture-private-policy-detail'); });
  expect(await migrateGrant(key, deps)).toBe('reauthorize');
  expect(await deps.read()).toMatchObject({ state: 'blocked' });
  expect(deps.discovery.fetchFn).not.toHaveBeenCalled();
  expect(deps.reseal).not.toHaveBeenCalled();
});

it('keeps a local grant retryable and omits the transport failure from the error', async () => {
  const deps = configuredIssuerFixture();
  const failure = new Error(`private-access-token ${legacyDynamic.client.clientSecret}`);
  deps.discovery.fetchFn.mockRejectedValueOnce(failure);
  const rejected = await migrateGrant(key, deps).catch((error: unknown) => error);
  expect(rejected).toEqual(Object.assign(new Error('Hosted OAuth grant metadata discovery is unavailable. Retry migration.'), {
    code: 'OAUTH_GRANT_DISCOVERY_UNAVAILABLE',
  }));
  expect(rejected).not.toHaveProperty('cause');
  expect(String(rejected)).not.toContain('private-access-token');
  expect(String(rejected)).not.toContain(legacyDynamic.client.clientSecret);
  expect(await deps.read()).toEqual(legacy);
  expect(deps.reseal).not.toHaveBeenCalled();
  expect(await migrateGrant(key, deps)).toBe('migrated');
  expect(deps.discovery.fetchFn.mock.calls.map(([{ url }]) => url)).toEqual([metadataUrls[1], metadataUrls[1]]);
});
