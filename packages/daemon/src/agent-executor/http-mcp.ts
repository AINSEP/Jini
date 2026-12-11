import { randomBytes } from 'node:crypto';
import { withoutUndefined } from '@jini-ai/core/records';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { RunLifecycle } from '../run-lifecycle.js';
import type { McpHttpEndpoint, McpJsonInjectionOptions } from './contracts.js';
import type { AgentRuntimeStrategies } from '../ports/agent-runtime.js';
import { JINI_MCP_SERVER_KEY } from './mcp-json-file.js';
import { supportsMessageRelay } from './message-relay.js';

/** Owned transport resources; cleanup is idempotent and also armed on cancellation/termination. */
export interface PreparedHttpMcp {
  readonly endpoint: McpHttpEndpoint;
  readonly mcpJsonPath?: string;
  cleanup(): Promise<void>;
}

/** Close admission on cancellation/terminal transition without waiting for the CLI pipes.
 * The shared close promise also handles explicit pre-spawn cleanup exactly once.
 * @complexity O(1), one cancellable terminal waiter and one cancel subscription per live listener.
 */
function watchEndpoint({ endpoint, lifecycle, runId, cleanupConfig }: {
  endpoint: McpHttpEndpoint; lifecycle: RunLifecycle; runId: string; cleanupConfig?: () => Promise<void>;
}): () => Promise<void> {
  const waiting = new AbortController();
  let closing: Promise<void> | undefined;
  let unsubscribe = () => {};
  const close = () => {
    waiting.abort();
    unsubscribe();
    closing ??= endpoint.close({}).finally(cleanupConfig);
    return closing;
  };
  const closeSafely = () => { void close().catch(() => console.warn('[agent-executor] MCP HTTP cleanup failed')); };
  unsubscribe = lifecycle.onCancelRequested({ runId, listener: closeSafely });
  // onCancelRequested replays a prior cancellation before returning its unsubscribe handle.
  if (closing) unsubscribe();
  void lifecycle.waitForTerminal({ runId }, { signal: waiting.signal }).then(closeSafely, () => {});
  return close;
}

/** Snapshot host-selected metadata once at launch; it is never learned from model arguments. */
function httpLaunchOptions({ def, runId, injection, traceparent }: {
  def: RuntimeAgentDef; runId: string; injection: McpJsonInjectionOptions; traceparent: string | undefined;
}): Parameters<NonNullable<McpJsonInjectionOptions['prepareHttp']>>[1] {
  return withoutUndefined({ source: {
    messageRelayNonce: supportsMessageRelay({ def }, { hostServesClaims: injection.messageRelay === true }) ? randomBytes(24).toString('hex') : undefined,
    startupToolIds: injection.startupToolIds?.({ runId }),
    diagnosticToolIds: injection.diagnosticToolIds?.(),
    componentCatalog: injection.componentCatalog,
    activeContext: injection.activeContext,
    runManagement: injection.runManagement,
    agentList: injection.agentList,
    traceparent,
  } });
}

/** Claude's path is staged before argv; other vendors use their existing env/home carriers. */
async function stageHttpConfig({ cwd, mcpConfigFile, injection, endpoint, inheritUserMcp, personalServers }: {
  cwd: string; mcpConfigFile: AgentRuntimeStrategies['mcpConfigFile']; injection: McpJsonInjectionOptions;
  endpoint: McpHttpEndpoint; inheritUserMcp: boolean; personalServers: Readonly<Record<string, unknown>> | undefined;
}): Promise<{ mcpJsonPath?: string; cleanupConfig?: () => Promise<void> }> {
  if (mcpConfigFile === undefined) return {};
  const config = await mcpConfigFile.prepareHttp({ cwd, endpoint, serverName: JINI_MCP_SERVER_KEY }, { inheritUserMcp,
    ...(injection.readFile ? { readFile: injection.readFile } : {}),
    ...(personalServers ? { personalServers } : {}),
  });
  return { mcpJsonPath: config.path, cleanupConfig: config.cleanup };
}

/** Refuse a host-required transport without exposing listener errors or credentials. */
function stdioFallback(injection: McpJsonInjectionOptions | undefined, reason: string): null {
  if (injection?.httpPolicy === 'required') throw new Error(`MCP HTTP is required for this chat, but ${reason}. The assistant could not start its tools; try again or choose an agent supporting HTTP MCP.`);
  return null;
}

function hasHttpMcpInjection(
  injection: McpJsonInjectionOptions | undefined,
  def: RuntimeAgentDef,
): injection is McpJsonInjectionOptions & { prepareHttp: NonNullable<McpJsonInjectionOptions['prepareHttp']> } {
  return Boolean(injection?.prepareHttp && def.externalMcpInjection);
}

/** Prepare HTTP before launch; optional HTTP falls back only before work is dispatched.
 * @returns Null for stdio, otherwise a run-owned endpoint and optional private Claude config.
 * @throws Configuration staging errors after closing the endpoint; never retries dispatched work.
 * @complexity O(config bytes) for Claude; O(1) otherwise, plus the injected host preparation.
 */
export async function prepareHttpMcpForRun({ runId, cwd, def, lifecycle, injection, mcpConfigFile, inheritUserMcp = true }: {
  runId: string; cwd: string; def: RuntimeAgentDef; lifecycle: RunLifecycle; mcpConfigFile?: AgentRuntimeStrategies['mcpConfigFile'];
  injection: McpJsonInjectionOptions | undefined; inheritUserMcp?: boolean;
}, { personalServers }: { personalServers?: Readonly<Record<string, unknown>> } = {}): Promise<PreparedHttpMcp | null> {
  if (!hasHttpMcpInjection(injection, def)) return stdioFallback(injection, 'HTTP preparation is unavailable');
  if (def.mcpHttp !== true) {
    const fallback = stdioFallback(injection, `${def.name} does not support HTTP MCP`);
    console.warn('[agent-executor] MCP HTTP unsupported for this agent; using stdio');
    return fallback;
  }
  const launchOptions = httpLaunchOptions({ def, runId, injection, traceparent: lifecycle.activeTraceparent?.({ runId }) });
  let endpoint: McpHttpEndpoint;
  try {
    endpoint = await injection.prepareHttp({ runId }, launchOptions);
  } catch {
    const fallback = stdioFallback(injection, 'the HTTP listener could not start');
    console.warn('[agent-executor] MCP HTTP listener unavailable; using stdio');
    return fallback;
  }
  try {
    const config = await stageHttpConfig({ cwd, mcpConfigFile, injection, endpoint, inheritUserMcp, personalServers });
    const cleanup = watchEndpoint({ endpoint, lifecycle, runId, ...config });
    return { endpoint, ...(config.mcpJsonPath ? { mcpJsonPath: config.mcpJsonPath } : {}), cleanup };
  } catch (error) { await endpoint.close({}); throw error; }
}
