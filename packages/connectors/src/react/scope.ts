/** @file Binds a host's scope id to the installer port, so every call the page makes carries it. */

import type { ConnectorInstaller } from '../ports/index.js';

/**
 * @returns The same installer when there is no scope; otherwise one that passes it on each call.
 * @complexity O(1).
 */
export function withScope(installer: ConnectorInstaller, scopeId: string | undefined): ConnectorInstaller {
  if (scopeId === undefined) return installer;
  const scope = { scopeId };
  return {
    connect: (request) => installer.connect(request, scope),
    list: () => installer.list(scope),
    disconnect: (id) => installer.disconnect(id, scope),
    ...(installer.setEnabled === undefined ? {} : {
      setEnabled: async (id: string, enabled: boolean) => installer.setEnabled?.(id, enabled, scope),
    }),
    ...(installer.check === undefined ? {} : { check: async (id: string) => installer.check?.(id, scope) }),
  };
}
