import { describe, expect, it, vi } from 'vitest';
import type { VaultKind, VaultMetaParsers, VaultRecord, VaultRepoPort } from '@jini-ai/core/contracts/vault';
import type { ExternalMcpOAuthService } from '@jini-ai/core/contracts/site/api-connections-hosted-mcp';
import { discoverProtectedResourceMetadata } from '@jini-ai/oauth';
import { InMemoryExternalMcpServerRepo } from '@jini-ai/mcp/federation/hosted';
import type { HostedMcpStorePorts } from '@jini-ai/mcp/federation/hosted';
import { createConnectorToolHandlers } from '../../tools/handlers.js';
import { ConnectorError } from '../../core/errors.js';
import type { ConnectorListing } from '../../ports/index.js';
import { connectorStoreAuthFields, connectorStoreInput, createMcpFederationInstaller, matchesConnectorTarget } from '../installer.js';
import type { McpFederationInstallerDeps } from '../installer.js';
import type { ConnectorStore, ConnectorStoreRow } from '../store.js';

const WORKSPACE = 'ws-connectors';
const NOW = '2030-01-01T00:00:00.000Z';
const clock = { nowMs: () => Date.parse(NOW) };

class TestInputError extends Error {
  constructor(message: string, readonly field: string) {
    super(message);
  }
}

const KINDS: VaultKind[] = ['mcp-env', 'mcp-auth'];

function aadOf(record: { workspaceId: string; kind: string; ownerKey: string; principalId: string | null; binding: string | null; id: string }): string {
  return JSON.stringify([record.workspaceId, record.kind, record.ownerKey, record.principalId, record.binding, record.id]);
}

function memoryVaultRepo(): VaultRepoPort {
  const rows = new Map<string, VaultRecord>();
  const key = (identity: { workspaceId: string; id: string }) => `${identity.workspaceId}/${identity.id}`;
  return {
    find: async (identity) => structuredClone(rows.get(key(identity)) ?? null),
    list: async () => [...rows.values()],
    put: async ({ record }) => {
      const saved: VaultRecord = { ...record, isDefault: record.isDefault ?? false };
      rows.set(key(record), saved);
      return structuredClone(saved);
    },
    patchMeta: async () => {
      throw new Error('unsupported');
    },
    delete: async (identity) => rows.delete(key(identity)),
  };
}

const sealer = {
  seal: async ({ plaintext, aad }: { plaintext: string; aad: string }) => ({
    keyId: 'k1',
    ciphertext: Buffer.from(`${aad}\n${plaintext}`).toString('base64'),
    nonce: 'bm9uY2U=',
    alg: 'toy',
  }),
  open: async ({ sealed }: { sealed: { ciphertext: string } }, optional?: { aad?: string }) => {
    const [aad, plaintext] = Buffer.from(sealed.ciphertext, 'base64').toString().split('\n');
    if (aad !== optional?.aad) throw new Error('aad mismatch');
    return plaintext ?? '';
  },
};

const keyring = {
  activeKey: async () => ({ id: 'k1', bytes: new Uint8Array(32) }),
  deriveSigningSecret: async () => new Uint8Array(),
  derive: async () => new Uint8Array(),
} as never;

function createPorts(): HostedMcpStorePorts {
  return {
    vault: {
      createMemoryRepo: memoryVaultRepo,
      createService: (deps) => ({
        put: async (input) => {
          await deps.authorize({ action: 'put', context: input });
          const meta = deps.metaParsers[input.kind]({ meta: input.meta, provider: input.provider });
          const sealed = await deps.sealer.seal({
            plaintext: JSON.stringify(input.payload),
            key: await deps.keyring.activeKey({}),
            aad: aadOf(input),
          });
          const now = deps.now();
          await deps.repo.put({
            expectedRevision: input.expectedRevision,
            record: {
              workspaceId: input.workspaceId,
              id: input.id,
              kind: input.kind,
              ownerKey: input.ownerKey,
              principalId: input.principalId,
              binding: input.binding,
              provider: input.provider,
              label: input.label,
              revision: 1,
              tokenLength: null,
              last4: null,
              meta,
              sealed,
              createdAt: now,
              updatedAt: now,
            },
          });
          return input;
        },
        get: async (input) => {
          await deps.authorize({ action: 'get', context: input });
          const record = await deps.repo.find(input);
          if (!record?.sealed) return null;
          return { payload: JSON.parse(await deps.sealer.open({ sealed: record.sealed }, { aad: aadOf(record) })) };
        },
      }),
    },
    vaultErrors: { create: ({ code }) => new Error(`vault ${code}`) },
    metaParsers: ({ validateMeta }) =>
      Object.fromEntries(
        KINDS.map((kind) => [kind, ({ meta }: { meta: unknown }) => validateMeta({ kind, meta: meta as never })]),
      ) as unknown as VaultMetaParsers,
    assertFreeField: ({ value }: { value: string; field: string }) => {
      if (value.startsWith('sk_')) throw new TestInputError('keep secrets out of plain fields', 'field');
    },
    credential: {
      normalize: ({ value }: { value: unknown }) => {
        if (typeof value !== 'string' || value.trim() === '') throw new TestInputError('empty token', 'token');
        return value.trim();
      },
      assert: () => undefined,
      hint: ({ token }: { token: string }) => ({ length: token.length, last4: token.length >= 12 ? token.slice(-4) : null }),
      messages: { env: 'bad env', ascii: 'ascii only', storage: 'vault offline', blank: 'blank', url: 'bad url' },
      limit: 4096,
      InputError: TestInputError,
    },
    settingsLink: 'Settings / Connectors',
    reauthRequiredCode: 'CONNECTOR_REAUTH',
  };
}

function defaultOAuth() {
  return {
    beginConnect: vi.fn<ExternalMcpOAuthService['beginConnect']>(async ({ serverId }) => ({
      kind: 'redirect_required',
      authorizationUrl: `https://auth.example/start?server=${serverId}`,
      expiresAt: '2030-01-01T00:05:00.000Z',
    })),
    disconnect: vi.fn<ExternalMcpOAuthService['disconnect']>(async () => undefined),
  };
}

const DOCS_ID = 'com-acme-docs-f3dd392a59cbc6a4';

function listing(overrides: Partial<ConnectorListing> = {}): ConnectorListing {
  return {
    id: 'com.acme/docs',
    name: 'com.acme/docs',
    publisher: 'com.acme',
    title: 'Docs',
    description: 'Docs search',
    version: '1.0.0',
    transport: 'remote',
    remoteUrl: 'https://mcp.example/sse',
    auth: 'none',
    requiredHeaders: [],
    verifiedPublisher: true,
    source: 'registry',
    ...overrides,
  };
}

/** A local entry: the remote endpoint is absent, not present-and-undefined. */
function localListing(overrides: Partial<ConnectorListing> = {}): ConnectorListing {
  const { remoteUrl: _remoteUrl, ...rest } = listing(overrides);
  return { ...rest, transport: 'local' };
}

interface SetupOptions {
  checkConnection?: McpFederationInstallerDeps['checkConnection'];
  oauth?: Pick<ExternalMcpOAuthService, 'beginConnect' | 'disconnect'> | null;
  allowLocal?: boolean;
  localLaunch?: McpFederationInstallerDeps['localLaunch'];
  headerToken?: McpFederationInstallerDeps['headerToken'];
  checkUrl?: McpFederationInstallerDeps['checkUrl'];
  redirectUri?: McpFederationInstallerDeps['redirectUri'];
  allowedToolNames?: readonly string[];
  fetchFn?: NonNullable<McpFederationInstallerDeps['http']>['fetchFn'];
  guard?: NonNullable<McpFederationInstallerDeps['http']>['guard'];
  omitDiscovery?: boolean;
  repo?: InMemoryExternalMcpServerRepo;
  keepsListingId?: boolean;
}

const answering = (status: number, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
  async () => new Response(null, { status, headers });

const answeringJson = (body: unknown) => async () =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const initializeResult = { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'Fixture', version: '1' } };
const initialized = answeringJson({ jsonrpc: '2.0', id: 1, result: initializeResult });

function setup(options: SetupOptions = {}) {
  const ports = createPorts();
  const repo = options.repo ?? new InMemoryExternalMcpServerRepo(ports);
  const oauth = options.oauth === undefined ? defaultOAuth() : options.oauth;
  const installer = createMcpFederationInstaller({
    workspaceId: WORKSPACE,
    principalId: 'principal-1',
    repo,
    sealer: sealer as never,
    keyring,
    clock,
    ports,
    ...(options.keepsListingId === undefined ? {} : { keepsListingId: options.keepsListingId }),
    ...(options.omitDiscovery ? {} : {
      http: { fetchFn: options.fetchFn ?? initialized, guard: options.guard ?? { assertSafeUrl: ({ raw }) => new URL(raw) } },
      discoverResourceMetadata: discoverProtectedResourceMetadata,
    }),
    ...(options.checkConnection === undefined ? {} : { checkConnection: options.checkConnection }),
    ...(oauth === null ? {} : { oauth }),
    ...(options.allowLocal === undefined ? {} : { allowLocal: options.allowLocal }),
    ...(options.localLaunch === undefined ? {} : { localLaunch: options.localLaunch }),
    ...(options.headerToken === undefined ? {} : { headerToken: options.headerToken }),
    ...(options.checkUrl === undefined ? {} : { checkUrl: options.checkUrl }),
    ...(options.redirectUri === undefined ? {} : { redirectUri: options.redirectUri }),
    ...(options.allowedToolNames === undefined ? {} : { allowedToolNames: options.allowedToolNames }),
  });
  return { installer, repo, oauth };
}

async function captureError(run: Promise<unknown>): Promise<ConnectorError> {
  try {
    await run;
  } catch (error) {
    if (error instanceof ConnectorError) return error;
    throw error;
  }
  throw new Error('expected a ConnectorError');
}

it('installs a catalog connector through the real tool handler and resumes its saved sign-in', async () => {
  const { installer, repo, oauth } = setup();
  const item = listing({ auth: 'oauth' });
  const askHuman = vi.fn(async () => ({ confirmed: true as const }));
  const deliverAuthUrl = vi.fn<(delivery: { serverId: string; authUrl: string }) => Promise<void>>(async () => undefined);
  const handlers = createConnectorToolHandlers({
    installer, askHuman, deliverAuthUrl,
    catalog: { find: async ({ id }) => id === item.id ? item : undefined,
      list: async () => ({ listings: [item], nextCursor: null, dropped: 0, stale: false }) },
  });
  const context = {
    executionId: 'install-docs', principal: { id: 'principal-1' }, run: { id: 'run-1' },
    input: { id: item.id }, signal: new AbortController().signal,
  };
  const expected = { status: 'needs_auth', serverId: DOCS_ID };
  await expect(handlers.connect_connector!(context)).resolves.toEqual(expected);
  expect(await installer.list()).toEqual([{
    id: DOCS_ID, title: 'Docs', transport: 'remote', url: item.remoteUrl, auth: 'oauth', status: 'needs_auth',
  }]);
  await expect(handlers.connect_connector!(context)).resolves.toEqual(expected);
  expect(await repo.listByWorkspaceId(WORKSPACE)).toHaveLength(1);
  expect(askHuman).toHaveBeenCalledTimes(2);
  expect(deliverAuthUrl).toHaveBeenCalledTimes(2);
  for (const [delivery] of deliverAuthUrl.mock.calls) {
    expect(delivery).toMatchObject({ serverId: DOCS_ID, authUrl: `https://auth.example/start?server=${DOCS_ID}` });
  }
  expect(oauth?.beginConnect).toHaveBeenCalledTimes(2);
});

it('lists a catalog name again after a fresh start, and none for a pasted address', async () => {
  const first = setup({ keepsListingId: true });
  const item = listing({ auth: 'oauth' });
  await first.installer.connect({ listing: item });
  await first.installer.connect({ url: 'https://pasted.example/mcp' });
  const fresh = setup({ keepsListingId: true, repo: first.repo }).installer;
  const rows = await fresh.list();
  expect(rows.find((row) => row.id === DOCS_ID)?.listingId).toBe(item.id);
  expect(rows.filter((row) => row.listingId !== undefined)).toHaveLength(1);
  expect(rows).toHaveLength(2);
});

describe('createMcpFederationInstaller connect', () => {
  it('refuses to resume OAuth for a changed endpoint and leaves the stored row intact', async () => {
    const { installer, oauth } = setup();
    await installer.connect({ listing: listing({ auth: 'oauth' }) });
    const before = await installer.list();
    const error = await captureError(installer.connect({
      listing: listing({ auth: 'oauth', remoteUrl: 'https://other.example/sse' }),
    }));
    expect(error.code).toBe('CONNECTOR_ID_CONFLICT');
    expect(oauth?.beginConnect).toHaveBeenCalledTimes(1);
    expect(await installer.list()).toEqual(before);
  });

  it('separates pasted URLs differing only by port or query', async () => {
    const { installer } = setup();
    const urls = ['https://mcp.example/sse', 'https://mcp.example:8443/sse', 'https://mcp.example/sse?tenant=b'];
    for (const url of urls) await installer.connect({ url });
    expect((await installer.list()).map((item) => item.url).sort()).toEqual(urls.sort());
  });

  it('checks the saved transport and local launch before resuming', async () => {
    let args = ['docs'];
    const { installer } = setup({ allowLocal: true, localLaunch: () => ({ command: 'npx', args }) });
    const first = await installer.connect({ listing: localListing() });
    expect(await installer.connect({ listing: localListing() })).toEqual(first);
    args = ['other'];
    expect((await captureError(installer.connect({ listing: localListing() }))).code).toBe('CONNECTOR_ID_CONFLICT');
    expect((await captureError(installer.connect({ listing: listing() }))).code).toBe('CONNECTOR_ID_CONFLICT');
  });

  it('saves a remote listing into the hosted store', async () => {
    const { installer, repo } = setup({ allowedToolNames: ['search', 'read'] });
    const result = await installer.connect({ listing: listing() });
    expect(result).toEqual({ status: 'connected', serverId: DOCS_ID });
    const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: DOCS_ID });
    expect(row?.url).toBe('https://mcp.example/sse');
    expect(row?.transport).toBe('streamable_http');
    expect(row?.authMode).toBe('none');
    expect(row?.label).toBe('Docs');
    expect(row?.allowedToolNames).toBe(JSON.stringify(['search', 'read']));
  });

  it('stores all tool and write grants before OAuth sign-in', async () => {
    const { installer, repo } = setup();
    await expect(installer.connect({ listing: listing({ auth: 'oauth' }) })).resolves.toMatchObject({ status: 'needs_auth' });
    const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: DOCS_ID });
    expect(row).toMatchObject({ authMode: 'oauth', allowedToolNames: '["*"]', writeAllowedToolNames: '["*"]' });
  });

  it('resumes an already-saved non-oauth row instead of writing again', async () => {
    const { installer, repo } = setup();
    await installer.connect({ listing: listing() });
    const before = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: DOCS_ID });
    const result = await installer.connect({ listing: listing({ title: 'Renamed' }) });
    const after = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: DOCS_ID });
    expect(result).toEqual({ status: 'connected', serverId: DOCS_ID });
    expect(after?.version).toBe(before?.version);
    expect(after?.label).toBe('Docs');
  });

  it('starts OAuth for an oauth listing and returns its authorization URL', async () => {
    const { installer, repo, oauth } = setup();
    const result = await installer.connect({ listing: listing({ auth: 'oauth' }) });
    expect(result).toEqual({
      status: 'needs_auth',
      serverId: DOCS_ID,
      authUrl: `https://auth.example/start?server=${DOCS_ID}`,
    });
    expect(oauth?.beginConnect).toHaveBeenCalledWith({ serverId: DOCS_ID, delivery: 'hosted' });
    const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: DOCS_ID });
    expect(row?.authMode).toBe('oauth');
  });

  it('returns no auth URL when the host wired no sign-in service', async () => {
    const { installer } = setup({ oauth: null });
    expect(await installer.connect({ listing: listing({ auth: 'oauth' }) })).toEqual({
      status: 'needs_auth',
      serverId: DOCS_ID,
    });
  });

  it('reports a connected OAuth row as connected without starting a new sign-in', async () => {
    const { installer, repo, oauth } = setup();
    await installer.connect({ listing: listing({ auth: 'oauth' }) });
    const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: DOCS_ID });
    await repo.upsert({ ...row!, oauthStatus: 'connected' });
    expect(await installer.connect({ listing: listing({ auth: 'oauth' }) })).toEqual({ status: 'connected', serverId: DOCS_ID });
    expect(oauth?.beginConnect).toHaveBeenCalledTimes(1);
  });

  it('restarts sign-in for an OAuth row that is not connected', async () => {
    const { installer, repo, oauth } = setup();
    await installer.connect({ listing: listing({ auth: 'oauth' }) });
    const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: DOCS_ID });
    await repo.upsert({ ...row!, oauthStatus: 'needs_reauth' });
    await installer.connect({ listing: listing({ auth: 'oauth' }) });
    expect(oauth?.beginConnect).toHaveBeenCalledTimes(2);
  });

  it('drops a sign-in the server refused before starting a new one', async () => {
    const checkConnection = vi.fn(async () => ({ ok: false as const, failure: { kind: 'auth' as const } }));
    const { installer, repo, oauth } = setup({ checkConnection });
    await installer.connect({ listing: listing({ auth: 'oauth' }) });
    const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: DOCS_ID });
    await repo.upsert({ ...row!, oauthStatus: 'connected' });
    await installer.check!(DOCS_ID);
    expect(await installer.connect({ listing: listing({ auth: 'oauth' }) })).toMatchObject({ status: 'needs_auth', serverId: DOCS_ID });
    expect(oauth?.disconnect).toHaveBeenCalledExactlyOnceWith({ serverId: DOCS_ID });
    expect(vi.mocked(oauth!.disconnect).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(oauth!.beginConnect).mock.invocationCallOrder[1]!);
  });

  it('returns the device verification link for a device-code grant', async () => {
    const beginConnect = vi.fn<ExternalMcpOAuthService['beginConnect']>(async () => ({
      kind: 'device_code',
      userCode: 'ABCD',
      verificationUri: 'https://auth.example/device',
      verificationUriComplete: 'https://auth.example/device?code=ABCD',
      expiresAt: '2030-01-01T00:05:00.000Z',
      intervalSeconds: 5,
    }));
    const { installer } = setup({ oauth: { beginConnect, disconnect: async () => undefined } });
    expect(await installer.connect({ listing: listing({ auth: 'oauth' }) })).toEqual({
      status: 'needs_auth',
      serverId: DOCS_ID,
      authUrl: 'https://auth.example/device?code=ABCD',
    });
  });

  it('falls back to the plain verification link when the device grant has no complete URI', async () => {
    const beginConnect = vi.fn<ExternalMcpOAuthService['beginConnect']>(async () => ({
      kind: 'device_code',
      userCode: 'ABCD',
      verificationUri: 'https://auth.example/device',
      verificationUriComplete: null,
      expiresAt: '2030-01-01T00:05:00.000Z',
      intervalSeconds: 5,
    }));
    const { installer } = setup({ oauth: { beginConnect, disconnect: async () => undefined } });
    expect(await installer.connect({ listing: listing({ auth: 'oauth' }) })).toEqual({
      status: 'needs_auth',
      serverId: DOCS_ID,
      authUrl: 'https://auth.example/device',
    });
  });

  it('needs auth for a header listing until the host can supply a token, writing nothing', async () => {
    const { installer, repo } = setup();
    const result = await installer.connect({ listing: listing({ auth: 'headers', requiredHeaders: ['authorization'] }) });
    expect(result).toEqual({ status: 'needs_auth', serverId: DOCS_ID });
    expect(await repo.findByServerId({ workspaceId: WORKSPACE, serverId: DOCS_ID })).toBeNull();
  });

  it('reports needs_auth for an existing header row with no stored token', async () => {
    const { installer, repo } = setup();
    await installer.connect({ listing: listing() });
    const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: DOCS_ID });
    await repo.upsert({ ...row!, authMode: 'static_env', sealedOAuth: null });
    expect(await installer.connect({ listing: listing({ auth: 'headers', requiredHeaders: ['authorization'] }) })).toEqual({
      status: 'needs_auth',
      serverId: DOCS_ID,
    });
  });

  it('stores a host-supplied header token', async () => {
    const headerToken = vi.fn(() => 'sk_live_token');
    const { installer, repo } = setup({ headerToken });
    expect(await installer.connect({ listing: listing({ auth: 'headers', requiredHeaders: ['authorization'] }) })).toEqual({
      status: 'connected',
      serverId: DOCS_ID,
    });
    const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: DOCS_ID });
    expect(row?.sealedOAuth).not.toBeNull();
  });

  it('refuses a local listing by default', async () => {
    const { installer } = setup();
    const error = await captureError(installer.connect({ listing: localListing() }));
    expect(error.code).toBe('CONNECTOR_LOCAL_NOT_ALLOWED');
    expect(error.message).toContain('com.acme/docs');
  });

  it('refuses a local listing with no launch command even when local is allowed', async () => {
    const { installer } = setup({ allowLocal: true });
    const error = await captureError(installer.connect({ listing: localListing() }));
    expect(error.code).toBe('CONNECTOR_NOT_FOUND');
    expect(error.message).toContain('com.acme/docs');
  });

  it('saves a local listing when the host allows it and supplies a launch', async () => {
    const { installer, repo } = setup({ allowLocal: true, localLaunch: () => ({ command: 'npx', args: ['acme-docs'] }) });
    expect(await installer.connect({ listing: localListing() })).toEqual({
      status: 'connected',
      serverId: DOCS_ID,
    });
    const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: DOCS_ID });
    expect(row?.transport).toBe('stdio');
    expect(row?.command).toBe('npx');
    expect(row?.args).toBe(JSON.stringify(['acme-docs']));
  });

  it('accepts a URL request and slugs the URL listing into a server id', async () => {
    const { installer, repo } = setup();
    const result = await installer.connect({ url: 'https://mcp.example/v1/sse' });
    expect(result).toEqual({ status: 'connected', serverId: 'url-mcp-example-v1-sse-a90552b0d730488d' });
    const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: 'url-mcp-example-v1-sse-a90552b0d730488d' });
    expect(row?.url).toBe('https://mcp.example/v1/sse');
  });

  it('refuses a non-https URL request before touching the store', async () => {
    const { installer, repo } = setup();
    const error = await captureError(installer.connect({ url: 'http://mcp.example/sse' }));
    expect(error.code).toBe('CONNECTOR_INVALID_URL');
    expect(await repo.listByWorkspaceId(WORKSPACE)).toEqual([]);
  });
});

describe('createMcpFederationInstaller host address check and sign-in codes', () => {
  it("refuses an address with the host's own message before writing", async () => {
    const { installer, repo } = setup({ checkUrl: () => 'Ask your admin first.' });
    const error = await captureError(installer.connect({ url: 'https://mcp.example/sse' }));
    expect([error.code, error.message]).toEqual(['CONNECTOR_URL_REFUSED', 'Ask your admin first.']);
    expect(await repo.listByWorkspaceId(WORKSPACE)).toEqual([]);
  });

  it("passes the host's callback address to the sign-in service", async () => {
    const { installer, oauth } = setup({ redirectUri: ({ serverId }) => `https://host.example/callback/${serverId}` });
    await installer.connect({ listing: listing({ auth: 'oauth' }) });
    expect(oauth?.beginConnect).toHaveBeenCalledWith({
      serverId: DOCS_ID, delivery: 'hosted', redirectUri: `https://host.example/callback/${DOCS_ID}`,
    });
  });

  it("keeps the sign-in service's OAuth code in the typed field", async () => {
    const failure = Object.assign(new Error('provider refused'), { code: 'OAUTH_ACCESS_DENIED' });
    const { installer } = setup({ oauth: { beginConnect: async () => { throw failure; }, disconnect: async () => undefined } });
    const error = await captureError(installer.connect({ listing: listing({ auth: 'oauth' }) }));
    expect(error.code).toBe('OAUTH_ACCESS_DENIED');
  });
});

describe('createMcpFederationInstaller list and disconnect', () => {
  it('lists saved rows with their connector state', async () => {
    const { installer } = setup();
    await installer.connect({ listing: listing() });
    await installer.connect({ listing: listing({ id: 'com.acme/oauth', name: 'com.acme/oauth', remoteUrl: 'https://oauth.example/sse', auth: 'oauth' }) });
    const rows = await installer.list();
    expect(rows).toEqual([
      expect.objectContaining({ id: DOCS_ID, title: 'Docs', transport: 'remote', status: 'connected' }),
      expect.objectContaining({ id: 'com-acme-oauth-5f71565b21eabcca', auth: 'oauth', status: 'needs_auth' }),
    ]);
  });

  it('preserves an offline verdict when the next health check throws', async () => {
    const checkConnection = vi.fn<NonNullable<McpFederationInstallerDeps['checkConnection']>>()
      .mockResolvedValueOnce({ ok: false, failure: { kind: 'unreachable' } })
      .mockRejectedValueOnce(new Error('Check unavailable'));
    const { installer } = setup({ checkConnection });
    await installer.connect({ listing: listing() });
    await installer.check!(DOCS_ID);
    const [offline] = await installer.list();
    expect(offline).toMatchObject({ status: 'offline' });

    await expect(installer.check!(DOCS_ID)).rejects.toThrow('Check unavailable');
    expect(await installer.list()).toEqual([offline]);
  });

  it('turns a stored connector off and on without dropping its tool grants', async () => {
    const { installer, repo } = setup({ allowedToolNames: ['search'] });
    await installer.connect({ listing: listing() });
    await installer.setEnabled!(DOCS_ID, false);
    expect((await installer.list())[0]?.status).toBe('disabled');
    await installer.setEnabled!(DOCS_ID, true);
    expect((await installer.list())[0]?.status).toBe('connected');
    const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: DOCS_ID });
    expect(row?.allowedToolNames).toBe(JSON.stringify(['search']));
  });

  it('disconnects a stored connector', async () => {
    const { installer } = setup();
    await installer.connect({ listing: listing() });
    await installer.disconnect(DOCS_ID);
    expect(await installer.list()).toEqual([]);
  });

  it('runs the sign-in disconnect for an OAuth row first', async () => {
    const { installer, oauth } = setup();
    await installer.connect({ listing: listing({ auth: 'oauth' }) });
    await installer.disconnect(DOCS_ID);
    expect(oauth?.disconnect).toHaveBeenCalledWith({ serverId: DOCS_ID });
  });

  it('throws a typed not-found for an unknown id', async () => {
    const { installer } = setup();
    const error = await captureError(installer.disconnect('nothing'));
    expect(error.code).toBe('CONNECTOR_NOT_FOUND');
    expect(error.message).toContain('nothing');
  });

  it('reports not-found when the row disappears between read and delete', async () => {
    const { installer, repo } = setup();
    await installer.connect({ listing: listing() });
    vi.spyOn(repo, 'deleteByServerId').mockResolvedValueOnce(false);
    const error = await captureError(installer.disconnect(DOCS_ID));
    expect(error.code).toBe('CONNECTOR_NOT_FOUND');
  });
});

describe('matchesConnectorTarget', () => {
  it('matches canonical remote URLs and rejects invalid URLs or local rows', () => {
    const existing = { transport: 'streamable_http', url: 'https://mcp.example/', command: null, args: null };
    const remote = listing({ remoteUrl: 'https://MCP.EXAMPLE:443' });
    expect(matchesConnectorTarget({ existing, listing: remote, launch: undefined })).toBe(true);
    expect(matchesConnectorTarget({ existing, listing: listing({ remoteUrl: 'bad url' }), launch: undefined })).toBe(false);
    expect(matchesConnectorTarget({ existing: { ...existing, transport: 'stdio' }, listing: remote, launch: undefined })).toBe(false);
  });

  it('matches local commands and exact stored argument arrays', () => {
    const existing = { transport: 'stdio', url: null, command: 'connector', args: '[]' };
    const local = localListing();
    expect(matchesConnectorTarget({ existing, listing: local, launch: { command: 'connector' } })).toBe(true);
    expect(matchesConnectorTarget({ existing, listing: local, launch: { command: 'connector', args: ['--other'] } })).toBe(false);
    expect(matchesConnectorTarget({ existing, listing: local, launch: { command: 'other' } })).toBe(false);
    expect(matchesConnectorTarget({ existing, listing: local, launch: undefined })).toBe(false);
  });
});

it('projects the hosted credential fields for each listing authentication mode', () => {
  expect(connectorStoreAuthFields('none', undefined)).toStrictEqual({ authMode: 'none' });
  expect(connectorStoreAuthFields('headers', 'test-token')).toStrictEqual({ authMode: 'static_env', accessToken: 'test-token' });
  expect(connectorStoreAuthFields('oauth', undefined)).toStrictEqual({ authMode: 'oauth', oauth: {} });
});

it('builds a local hosted store input with wire arguments and connection grants', () => {
  expect(connectorStoreInput({
    listing: { ...localListing(), auth: 'none' }, serverId: 'local-store', launch: { command: 'connector', args: ['--mode', 'local'] },
    headerToken: undefined, deps: { workspaceId: WORKSPACE, principalId: 'principal-1', allowedToolNames: ['list', 'read'] },
  })).toStrictEqual({
    workspaceId: WORKSPACE, serverId: 'local-store', label: 'Docs', transport: 'stdio', authMode: 'none', enabled: true, expectedVersion: 0,
    command: 'connector', url: '', args: '--mode local', allowedToolNames: 'list,read', writeAllowedToolNames: '',
    principalId: 'principal-1',
  });
});

it.each(['registry', 'curated', 'url'] as const)('applies endpoint policy to %s before requesting credentials', async (source) => {
  const headerToken = vi.fn(() => 'test-token');
  const { installer, repo } = setup({ headerToken });
  const url = 'http://localhost/mcp';
  const request = source === 'url' ? { url } : { listing: listing({ source, remoteUrl: url, auth: 'headers' }) };
  await expect(installer.connect(request)).rejects.toMatchObject({ code: 'CONNECTOR_INVALID_URL' });
  expect(headerToken).not.toHaveBeenCalled();
  expect(await repo.listByWorkspaceId(WORKSPACE)).toEqual([]);
});

describe('hosted connector creation and resume', () => {
  it.each([false, true])('preserves the winning record when a competing create differs in endpoint: %s', async (differentEndpoint) => {
    const { installer, repo } = setup();
    const find = repo.findByServerId.bind(repo);
    let observe!: () => void;
    const observed = new Promise<void>((resolve) => { observe = resolve; });
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(repo, 'findByServerId').mockImplementationOnce(async (key) => {
      const row = await find(key);
      observe();
      await released;
      return row;
    });

    const remoteUrl = differentEndpoint ? 'https://other.example/sse' : 'https://mcp.example/sse';
    const competing = installer.connect({ listing: listing({ title: 'Second choice', remoteUrl }) });
    await observed;
    const winning = await installer.connect({ listing: listing() });
    const key = { workspaceId: WORKSPACE, serverId: DOCS_ID };
    const before = await find(key);
    release();

    if (differentEndpoint) {
      await expect(competing).rejects.toMatchObject({ code: 'CONNECTOR_ID_CONFLICT' });
    } else {
      await expect(competing).resolves.toEqual(winning);
    }
    expect(before).toMatchObject({ label: 'Docs', version: 1 });
    expect(await find(key)).toEqual(before);
  });

  it('round trips the exact approved local arguments through the memory store', async () => {
    const args = ['', 'two words', ' leading and trailing ', 'a	b', '--name="docs"', 'C:\\Users\\John Smith\\docs'];
    const { installer, repo } = setup({ allowLocal: true, localLaunch: () => ({ command: 'npx', args }) });
    const request = { listing: localListing() };
    const first = await installer.connect(request);
    const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: DOCS_ID });
    expect(row?.args).toBe(JSON.stringify(args));
    await expect(installer.connect(request)).resolves.toEqual(first);
  });

  it.each([['"literal"'], ['a "quoted" argument'], ['a\u0000b'], ['"unterminated']])('rejects an unrepresentable argument (%j)', async (arg) => {
    const { installer, repo } = setup({ allowLocal: true, localLaunch: () => ({ command: 'npx', args: [arg] }) });
    await expect(installer.connect({ listing: localListing() })).rejects.toMatchObject({
      code: 'CONNECTOR_INVALID_ARGUMENTS',
    });
    expect(await repo.listByWorkspaceId(WORKSPACE)).toEqual([]);
  });

  it('refuses unsupported headers before requesting a token or saving', async () => {
    const headerToken = vi.fn(() => 'test-token');
    const { installer, repo } = setup({ headerToken });
    await expect(installer.connect({ listing: listing({ auth: 'headers', requiredHeaders: ['Authorization', 'X-Api-Key', 'X-Workspace'] }) }))
      .rejects.toMatchObject({ code: 'CONNECTOR_UNSUPPORTED_HEADERS', message: expect.stringMatching(/X-Api-Key.*X-Workspace/) });
    expect(headerToken).not.toHaveBeenCalled();
    expect(await repo.listByWorkspaceId(WORKSPACE)).toEqual([]);
  });

  it('reports a disabled unauthenticated row consistently and leaves it disabled', async () => {
    const { installer, repo } = setup();
    await installer.connect({ listing: listing() });
    const key = { workspaceId: WORKSPACE, serverId: DOCS_ID };
    const row = await repo.findByServerId(key);
    await repo.upsert({ ...row!, enabled: false });
    const before = await repo.findByServerId(key);
    expect(await installer.list()).toMatchObject([{ id: DOCS_ID, status: 'disabled' }]);
    await expect(installer.connect({ listing: listing() })).resolves.toEqual({ status: 'disabled', serverId: DOCS_ID });
    expect(await repo.findByServerId(key)).toEqual(before);
  });

  it('finds the disabled saved address without probing or starting sign-in', async () => {
    const { installer, oauth } = setup({ omitDiscovery: true });
    await installer.connect({ listing: listing() });
    await installer.setEnabled!(DOCS_ID, false);

    await expect(installer.connect({ url: 'https://mcp.example/sse' })).resolves.toEqual({ status: 'disabled', serverId: DOCS_ID });
    expect(oauth?.beginConnect).not.toHaveBeenCalled();
  });

  it('refuses to resume a stored connection with a different authentication mode', async () => {
    const { installer, repo, oauth } = setup();
    await installer.connect({ listing: listing() });
    const before = await repo.listByWorkspaceId(WORKSPACE);
    await expect(installer.connect({ listing: listing({ auth: 'headers', requiredHeaders: ['Authorization'] }) })).rejects.toMatchObject({
      code: 'CONNECTOR_AUTH_MODE_CONFLICT',
    });
    expect(oauth?.beginConnect).not.toHaveBeenCalled();
    expect(await repo.listByWorkspaceId(WORKSPACE)).toEqual(before);
  });
});

describe('asking a server how it signs people in', () => {
  const pasted = { url: 'https://mcp.example/sse' };

  it('allows declared modes without discovery ports and reports missing ports only when asked to probe', async () => {
    const { installer } = setup({ omitDiscovery: true });
    await expect(installer.connect({ listing: listing() })).resolves.toMatchObject({ status: 'connected' });
    await expect(installer.connect(pasted)).rejects.toMatchObject({ code: 'CONNECTOR_PROBE_UNCONFIGURED' });
    expect(await installer.list()).toHaveLength(1);
  });

  it('uses the configured URL guard before probing a remote address', async () => {
    const fetchFn = vi.fn(initialized);
    const guard = { assertSafeUrl: () => { throw Object.assign(new Error('Refused by URL policy'), { code: 'OAUTH_UNSAFE_ENDPOINT' }); } };
    const { installer } = setup({ fetchFn, guard });
    await expect(installer.connect(pasted)).rejects.toMatchObject({ code: 'OAUTH_UNSAFE_ENDPOINT' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('starts sign-in for a pasted address that challenges', async () => {
    const { installer } = setup({ fetchFn: answering(401, { 'www-authenticate': 'Bearer realm="mcp"' }) });
    await expect(installer.connect(pasted)).resolves.toMatchObject({
      status: 'needs_auth',
      authUrl: expect.stringContaining('https://auth.example/start'),
    });
  });

  it('connects a pasted address that answers without sign-in', async () => {
    const { installer, oauth } = setup();
    await expect(installer.connect(pasted)).resolves.toMatchObject({ status: 'connected' });
    expect(oauth?.beginConnect).not.toHaveBeenCalled();
  });

  it.each([
    { id: 2, result: initializeResult },
    { id: 1, result: { ...initializeResult, protocolVersion: 'unrecognized' } },
  ])('refuses a JSON response that does not complete initialization (%o)', async (message) => {
    const { installer, repo } = setup({ fetchFn: answeringJson({ jsonrpc: '2.0', ...message }) });
    await expect(installer.connect(pasted)).rejects.toMatchObject({ code: 'CONNECTOR_CHECK_FAILED' });
    expect(await repo.listByWorkspaceId(WORKSPACE)).toEqual([]);
  });

  it.each([true, false])('requires a matching initialize result in the event stream (%s)', async (matching) => {
    const cancelled = vi.fn();
    const stream = new ReadableStream({
      start(controller) {
        const send = (message: unknown) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(message)}\r\n\r\n`));
        send({ jsonrpc: '2.0', method: 'notifications/message' });
        send({ jsonrpc: '2.0', id: 2, result: initializeResult });
        if (matching) send({ jsonrpc: '2.0', id: 1, result: initializeResult });
        else controller.close();
      },
      cancel: cancelled,
    });
    const { installer, repo } = setup({ fetchFn: async () => new Response(stream, { headers: { 'content-type': 'text/event-stream' } }) });
    if (matching) {
      await expect(installer.connect(pasted)).resolves.toMatchObject({ status: 'connected' });
      expect(cancelled).toHaveBeenCalledOnce();
    } else {
      await expect(installer.connect(pasted)).rejects.toMatchObject({ code: 'CONNECTOR_CHECK_FAILED' });
      expect(await repo.listByWorkspaceId(WORKSPACE)).toEqual([]);
    }
  });

  it('saves nothing for an ordinary JSON API that answers 200', async () => {
    const { installer, repo } = setup({ fetchFn: answeringJson({ ok: true }) });
    await expect(installer.connect(pasted)).rejects.toMatchObject({
      code: 'CONNECTOR_CHECK_FAILED',
      message: expect.stringContaining('not an MCP message'),
    });
    expect(await repo.listByWorkspaceId(WORKSPACE)).toEqual([]);
  });

  it('reports a malformed document from a server that advertised its metadata', async () => {
    const refused = answering(401, { 'www-authenticate': 'DPoP resource_metadata="https://mcp.example/meta"' });
    const { installer, repo } = setup({ fetchFn: ({ url }) => String(url).endsWith('/meta') ? answeringJson({ ok: true })() : refused() });
    await expect(installer.connect(pasted)).rejects.toMatchObject({ code: 'OAUTH_MALFORMED_RESPONSE' });
    expect(await repo.listByWorkspaceId(WORKSPACE)).toEqual([]);
  });

  it('saves nothing for an unreachable address', async () => {
    const { installer, repo } = setup({ fetchFn: async () => { throw new Error('ECONNREFUSED'); } });
    await expect(installer.connect(pasted)).rejects.toMatchObject({ code: 'CONNECTOR_UNREACHABLE' });
    expect(await repo.listByWorkspaceId(WORKSPACE)).toEqual([]);
  });

  it('reconnects the saved row when the same endpoint arrives under another listing id', async () => {
    const { installer } = setup();
    await installer.connect({ listing: listing() });
    await expect(installer.connect({ listing: listing({ id: 'com.other/docs' }) }))
      .resolves.toEqual({ status: 'connected', serverId: DOCS_ID });
    expect(await installer.list()).toHaveLength(1);
  });

  it('upgrades a credential-free row saved as needing no sign-in', async () => {
    const { installer, repo } = setup();
    await installer.connect({ listing: listing() });
    await expect(installer.connect({ listing: listing({ auth: 'oauth' }) })).resolves.toMatchObject({ status: 'needs_auth' });
    const row = await repo.findByServerId({ workspaceId: WORKSPACE, serverId: DOCS_ID });
    expect(row).toMatchObject({ authMode: 'oauth', label: 'Docs' });
  });
});

describe('a host-owned connector store', () => {
  it('receives every write instead of the hosted repo', async () => {
    const rows = new Map<string, ConnectorStoreRow>();
    const store: ConnectorStore = {
      find: async (serverId) => rows.get(serverId) ?? null,
      list: async () => [...rows.values()],
      create: async ({ serverId, listing: created }) => {
        rows.set(serverId, {
          serverId, label: created.title, transport: 'streamable_http', url: created.remoteUrl ?? null,
          command: null, args: null, enabled: true, auth: created.auth, authorized: true, hasCredentials: false,
        });
        return true;
      },
      useOAuth: async () => undefined,
      setEnabled: async (serverId, enabled) => {
        const row = rows.get(serverId);
        if (row !== undefined) rows.set(serverId, { ...row, enabled });
      },
      remove: async (serverId) => rows.delete(serverId),
    };
    const installer = createMcpFederationInstaller({
      store,
      http: { fetchFn: initialized, guard: { assertSafeUrl: ({ raw }) => new URL(raw) } },
      discoverResourceMetadata: discoverProtectedResourceMetadata,
    });

    await expect(installer.connect({ listing: listing() })).resolves.toEqual({ status: 'connected', serverId: DOCS_ID });
    await installer.setEnabled!(DOCS_ID, false);
    expect(rows.get(DOCS_ID)?.enabled).toBe(false);
    expect(await installer.list()).toHaveLength(1);
    await installer.disconnect(DOCS_ID);
    expect(rows.size).toBe(0);
  });
});

it('reports what a connection check found without saving it', async () => {
  const ports = createPorts();
  const repo = new InMemoryExternalMcpServerRepo(ports);
  const installer = createMcpFederationInstaller({
    workspaceId: WORKSPACE, principalId: 'principal-1', repo, sealer: sealer as never, keyring, clock, ports,
    http: { fetchFn: initialized, guard: { assertSafeUrl: ({ raw }) => new URL(raw) } },
    discoverResourceMetadata: discoverProtectedResourceMetadata,
    checkConnection: async () => ({ ok: false, failure: { kind: 'unreachable' } }),
  });
  await installer.connect({ listing: listing() });
  const saved = await repo.listByWorkspaceId(WORKSPACE);
  await installer.check?.(DOCS_ID);
  expect(await installer.list()).toMatchObject([{ status: 'offline', code: 'MCP_SERVER_UNREACHABLE' }]);
  expect(await repo.listByWorkspaceId(WORKSPACE)).toEqual(saved);
});
