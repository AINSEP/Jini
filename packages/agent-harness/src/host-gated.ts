import type { AgentHarnessOptions } from './contracts.js';

/** The names of the host's own servers that it marked as gated by itself. */
export function gatedServers(servers: AgentHarnessOptions['mcpServers']): Set<string> {
  return new Set(Object.entries(servers ?? {}).filter(([, server]) => server.hostGated === true).map(([name]) => name));
}

/**
 * Whether a tool can only have come from a gated server. `prefixOf` is how the engine begins the names of a
 * server's tools. Server names can overlap (`a` and `a_b`), so every server that could have offered the tool
 * has to be a gated one.
 */
export function fromGatedServer(tool: string, servers: Iterable<string>, gated: ReadonlySet<string>,
  prefixOf: (server: string) => string): boolean {
  const owners = [...servers].filter(server => tool.startsWith(prefixOf(server)));
  return owners.length > 0 && owners.every(server => gated.has(server));
}
