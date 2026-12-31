/**
 * Typed fake `ModelDiscoveryDeps` for driving a def's `discoverModels` port in its own test file,
 * so the def's `fallbackModels`/`parse` configuration lambdas are exercised through the real
 * discovery policy rather than called directly.
 */
import type { AcpModelProbe, RuntimeAgentDef, ModelDiscoveryContext, ModelDiscoveryDeps } from '@jini-ai/core/contracts/agents';

import { getRuntimeModelDiscoveryDeps, probeAgentCatalog } from '../../model-discovery-adapters.js';
import { createAgentRuntimeState } from '../../runtime-state.js';

export const discoveryContext: ModelDiscoveryContext = { executable: '/cli', version: '1', cwd: '/workspace', env: { HOME: '/home/fake' } };

/** Every probe fails (no CLI output, no files, no credentials) so discovery lands on the offline fallback. */
export function offlineDiscoveryDeps(): ModelDiscoveryDeps {
  const offline = new Error('offline');
  return {
    process: { async run() { throw offline; } },
    fs: { async read() { return null; } },
    http: { async list() { throw offline; } },
    credential: { async connection() { return null; } },
    acp: { async probe() { throw offline; } },
    rpc: { async probe() { throw offline; } },
    clock: { now: () => 0 },
    cache: new Map(),
  };
}

/** The CLI listing call prints `stdout`; every other probe behaves as offline. */
export function cliOutputDiscoveryDeps({ stdout }: { stdout: string }, _optional: Record<string, never> = {}): ModelDiscoveryDeps {
  return { ...offlineDiscoveryDeps(), process: { async run() { return { stdout, stderr: '' }; } } };
}

/** Exercise the active ACP catalog registry with a host-owned transport and no filesystem/network. */
export async function probeAcpCatalogModels({ def, resolvedBin, env, probe }: {
  def: RuntimeAgentDef; resolvedBin: string; env: NodeJS.ProcessEnv; probe: AcpModelProbe;
}) {
  const state = createAgentRuntimeState({});
  state.acpModelProbe = probe;
  const deps = { ...offlineDiscoveryDeps(), acp: getRuntimeModelDiscoveryDeps({ state }).acp };
  const result = await probeAgentCatalog({ agentId: def.id, context: { ...discoveryContext, executable: resolvedBin, env },
    configuration: { fallbackModels: () => def.fallbackModels }, deps, signal: new AbortController().signal });
  return result.models;
}

/** The one stdout line the Claude CLI answers its `initialize` request with. */
export function initializeStdout({ models }: { models: readonly unknown[] }, _optional: Record<string, never> = {}): string {
  return JSON.stringify({ type: 'control_response', response: { subtype: 'success', response: { models } } });
}

/** Discover through `deps`, then refresh on the same cache with `refresh`'s probes (offline unless given). */
export async function discoverThenRefresh({ def, deps }: { def: RuntimeAgentDef; deps: ModelDiscoveryDeps },
  { refresh = offlineDiscoveryDeps() }: { refresh?: ModelDiscoveryDeps } = {}) {
  if (!def.discoverModels) throw new Error('Missing discovery');
  const first = await def.discoverModels({ context: discoveryContext }, { deps });
  Object.assign(deps, { ...refresh, cache: deps.cache });
  const second = await def.discoverModels({ context: discoveryContext }, { deps, force: true });
  return { first, second };
}
