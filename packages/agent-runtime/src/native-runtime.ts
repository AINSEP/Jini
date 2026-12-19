/** Native host composition: one state and transport, with environment policies resolved once. */
import { createDriver } from './external-driver/session.js';
import type { ExternalDriverPort } from '@jini-ai/core/contracts/agents';
import { driverDefinition, driverEnabled, driverInventory, type ExternalDriverOptions } from './defs/external-driver/index.js';
export { ExternalDriverDisabledError, type ExternalDriverOptions } from './defs/external-driver/index.js';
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
  readonly externalDriver?: ExternalDriverPort;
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

function hostDriver(env: RuntimeEnv, options: ExternalDriverOptions) {
  return driverEnabled(env, options) ? createDriver(env, options.externalDriverTimeoutMs) : undefined;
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
  options: ExternalDriverOptions & { state?: AgentRuntimeState; acpModelProbe?: AcpModelProbe; codex?: CodexDefOptions; pi?: PiDefOptions;
    appDataDir?: string | undefined; codexSessionStoreDir?: string | undefined } = {},
): NativeAgentRuntime {
  const { state = createAgentRuntimeState({}), acpModelProbe = state.acpModelProbe ?? nativeAcpModelProbe,
    codex: codexOptions = codexDefOptionsFromEnv({ env }), pi = piDefOptionsFromEnv({ env }), appDataDir, codexSessionStoreDir,
  } = options;
  const hostEnv = { ...env };
  const driver = hostDriver(hostEnv, options);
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
  async function* trackStream(required: Parameters<typeof detectAgents>[0], open: () => ReturnType<typeof detectAgentsStream>): ReturnType<typeof detectAgentsStream> {
    if (disposal) throw new DOMException('Agent runtime is disposed', 'InvalidStateError');
    const stream = open();
    if (driver) yield* driverInventory(required);
    yield* stream;
  }
  return {
    state, hostEnv, codex, pi,
    ...(driver ? { externalDriver: { run: (turn: Parameters<ExternalDriverPort['run']>[0]) => track(() => driver.run(turn)) } } : {}),
    detectAgents: (required, optional = {}) => track(async () => {
      const agents = await detectAgents(required, { ...optional, state, env: hostEnv });
      return driver ? [...agents, ...driverInventory(required)] : agents;
    }),
    detectAgentsStream: (required, optional = {}) => trackStream(required, () => {
      optional.signal?.throwIfAborted();
      return detectAgentsStream(required, { ...optional, state, env: hostEnv });
    }),
    probeAgentModels: (required, optional = {}) => track(() => probeAgentModels(required, { ...optional, state, env: hostEnv })),
    resolveAgentLaunch: (required, optional = {}) => resolveAgentLaunch(required, { ...optional, state, env: hostEnv }),
    getAgentDef: (required, optional = {}) => {
      if (driver && required.id === 'external-driver') return driverDefinition();
      const def = getAgentDef(required);
      return def ? bindRuntimeAgentDef({ def, state }, { codex: optional.codex ?? codex }) : def;
    },
    dispose(_required, _optional = {}) {
      driver?.dispose();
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
