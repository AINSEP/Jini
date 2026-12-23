import type { UUID } from "@jini-ai/core/primitives";
import type { LegacyToolAuthorizeFn as AuthorizeFn } from "@jini-ai/core";
import type { ResolvedAgentPluginForConnect } from "./installed-plugin.js";
import type { AgentPluginLayout } from "@jini-ai/core/contracts/headless/plugin-host";
import type { ConnectDeps } from "./contracts.js";
import type { AgentPluginMcpProjectionPorts } from "./ports.js";
import type { AgentPluginMcpPort, AgentPluginOAuthPort, AgentPluginApiConnectionsPort, PluginCredentialsPort, AgentPluginSignInPort, AgentPluginMcpContext } from "../site/service-ports.js";

/** Consumer-owned services; composition binds persistence, secret custody and sign-in providers.
 * OAuth remains optional so token-only declarations work without an OAuth service. */
export interface AgentPluginConnectHostDeps<Connection> {
  readonly ownerPrincipalId?: Promise<string>;
  /** Fresh activation owner; injected so OFF-plugin refusal needs no filesystem in unit tests. */
  readonly isPluginEnabled?: ConnectDeps["isPluginEnabled"];
  /** See `AgentPluginConnectDeps.scopeFor`. */
  readonly scopeFor?: ConnectDeps["scopeFor"];
  readonly credentials: Pick<PluginCredentialsPort, "loadSafe">;
  readonly agentPluginLayout: AgentPluginLayout;
  readonly workspaceId: UUID;
  readonly authorize: AuthorizeFn;
  readonly mcp: AgentPluginMcpContext & Pick<AgentPluginMcpPort, "repo" | "saveServer" | "applyAccess"> & Partial<Pick<AgentPluginMcpPort, "notifyRosterChanged">>;
  readonly externalMcpOAuth?: AgentPluginOAuthPort | AgentPluginSignInPort;
  readonly derivedPublicOrigin?: string;
  /** Injectable for tests; a real composition root omits both and gets the production cadence. */
  readonly pollIntervalMs?: number;
  readonly waitTimeoutMs?: number;
  /** Injectable for tests, so a fixture plugin needs no real install on disk. A real composition
   *  root omits this and gets {@link createAgentPluginConnectDeps}. */
  readonly resolveInstalledPlugin?: (pluginId: string) => Promise<ResolvedAgentPluginForConnect | null>;
  /** Plugin-declared OAuth API connections (`jini-connections.json`). Absent: only MCP servers connect. */
  readonly apiConnections?: AgentPluginApiConnectionsPort<Connection>;
}

export function resolveAgentPluginConnectRedirectUri({ configuredOrigin, derivedOrigin, serverId, callbackPath }: { configuredOrigin: string | undefined; derivedOrigin: string | undefined; serverId: string; callbackPath: string }, _optional = {}): string | undefined {
  const configured = configuredOrigin?.trim();
  let origin: string | undefined;
  if (configured) {
    try {
      const url = new URL(configured);
      // `URL.origin` is the string "null" for a non-http(s) scheme — never a usable redirect origin.
      origin = url.protocol === "http:" || url.protocol === "https:" ? url.origin : undefined;
    } catch {
      origin = undefined;
    }
  }
  origin ??= derivedOrigin || undefined;
  if (!origin) return undefined;
  return `${origin}${callbackPath}/${encodeURIComponent(serverId)}`;
}

/** Old deps -> portable deps: projections bound once (same pair/identity rule as the host shims), the
 * activation/installed defaults read lazily exactly as the pre-seam body did. Getters stay lazy:
 * `routeDeps.mcp` is first read on first use, i.e. after the permission check, as before the seam. */
export function createAgentPluginConnectDeps(required: {
  host: ConnectDeps["host"];
  isPluginEnabled: (required: { workspaceRoot: string; pluginId: string; pluginScope?: string | undefined }) => Promise<boolean>;
  resolveInstalledPlugin: (required: { workspaceId: string; pluginId: string; agentPluginLayout: AgentPluginLayout }) => ReturnType<ConnectDeps["resolveInstalledPlugin"]>;
  projectMcp(context: Omit<ConnectDeps["mcp"], keyof AgentPluginMcpProjectionPorts> & AgentPluginMcpContext): ConnectDeps["mcp"];
}, _optional = {}) {
  return (routeDeps: Omit<ConnectDeps, "host" | "isPluginEnabled" | "resolveInstalledPlugin" | "mcp"> & {
    agentPluginLayout: AgentPluginLayout;
    isPluginEnabled?: ConnectDeps["isPluginEnabled"];
    resolveInstalledPlugin?: ConnectDeps["resolveInstalledPlugin"];
    mcp: Omit<ConnectDeps["mcp"], keyof AgentPluginMcpProjectionPorts> & AgentPluginMcpContext;
  }, _optional = {}): ConnectDeps => {
    let mcp: ConnectDeps["mcp"] | undefined;
    const deps = Object.assign(Object.defineProperties({}, Object.getOwnPropertyDescriptors(routeDeps)), {
      isPluginEnabled: (pluginId: string, options?: { readonly pluginScope?: string | undefined }) => routeDeps.isPluginEnabled
        ? (options ? routeDeps.isPluginEnabled(pluginId, options) : routeDeps.isPluginEnabled(pluginId))
        : required.isPluginEnabled({ ...options, workspaceRoot: routeDeps.agentPluginLayout.forWorkspace({ workspaceId: routeDeps.workspaceId }).root, pluginId }),
      resolveInstalledPlugin: (pluginId: string) => routeDeps.resolveInstalledPlugin ? routeDeps.resolveInstalledPlugin(pluginId)
        : required.resolveInstalledPlugin({ workspaceId: routeDeps.workspaceId, pluginId, agentPluginLayout: routeDeps.agentPluginLayout }),
      host: required.host,
    });
    return Object.defineProperty(deps, "mcp", { get: () => (mcp ??= required.projectMcp(routeDeps.mcp)), enumerable: true, configurable: true }) as ConnectDeps;
  };
}
