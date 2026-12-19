import { vi } from 'vitest';
import type {
  ConnectResult,
  ConnectorCatalogPort,
  ConnectorInstaller,
  ConnectorListing,
  ConnectorsCopy,
  InstalledConnector,
} from '../../ports/index.js';

export const copy: ConnectorsCopy = {
  pageTitle: 'Connectors',
  settingsLink: '/admin/settings',
  settingsLabel: 'Settings',
  searchPlaceholder: 'Search connectors',
  showCommunityLabel: 'Show community connectors',
  pasteUrlLabel: 'Paste a connector URL',
  urlPlaceholder: 'https://mcp.example/sse',
  connectAction: 'Connect',
  connectingAction: 'Connecting…',
  connectedStatus: 'Connected',
  needsAuthStatus: 'Needs sign-in',
  disconnectAction: 'Disconnect',
  verifiedBadge: 'Verified',
  communityBadge: 'Community',
  emptyState: 'No connectors found',
  loadingState: 'Loading connectors',
  errorState: 'Connectors could not be loaded',
  invalidUrl: 'That URL is not a valid https connector URL',
};

export function listing(overrides: Partial<ConnectorListing> = {}): ConnectorListing {
  return {
    id: 'com.acme/docs',
    name: 'com.acme/docs',
    publisher: 'com.acme',
    title: 'Docs',
    description: 'Search the docs',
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

export function fakeCatalog(overrides: Partial<ConnectorCatalogPort> = {}): ConnectorCatalogPort {
  return {
    list: vi.fn(async () => ({ listings: [listing()], nextCursor: null, dropped: 0, stale: false })),
    find: vi.fn(async ({ id }: { id: string }) => (id === 'com.acme/docs' ? listing() : undefined)),
    ...overrides,
  };
}

export function fakeInstaller(overrides: Partial<ConnectorInstaller> = {}): ConnectorInstaller {
  return {
    connect: vi.fn(async (): Promise<ConnectResult> => ({ status: 'connected', serverId: 'docs-server' })),
    list: vi.fn(async (): Promise<InstalledConnector[]> => []),
    disconnect: vi.fn(async () => undefined),
    ...overrides,
  };
}
