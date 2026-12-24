/** `ConnectorInstaller` over `@jini-ai/mcp`'s hosted federation store and OAuth sign-in. */
export { createMcpFederationInstaller } from './installer.js';
export type { McpFederationInstallerDeps } from './installer.js';
export type { DiscoverResourceMetadata } from './auth-probe.js';
export { createHostedConnectorStore } from './store.js';
export type { ConnectorAuthMode, ConnectorStore, ConnectorStoreCreate, ConnectorStoreRow, HostedConnectorStoreDeps, LocalConnectorLaunch } from './store.js';
export type { CheckConnectorConnection } from './connection-check.js';
