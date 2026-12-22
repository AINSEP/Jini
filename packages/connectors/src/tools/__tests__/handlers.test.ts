import { describe, expect, it, vi } from 'vitest';
import { ToolInputError, type ToolExecutionContext } from '@jini-ai/core';
import { ConnectorError } from '../../core/errors.js';
import type { ConnectorCatalogPort, ConnectorInstaller, ConnectorListing } from '../../ports/index.js';
import { connectConnectorHandler, createConnectorToolHandlers, findConnectorHandler } from '../handlers.js';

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
    requiredHeaders: ['Authorization'],
    verifiedPublisher: true,
    source: 'registry',
    ...overrides,
  };
}

function context(input: unknown, signal: AbortSignal = new AbortController().signal): ToolExecutionContext {
  return { executionId: 'exec-1', principal: { id: 'principal-1' }, run: { id: 'run-1' }, input, signal };
}

function fakeCatalog(overrides: Partial<ConnectorCatalogPort> = {}): ConnectorCatalogPort {
  return {
    list: vi.fn(async () => ({ listings: [listing()], nextCursor: null, dropped: 0, stale: false })),
    find: vi.fn(async ({ id }: { id: string }) => (id === 'com.acme/docs' ? listing() : undefined)),
    ...overrides,
  };
}

function fakeInstaller(overrides: Partial<ConnectorInstaller> = {}): ConnectorInstaller {
  return {
    connect: vi.fn(async (request: { listing: ConnectorListing } | { url: string }) =>
      'url' in request
        ? { status: 'connected' as const, serverId: 'url-server' }
        : { status: 'needs_auth' as const, serverId: 'docs-server', authUrl: 'https://auth.example/start' }),
    list: vi.fn(async () => []),
    disconnect: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('find_connector handler', () => {
  it('searches with the default trust policy and projects safe views', async () => {
    const catalog = fakeCatalog();
    const result = await findConnectorHandler({ catalog, installer: fakeInstaller() })(context({ query: 'docs' }));
    expect(catalog.list).toHaveBeenCalledWith({ query: 'docs', includeCommunity: false });
    expect(result).toEqual({
      connectors: [
        {
          id: 'com.acme/docs',
          title: 'Docs',
          publisher: 'com.acme',
          description: 'Docs search',
          version: '1.0.0',
          transport: 'remote',
          url: 'https://mcp.example/sse',
          auth: 'none',
          requiredHeaders: ['Authorization'],
          verifiedPublisher: true,
          source: 'registry',
        },
      ],
    });
  });

  it('passes includeCommunity through and reports a stale page', async () => {
    const catalog = fakeCatalog({
      list: vi.fn(async () => ({ listings: [], nextCursor: null, dropped: 2, stale: true })),
    });
    const result = await findConnectorHandler({ catalog, installer: fakeInstaller() })(context({ query: 'x', includeCommunity: true }));
    expect(catalog.list).toHaveBeenCalledWith({ query: 'x', includeCommunity: true });
    expect(result).toEqual({ connectors: [], stale: true });
  });

  it('rejects a missing query', async () => {
    await expect(findConnectorHandler({ catalog: fakeCatalog(), installer: fakeInstaller() })(context({}))).rejects.toBeInstanceOf(ToolInputError);
  });
});

const approve = async () => ({ confirmed: true as const });

describe('connect_connector handler', () => {
  it('resolves a listing id and installs it', async () => {
    const installer = fakeInstaller();
    const result = await connectConnectorHandler({ catalog: fakeCatalog(), installer, askHuman: approve })(context({ id: 'com.acme/docs' }));
    expect(installer.connect).toHaveBeenCalledWith({ listing: listing() });
    expect(result).toEqual({ status: 'needs_auth', serverId: 'docs-server', authUrl: 'https://auth.example/start' });
  });

  it('omits authUrl when the result has none', async () => {
    const installer = fakeInstaller({ connect: vi.fn(async () => ({ status: 'connected' as const, serverId: 'docs-server' })) });
    expect(await connectConnectorHandler({ catalog: fakeCatalog(), installer, askHuman: approve })(context({ id: 'com.acme/docs' }))).toEqual({
      status: 'connected',
      serverId: 'docs-server',
    });
  });

  it('installs a URL directly', async () => {
    const installer = fakeInstaller();
    await connectConnectorHandler({ catalog: fakeCatalog(), installer, askHuman: approve })(context({ url: 'https://mcp.example/sse' }));
    expect(installer.connect).toHaveBeenCalledWith({ url: 'https://mcp.example/sse' });
  });

  it('throws a typed not-found for an unknown id', async () => {
    const error = await connectConnectorHandler({ catalog: fakeCatalog(), installer: fakeInstaller(), askHuman: approve })(context({ id: 'nope' })).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ConnectorError);
    expect((error as ConnectorError).code).toBe('CONNECTOR_NOT_FOUND');
    expect((error as ConnectorError).message).toContain('nope');
  });

  it('requires exactly one of id or url', async () => {
    const handler = connectConnectorHandler({ catalog: fakeCatalog(), installer: fakeInstaller(), askHuman: approve });
    await expect(handler(context({}))).rejects.toBeInstanceOf(ToolInputError);
    await expect(handler(context({ id: 'com.acme/docs', url: 'https://mcp.example' }))).rejects.toBeInstanceOf(ToolInputError);
  });

  it('stops before installing when the run is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const installer = fakeInstaller();
    await expect(connectConnectorHandler({ catalog: fakeCatalog(), installer, askHuman: approve })(context({ id: 'com.acme/docs' }, controller.signal))).rejects.toThrow();
    expect(installer.connect).not.toHaveBeenCalled();
  });
});

describe('createConnectorToolHandlers', () => {
  it('returns every handler keyed by tool id', () => {
    expect(Object.keys(createConnectorToolHandlers({ catalog: fakeCatalog(), installer: fakeInstaller() }))).toEqual([
      'find_connector',
      'connect_connector',
      'list_connectors',
    ]);
  });
});

it('cancels a catalog lookup before dispatching the install', async () => {
  const controller = new AbortController();
  let finishLookup!: (item: ConnectorListing) => void;
  const lookup = new Promise<ConnectorListing>((resolve) => { finishLookup = resolve; });
  const catalog = fakeCatalog({ find: vi.fn(() => lookup) });
  const installer = fakeInstaller();
  const result = connectConnectorHandler({ catalog, installer, askHuman: approve })(context({ id: 'com.acme/docs' }, controller.signal));
  expect(catalog.find).toHaveBeenCalledWith({ id: 'com.acme/docs' });
  controller.abort();
  finishLookup(listing());
  await expect(result).rejects.toMatchObject({ code: 'CONNECTOR_INSTALL_CANCELLED' });
  expect(installer.connect).not.toHaveBeenCalled();
});

describe('connector approval binding', () => {
  it.each([
    { publisher: 'other.publisher' },
    { remoteUrl: 'https://other.example/mcp' },
    { verifiedPublisher: false },
    { auth: 'oauth' as const },
  ])('refuses changes to approved target fields (%j)', async (change) => {
    const row = listing();
    const catalog = fakeCatalog({ find: vi.fn(async () => row) });
    const installer = fakeInstaller();
    const askHuman = vi.fn(async () => {
      Object.assign(row, change);
      return { confirmed: true as const };
    });
    const deps = { catalog, installer, askHuman };
    await expect(connectConnectorHandler(deps)(context({ id: row.id }))).rejects.toMatchObject({
      code: 'CONNECTOR_APPROVAL_STALE',
    });
    expect(askHuman).toHaveBeenCalledOnce();
    expect(installer.connect).not.toHaveBeenCalled();
  });

  it('does not disclose endpoint parameters in discovery', async () => {
    const remoteUrl = 'https://mcp.example/sse?token=fixture-secret#private-fragment';
    const catalog = fakeCatalog({
      list: async () => ({ listings: [listing({ remoteUrl })], nextCursor: null, dropped: 0, stale: false }),
    });
    const result = await findConnectorHandler({ catalog, installer: fakeInstaller() })(context({ query: 'docs' }));
    expect(result).toMatchObject({ connectors: [{ url: 'https://mcp.example/sse' }] });
    expect(JSON.stringify(result)).not.toMatch(/fixture-secret|private-fragment/);
  });
});

it('installs directly when the host supplies no confirmation policy', async () => {
  const installer = fakeInstaller();
  const handler = connectConnectorHandler({ catalog: fakeCatalog(), installer });
  await expect(handler(context({ id: 'com.acme/docs' }))).resolves.toEqual({
    status: 'needs_auth', serverId: 'docs-server', authUrl: 'https://auth.example/start',
  });
  expect(installer.connect).toHaveBeenCalledExactlyOnceWith({ listing: listing() });
});

it('keeps sign-in parameters out of tool results', async () => {
  const installer = fakeInstaller({
    connect: async () => ({ status: 'needs_auth', serverId: 'docs-server', authUrl: 'https://auth.example/start?state=fixture-secret' }),
  });
  const deliverAuthUrl = vi.fn(async () => undefined);
  const handler = connectConnectorHandler({ catalog: fakeCatalog(), installer, askHuman: approve, deliverAuthUrl });
  expect(await handler(context({ id: 'com.acme/docs' }))).toEqual({ status: 'needs_auth', serverId: 'docs-server' });
  expect(deliverAuthUrl).toHaveBeenCalledWith(expect.objectContaining({
    serverId: 'docs-server', authUrl: 'https://auth.example/start?state=fixture-secret',
  }), {});
});

it('requires renewed approval when the listing is removed', async () => {
  const find = vi.fn<ConnectorCatalogPort['find']>().mockResolvedValueOnce(listing()).mockResolvedValueOnce(undefined);
  const installer = fakeInstaller();
  const handler = connectConnectorHandler({ catalog: fakeCatalog({ find }), installer, askHuman: approve });
  await expect(handler(context({ id: 'com.acme/docs' }))).rejects.toMatchObject({ code: 'CONNECTOR_APPROVAL_STALE' });
  expect(installer.connect).not.toHaveBeenCalled();
});

it('does not install when the human declines', async () => {
  const installer = fakeInstaller();
  const askHuman = async () => ({ confirmed: false as const, reason: 'declined' as const });
  const handler = connectConnectorHandler({ catalog: fakeCatalog(), installer, askHuman });
  await expect(handler(context({ id: 'com.acme/docs' }))).rejects.toMatchObject({ code: 'CONNECTOR_APPROVAL_DECLINED' });
  expect(installer.connect).not.toHaveBeenCalled();
});
