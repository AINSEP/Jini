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

describe('connect_connector handler', () => {
  it('resolves a listing id and installs it', async () => {
    const installer = fakeInstaller();
    const result = await connectConnectorHandler({ catalog: fakeCatalog(), installer })(context({ id: 'com.acme/docs' }));
    expect(installer.connect).toHaveBeenCalledWith({ listing: listing() });
    expect(result).toEqual({ status: 'needs_auth', serverId: 'docs-server', authUrl: 'https://auth.example/start' });
  });

  it('omits authUrl when the result has none', async () => {
    const installer = fakeInstaller({ connect: vi.fn(async () => ({ status: 'connected' as const, serverId: 'docs-server' })) });
    expect(await connectConnectorHandler({ catalog: fakeCatalog(), installer })(context({ id: 'com.acme/docs' }))).toEqual({
      status: 'connected',
      serverId: 'docs-server',
    });
  });

  it('installs a URL directly', async () => {
    const installer = fakeInstaller();
    await connectConnectorHandler({ catalog: fakeCatalog(), installer })(context({ url: 'https://mcp.example/sse' }));
    expect(installer.connect).toHaveBeenCalledWith({ url: 'https://mcp.example/sse' });
  });

  it('throws a typed not-found for an unknown id', async () => {
    const error = await connectConnectorHandler({ catalog: fakeCatalog(), installer: fakeInstaller() })(context({ id: 'nope' })).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ConnectorError);
    expect((error as ConnectorError).code).toBe('CONNECTOR_NOT_FOUND');
    expect((error as ConnectorError).message).toContain('nope');
  });

  it('requires exactly one of id or url', async () => {
    const handler = connectConnectorHandler({ catalog: fakeCatalog(), installer: fakeInstaller() });
    await expect(handler(context({}))).rejects.toBeInstanceOf(ToolInputError);
    await expect(handler(context({ id: 'com.acme/docs', url: 'https://mcp.example' }))).rejects.toBeInstanceOf(ToolInputError);
  });

  it('stops before installing when the run is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const installer = fakeInstaller();
    await expect(connectConnectorHandler({ catalog: fakeCatalog(), installer })(context({ id: 'com.acme/docs' }, controller.signal))).rejects.toThrow();
    expect(installer.connect).not.toHaveBeenCalled();
  });
});

describe('createConnectorToolHandlers', () => {
  it('returns both handlers keyed by tool id', () => {
    expect(Object.keys(createConnectorToolHandlers({ catalog: fakeCatalog(), installer: fakeInstaller() }))).toEqual([
      'find_connector',
      'connect_connector',
    ]);
  });
});

it('cancels a catalog lookup before dispatching the install', async () => {
  const controller = new AbortController();
  let finishLookup!: (item: ConnectorListing) => void;
  const lookup = new Promise<ConnectorListing>((resolve) => { finishLookup = resolve; });
  const catalog = fakeCatalog({ find: vi.fn(() => lookup) });
  const installer = fakeInstaller();
  const result = connectConnectorHandler({ catalog, installer })(context({ id: 'com.acme/docs' }, controller.signal));
  expect(catalog.find).toHaveBeenCalledWith({ id: 'com.acme/docs' });
  controller.abort();
  finishLookup(listing());
  await expect(result).rejects.toMatchObject({ code: 'CONNECTOR_INSTALL_CANCELLED' });
  expect(installer.connect).not.toHaveBeenCalled();
});
