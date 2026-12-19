import { describe, expect, it } from 'vitest';
import type { ConnectorInstaller, ConnectorListing, ConnectorsCopy } from '../index.js';

const listing: ConnectorListing = {
  id: 'com.acme/docs',
  name: 'com.acme/docs',
  publisher: 'com.acme',
  title: 'Docs',
  description: '',
  version: '1.0.0',
  transport: 'remote',
  remoteUrl: 'https://mcp.example/sse',
  auth: 'oauth',
  requiredHeaders: [],
  verifiedPublisher: true,
  source: 'registry',
};

const copy: ConnectorsCopy = {
  pageTitle: 'Connectors',
  settingsLink: '/settings',
  settingsLabel: 'Settings',
  searchPlaceholder: 'Search',
  showCommunityLabel: 'Show community',
  pasteUrlLabel: 'Paste a URL',
  urlPlaceholder: 'https://mcp.example',
  connectAction: 'Connect',
  connectingAction: 'Connecting',
  connectedStatus: 'Connected',
  needsAuthStatus: 'Needs sign-in',
  disconnectAction: 'Disconnect',
  verifiedBadge: 'Verified',
  communityBadge: 'Community',
  emptyState: 'Empty',
  loadingState: 'Loading',
  errorState: 'Error',
  invalidUrl: 'Invalid URL',
};

describe('connector ports', () => {
  it('is implementable by a host with no Jini internals', async () => {
    const calls: string[] = [];
    const installer: ConnectorInstaller = {
      async connect(request) {
        calls.push('listing' in request ? request.listing.id : request.url);
        return 'url' in request
          ? { status: 'connected', serverId: 'url-server' }
          : { status: 'needs_auth', serverId: 'docs-server', authUrl: 'https://auth.example/start' };
      },
      async list() {
        return [{ id: 'docs-server', title: 'Docs', transport: 'remote', url: 'https://mcp.example/sse', auth: 'oauth', status: 'connected' }];
      },
      async disconnect(id) {
        calls.push(`disconnect:${id}`);
      },
    };

    expect(await installer.connect({ listing })).toEqual({ status: 'needs_auth', serverId: 'docs-server', authUrl: 'https://auth.example/start' });
    expect(await installer.connect({ url: 'https://mcp.example/sse' })).toEqual({ status: 'connected', serverId: 'url-server' });
    expect((await installer.list())[0]?.status).toBe('connected');
    await installer.disconnect('docs-server');
    expect(calls).toEqual(['com.acme/docs', 'https://mcp.example/sse', 'disconnect:docs-server']);
  });

  it('accepts host-supplied copy as the whole string surface', () => {
    expect(copy.pageTitle).toBe('Connectors');
  });
});
