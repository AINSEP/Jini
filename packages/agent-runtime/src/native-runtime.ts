/** Native host composition: one state and transport, with environment policies resolved once. */
import { nativeAcpModelProbe } from './acp-model-probe.js';
import { type AcpModelProbe } from '@jini-ai/core/contracts/agents';
import { detectAgents, detectAgentsStream, probeAgentModels } from './detection.js';
import { resolveAgentLaunch } from './launch.js';
import { getAgentDef } from './registry.js';
import { createAcpDiscoveryAdapter } from './model-discovery-adapters.js';
import { createAgentRuntimeState, type AgentRuntimeState } from './runtime-state.js';
import { bindRuntimeAgentDef } from './runtime-def-binding.js';
import { codexDefOptionsFromEnv, codexOptionsWithAppStore, type CodexDefOptions } from './defs/codex/options.js';
import { piDefOptionsFromEnv, type PiDefOptions } from './defs/pi/options.js';
import type { RuntimeEnv } from '@jini-ai/core/contracts/agents';

export interface NativeAgentRuntime {
  readonly state: AgentRuntimeState;
  readonly hostEnv: RuntimeEnv;
  /** Codex definition config; the runtime-port binding closes over it, hosts never read it. */
  readonly codex: CodexDefOptions;
  /** Pi definition config; the runtime-port binding's PI session member closes over it. */
  readonly pi: PiDefOptions;
  readonly detectAgents: typeof detectAgents;
  /** {@link detectAgents} in completion order, so a host can serve a fast agent before the slowest CLI answers. */
  readonly detectAgentsStream: typeof detectAgentsStream;
  readonly probeAgentModels: typeof probeAgentModels;
  readonly resolveAgentLaunch: typeof resolveAgentLaunch;
  readonly getAgentDef: (required: Parameters<typeof getAgentDef>[0], optional?: { codex?: CodexDefOptions }) => ReturnType<typeof getAgentDef>;
  /** Drain owned discovery before clearing caches, so late probes cannot repopulate them. */
  dispose(required: Record<string, never>, optional?: Record<string, never>): Promise<void>;
}

/** Bind existing runtime owners to a host; copies env without performing I/O.
 * @param required - The host's selected environment, used instead of ambient process configuration.
 * @param optional - An existing state, ACP transport, or explicit policies overriding env defaults.
 * `appDataDir` supplies the host's data root; `codexSessionStoreDir` overrides the Codex store itself.
 * @returns Bound runtime operations and an idempotent cache disposer. Stop runs before disposing.
 * Discovery after disposal rejects with `InvalidStateError`; native probe failures retain their existing outcomes.
 * @example const runtime = createNativeAgentRuntime({ env: process.env });
 */
export function createNativeAgentRuntime(
  { env }: { env: RuntimeEnv },
  { state = createAgentRuntimeState({}), acpModelProbe = state.acpModelProbe ?? nativeAcpModelProbe,
    codex: codexOptions = codexDefOptionsFromEnv({ env }), pi = piDefOptionsFromEnv({ env }), appDataDir, codexSessionStoreDir,
  }: { state?: AgentRuntimeState; acpModelProbe?: AcpModelProbe; codex?: CodexDefOptions; pi?: PiDefOptions;
    appDataDir?: string | undefined; codexSessionStoreDir?: string | undefined } = {},
): NativeAgentRuntime {
  const hostEnv = { ...env };
  const codex = codexOptionsWithAppStore({ codex: codexOptions }, { appDataDir, codexSessionStoreDir });
  if (state.discoveryDeps && state.acpModelProbe !== acpModelProbe) {
    state.discoveryDeps = { ...state.discoveryDeps, acp: createAcpDiscoveryAdapter({ probe: acpModelProbe }) };
  }
  state.acpModelProbe = acpModelProbe;
  const pending = new Set<Promise<unknown>>();
  let disposal: Promise<void> | undefined;
  /** Retain operations until disposal can wait for their final cache writes. */
  function track<T>(work: () => Promise<T>): Promise<T> {
    if (disposal) return Promise.reject(new DOMException('Agent runtime is disposed', 'InvalidStateError'));
    const result = work();
    pending.add(result);
    void result.then(() => pending.delete(result), () => pending.delete(result));
    return result;
  }
  /** Streams refuse after disposal like {@link track}; their probes live in `state.detections`, which disposal drains. */
  async function* trackStream<T>(open: () => AsyncGenerator<T>): AsyncGenerator<T> {
    if (disposal) throw new DOMException('Agent runtime is disposed', 'InvalidStateError');
    yield* open();
  }
  return {
    state, hostEnv, codex, pi,
    detectAgents: (required, optional = {}) => track(() => detectAgents(required, { ...optional, state, env: hostEnv })),
    detectAgentsStream: (required, optional = {}) => trackStream(() => detectAgentsStream(required, { ...optional, state, env: hostEnv })),
    probeAgentModels: (required, optional = {}) => track(() => probeAgentModels(required, { ...optional, state, env: hostEnv })),
    resolveAgentLaunch: (required, optional = {}) => resolveAgentLaunch(required, { ...optional, state, env: hostEnv }),
    getAgentDef: (required, optional = {}) => {
      const def = getAgentDef(required);
      return def ? bindRuntimeAgentDef({ def, state }, { codex: optional.codex ?? codex }) : def;
    },
    dispose(_required, _optional = {}) {
      disposal ??= (async () => {
        await Promise.allSettled([...pending, ...state.detections.values(), ...state.capabilityProbes.values(),
          ...[...state.modelCatalog.values()].flatMap(entry => entry.pending ? [entry.pending] : []),
          ...[...state.claudeModels.values()].map(entry => entry.value),
        ]);
        state.clear({}, {});
      })();
      return disposal;
    },
  };
}

/** What the preset builds its native agent runtime from: an owned state and the Codex / Pi definition policies. The executor takes the bound runtime, never these. */
export interface HostedAgentRuntimeOptions {
  readonly runtimeState?: AgentRuntimeState;
  readonly codexDisablePlugins?: boolean;
  readonly piGracefulShutdownMs?: number;
  /** Host-owned Codex state root. Defaults to a subdirectory of the host's persistent kernel data directory. */
  readonly codexSessionStoreDir?: string;
}

/** Resolve the host's native policies and retain only the remaining options for its executor. */
export function createHostedAgentRuntime<Options extends HostedAgentRuntimeOptions>(
  { env, hostOptions }: { env: RuntimeEnv; hostOptions: Options },
  { appDataDir }: { appDataDir?: string | undefined } = {},
) {
  const { runtimeState, codexDisablePlugins, piGracefulShutdownMs, codexSessionStoreDir, ...executorOptions } = hostOptions;
  // Only absence inherits the native policy. Explicit false and zero are intentional overrides.
  const runtime = createNativeAgentRuntime({ env }, {
    appDataDir, codexSessionStoreDir,
    ...(runtimeState ? { state: runtimeState } : {}),
    ...(codexDisablePlugins !== undefined ? { codex: { disablePlugins: codexDisablePlugins } } : {}),
    ...(piGracefulShutdownMs !== undefined ? { pi: { gracefulShutdownMs: piGracefulShutdownMs } } : {}),
  });
  const store = runtime.codex.sessionStoreDirectory;
  // Existing decorators can forward the resolved store via their options even if they rebind the port.
  const bindingOptions = store === undefined ? undefined : { codexSessionStoreDir: store };
  return { runtime, executorOptions, bindingOptions };
}
