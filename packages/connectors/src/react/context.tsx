/**
 * @file Optional React context for the connector ports.
 *
 * Every hook and component also takes its ports as props; the provider exists
 * so a host that mounts a whole connector screen binds them once. There is no
 * default copy and no default transport: a missing port is a named error, never
 * a silent fallback.
 */

import { createContext, useContext, type ReactNode } from 'react';
import type { ConnectorCatalogPort, ConnectorInstaller, ConnectorsCopy } from '../ports/index.js';
import type { ConnectorsKit } from './kit.js';

/** Everything the React surface needs from the host. */
export interface ConnectorUiPorts {
  readonly catalog: ConnectorCatalogPort;
  readonly installer: ConnectorInstaller;
  readonly copy: ConnectorsCopy;
  /** Needed by `ConnectorsPage` unless it gets its own `kit` prop. */
  readonly kit?: ConnectorsKit | undefined;
}

const ConnectorUiContext = createContext<ConnectorUiPorts | null>(null);

export function ConnectorUiProvider({ ports, children }: { ports: ConnectorUiPorts; children: ReactNode }) {
  return <ConnectorUiContext.Provider value={ports}>{children}</ConnectorUiContext.Provider>;
}

/** The ports, or `null` outside a provider; hooks use this so `useContext` is always called. */
export function useOptionalConnectorUiPorts(): ConnectorUiPorts | null {
  return useContext(ConnectorUiContext);
}

/**
 * @throws {Error} When no provider is mounted.
 * @complexity O(1).
 */
export function useConnectorUiPorts(): ConnectorUiPorts {
  const ports = useOptionalConnectorUiPorts();
  if (ports === null) {
    throw new Error('Connectors UI: no ConnectorUiProvider above this component and no ports prop supplied.');
  }
  return ports;
}
