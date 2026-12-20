import type { ConnectorInstaller, ConnectorListing, ConnectorsCopy } from '../index.js';

export const listing: ConnectorListing = {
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

export const copy: ConnectorsCopy = {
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

// This fixture is checked by the package's TypeScript build.
export const installer: ConnectorInstaller = {
  async connect(request) {
    return 'url' in request
      ? { status: 'connected', serverId: 'url-server' }
      : { status: 'needs_auth', serverId: 'docs-server', authUrl: 'https://auth.example/start' };
  },
  async list() {
    return [{ id: 'docs-server', title: 'Docs', transport: 'remote', url: 'https://mcp.example/sse', auth: 'oauth', status: 'connected' }];
  },
  async disconnect() {},
};
