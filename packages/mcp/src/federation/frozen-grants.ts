import { isDeepStrictEqual } from 'node:util';
/** Registry scopes for live roster connections and their most recent tool listings. */
import { createToolRegistrationScope, type ToolRegistry, type ToolRegistration } from '@jini-ai/core';
import type { ResolvedFederatedConnection } from './config.js';
import type { McpSessionPort, RemoteToolDescriptor, FederatedMcpConnectionConfig, FederatedConnectionOrigin } from './ports.js';
import type { FederatedAdmissionReport } from './trust.js';
import { buildFederatedMcpRegistrations, federateSession, type FederationDeps } from './registrations.js';

interface FrozenConnection {
  readonly session: McpSessionPort;
  config: FederatedMcpConnectionConfig;
  tools: readonly RemoteToolDescriptor[];
  readonly deps: FederationDeps;
  readonly buildRegistrations: typeof buildFederatedMcpRegistrations;
  readonly scope: ReturnType<typeof createToolRegistrationScope>;
  ids: ReadonlySet<string>;
  visible: boolean;
}
const connectionsByRegistry = new WeakMap<ToolRegistry, Map<string, FrozenConnection>>();

/** Read only the original connection listing for the exact admitted source identity.
 * Unavailable or replaced sources return null; querying never connects or lists remote tools.
 * @returns Detached advertised names, including tools not yet granted by the owner.
 * @complexity O(t) time/space for t names in the existing bounded listing; no I/O.
 */
export function readFrozenFederationToolNames(
  { registry, connectionId, origin }: { registry: ToolRegistry; connectionId: string; origin: FederatedConnectionOrigin },
  _options = {},
): readonly string[] | null {
  const frozen = connectionsByRegistry.get(registry)?.get(connectionId);
  const admittedOrigin = frozen?.config.origin;
  if (!frozen || !admittedOrigin || admittedOrigin.kind !== origin.kind) return null;
  if (origin.kind === 'roster' && admittedOrigin.kind === 'roster' && origin.admissionRevision !== admittedOrigin.admissionRevision) return null;
  return frozen.tools.map(tool => tool.name);
}

/** Register one roster source in the existing core revocation scope and retain its first listing.
 * @returns Registered tool ids; remote snapshots stay private to this registry's lifetime.
 * @throws Core scope/collision errors before publishing a partial replacement.
 * @complexity O(t) snapshot and registration work for t originally listed tools; no I/O.
 */
export function registerFrozenFederationConnection(
  { registry, session, config, tools, deps, registrations }: { registry: ToolRegistry; session: McpSessionPort; config: FederatedMcpConnectionConfig; tools: readonly RemoteToolDescriptor[]; deps: FederationDeps; registrations: readonly ToolRegistration[] },
  { buildRegistrations = buildFederatedMcpRegistrations }: { buildRegistrations?: typeof buildFederatedMcpRegistrations } = {},
): string[] {
  const scope = createToolRegistrationScope({ registry });
  scope.replace({ registrations });
  const connections = connectionsByRegistry.get(registry) ?? new Map<string, FrozenConnection>();
  connectionsByRegistry.set(registry, connections);
  const ids = registrations.map(registration => registration.descriptor.id);
  connections.set(config.connectionId, { scope, session, deps, buildRegistrations, config: structuredClone(config), tools: structuredClone(tools), ids: new Set(ids), visible: true });
  return ids;
}

/** Hide a removed/off/changed source, revoking already-held handler closures too. O(t) removals. */
function hideConnection({ frozen }: { frozen: FrozenConnection }, _options = {}): void {
  if (!frozen.visible) return;
  frozen.scope.replace({ registrations: [] });
  frozen.visible = false;
}

/** Revalidate the live listing, keeping the current registry generation if listing fails. */
async function refreshConnection({ registry, frozen, current }: {
  registry: ToolRegistry; frozen: FrozenConnection; current: ResolvedFederatedConnection;
}): Promise<FederatedAdmissionReport | null> {
  const config = { ...current.config, ...(frozen.config.sourceHost === undefined ? {} : { sourceHost: frozen.config.sourceHost }) };
  const nativeToolIds = new Set(registry.list({}).map(tool => tool.id).filter(id => !frozen.ids.has(id)));
  const { registrations, report, frozenTools } = await federateSession({
    config, session: frozen.session, deps: frozen.deps, nativeToolIds, buildRegistrations: frozen.buildRegistrations,
  });
  if (frozen.visible && isDeepStrictEqual(config, frozen.config) && isDeepStrictEqual(frozenTools, frozen.tools)) return null;
  frozen.scope.replace({ registrations });
  frozen.tools = frozenTools;
  frozen.ids = new Set(registrations.map(registration => registration.descriptor.id));
  frozen.config = structuredClone(config);
  frozen.visible = true;
  return report;
}

async function refreshVisibleConnection({ registry, frozen, current }: {
  registry: ToolRegistry; frozen: FrozenConnection; current: ResolvedFederatedConnection;
}) {
  // A listing error must not prevent refreshing another roster connection.
  const report = await refreshConnection({ registry, frozen, current }).catch(() => null);
  return report ? [{ connectionId: current.config.connectionId, report, isPreset: false }] : [];
}

/** Update existing sources and release replaced sessions before their new identity connects. */
export async function refreshFrozenFederationGrants(
  { registry, connections }: { registry: ToolRegistry; connections: readonly ResolvedFederatedConnection[] },
  _options = {},
) {
  const currentById = new Map(connections.map(connection => [connection.config.connectionId, connection]));
  const reports = [];
  const removedConnectionIds: string[] = [];
  const replaceConnectionIds: string[] = [];
  const closeFailures: { connectionId: string; error: unknown }[] = [];
  const active = connectionsByRegistry.get(registry);
  for (const [connectionId, frozen] of active ?? []) {
    const current = currentById.get(connectionId);
    if (!current) {
      // A removed or disabled source must not keep its session: a local server is a running
      // process holding its credentials. Dropping the snapshot makes a re-added one connect anew.
      removedConnectionIds.push(connectionId);
      hideConnection({ frozen });
      active?.delete(connectionId);
      // A failed close must not stop the other connections; its error goes to the caller.
      await frozen.session.close({}).catch((error: unknown) => closeFailures.push({ connectionId, error }));
      continue;
    }
    if (!isDeepStrictEqual(current.config.origin, frozen.config.origin)) {
      // Revoke old handlers before opening a replacement endpoint.
      hideConnection({ frozen });
      active?.delete(connectionId);
      replaceConnectionIds.push(connectionId);
      await frozen.session.close({}).catch((error: unknown) => closeFailures.push({ connectionId, error }));
    } else {
      reports.push(...await refreshVisibleConnection({ registry, frozen, current }));
    }
  }
  return { reports, removedConnectionIds, replaceConnectionIds, closeFailures };
}
