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
import { createAcpDiscoveryAdapter, getRuntimeModelDiscoveryDeps } from './model-discovery-adapters.js';
import { createAgentRuntimeState, type AgentRuntimeState } from './runtime-state.js';
import type { CapabilityProbeFailureReporter } from './capability-probe-failure.js';
import { bindRuntimeAgentDef } from './runtime-def-binding.js';
import { codexDefOptionsFromEnv, codexOptionsWithAppStore, type CodexDefOptions } from './defs/codex/options.js';
import { piDefOptionsFromEnv, type PiDefOptions } from './defs/pi/options.js';
import type { RuntimeEnv } from '@jini-ai/core/contracts/agents';
import type { ProviderKeyTables } from './provider-keys.js';
import {
  copyProviderEnvironment, createProviderEnvPolicy, createProviderEnvResolver, withoutCredentialEnv,
  type CliProviderKeys, type LoginShellEnvReader, type ProviderEnvPolicy, type ProviderEnvResolver, type ProviderEnvSource,
  type SavedProviderKeySource,
} from './provider-env.js';

/** Per-CLI provider keys for a native runtime; see `@jini-ai/agent-runtime/provider-env`. */
export interface NativeProviderEnvOptions {
  readonly observability?: Pick<import('@jini-ai/core/contracts/observability').ObservabilityPort, 'reportError' | 'activeTraceparent' | 'recordFinished'>;
  /** Owner opt-in: env names per agent id, or a getter so a settings change applies on the next probe or launch. */
  readonly cliProviderKeys: CliProviderKeys | (() => CliProviderKeys);
  readonly policy?: ProviderEnvPolicy;
  /** `loginShellEnvReader({ read: readLoginShellEnvironment })` in a Node host; `null` for no login-shell read. */
  readonly loginShell: LoginShellEnvReader | null;
  /** The private map from `holdProviderEnvironment`; defaults to a private copy of the allowed names in `env`. */
  readonly source?: ProviderEnvSource;
  /** Each CLI's provider table; pass `opencodeProviderKeyTables({ catalog })` to use a fresher catalog. */
  readonly providerKeys?: ProviderKeyTables;
  /** The keys a person saved for each CLI; they need no `cliProviderKeys` entry and win over other sources. */
  readonly savedKeys?: SavedProviderKeySource;
  /** The policy for saved names; `policy` by default. */
  readonly savedKeyPolicy?: ProviderEnvPolicy;
  readonly savedKeyTimeoutMs?: number;
}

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
  /** Present only with the `providerEnv` option: resolves each CLI's opted-in provider keys for its launch. */
  readonly providerEnv?: ProviderEnvResolver;
  /** Drain owned discovery before clearing caches, so late probes cannot repopulate them. */
  dispose(required: Record<string, never>, optional?: Record<string, never>): Promise<void>;
}

function hostDriver({ hostEnv, launchEnv, options }: { hostEnv: RuntimeEnv; launchEnv: RuntimeEnv; options: ExternalDriverOptions }) {
  // Keep the host’s production markers even if the child environment was filtered.
  return driverEnabled(launchEnv, options, hostEnv) ? createDriver(launchEnv, options.externalDriverTimeoutMs) : undefined;
}

function savedKeyOptions({ options: { savedKeys, savedKeyPolicy, savedKeyTimeoutMs, providerKeys } }: { options: NativeProviderEnvOptions }) {
  return {
    ...(providerKeys ? { providerKeys } : {}),
    ...(savedKeys ? { savedKeys } : {}), ...(savedKeyPolicy ? { savedKeyPolicy } : {}),
    ...(savedKeyTimeoutMs === undefined ? {} : { savedKeyTimeoutMs }),
  };
}

/** Credential-free host env plus the resolver that gives each CLI back only its opted-in names. */
function nativeProviderEnv({ env, options }: { env: RuntimeEnv; options: NativeProviderEnvOptions }): { hostEnv: RuntimeEnv; providerEnv: ProviderEnvResolver } {
  const policy = options.policy ?? createProviderEnvPolicy();
  const hostEnv = withoutCredentialEnv({ env }, { policy });
  const providerEnv = createProviderEnvResolver({ cliProviderKeys: options.cliProviderKeys, baseEnv: hostEnv, loginShell: options.loginShell }, {
    ...savedKeyOptions({ options }), policy, observability: options.observability, source: options.source ?? copyProviderEnvironment({ env }, { policy }),
    isKnownAgent: ({ agentId }) => getAgentDef({ id: agentId }) !== null,
  });
  return { hostEnv, providerEnv };
}

/** Without the option the host env is copied as-is and no resolver exists. */
function runtimeHostEnv({ env, options }: { env: RuntimeEnv; options: NativeProviderEnvOptions | undefined }, observability: NativeProviderEnvOptions['observability']): { hostEnv: RuntimeEnv; providerEnv: ProviderEnvResolver | undefined } {
  if (options && observability && !options.observability) options = { ...options, observability };
  return options ? nativeProviderEnv({ env, options }) : { hostEnv: { ...env }, providerEnv: undefined };
}

/** The `providerEnv` field only when a resolver exists (the property is optional, never `undefined`). */
function providerEnvField({ providerEnv }: { providerEnv: ProviderEnvResolver | undefined }): { providerEnv?: ProviderEnvResolver } {
  return providerEnv ? { providerEnv } : {};
}

function attachCapabilityProbeReporter(
  state: AgentRuntimeState,
  { onCapabilityProbeFailure }: { onCapabilityProbeFailure?: CapabilityProbeFailureReporter | undefined },
): void {
  if (onCapabilityProbeFailure) state.onCapabilityProbeFailure = onCapabilityProbeFailure;
}

function attachDiscoveryRecorder(state: AgentRuntimeState, observability: NativeProviderEnvOptions['observability']) {
  if (!observability || state.discoveryDeps?.observability) return;
  state.discoveryDeps = { ...getRuntimeModelDiscoveryDeps({ state }), observability };
}

/** Bind existing runtime owners to a host; copies env without performing I/O.
 * @param required - The host's selected environment, used instead of ambient process configuration.
 * @param optional - An existing state, ACP transport, or explicit policies overriding env defaults.
 * `appDataDir` supplies the host's data root; `codexSessionStoreDir` overrides the Codex store itself.
 * `providerEnv` removes every credential-shaped name from `hostEnv`, so probes and launches never inherit one,
 * and gives each CLI back only its opted-in names: merged into detection/probe `configuredEnv` (a caller's
 * explicit entry wins) and exposed as `runtime.providerEnv` for the run's `credentialEnv`.
 * @returns Bound runtime operations and an idempotent cache disposer. Stop runs before disposing.
 * Discovery after disposal rejects with `InvalidStateError`; native probe failures retain their existing outcomes.
 * @example const runtime = createNativeAgentRuntime({ env: process.env });
 */
export function createNativeAgentRuntime(
  { env }: { env: RuntimeEnv },
  options: ExternalDriverOptions & { observability?: NativeProviderEnvOptions['observability']; state?: AgentRuntimeState; acpModelProbe?: AcpModelProbe; codex?: CodexDefOptions; pi?: PiDefOptions;
    appDataDir?: string | undefined; codexSessionStoreDir?: string | undefined; providerEnv?: NativeProviderEnvOptions;
    /** Told once about each failed CLI `--help` probe. */
    onCapabilityProbeFailure?: CapabilityProbeFailureReporter | undefined } = {},
): NativeAgentRuntime {
  const { state = createAgentRuntimeState({}), acpModelProbe = state.acpModelProbe ?? nativeAcpModelProbe,
    codex: codexOptions = codexDefOptionsFromEnv({ env }), pi = piDefOptionsFromEnv({ env }), appDataDir, codexSessionStoreDir,
    providerEnv: providerOptions,
  } = options;
  const { hostEnv, providerEnv } = runtimeHostEnv({ env, options: providerOptions }, options.observability);
  const driver = hostDriver({ hostEnv: env, launchEnv: hostEnv, options });
  /** Opted-in values under each agent's configured env; the caller's explicit entries win. */
  async function withProviderEnv(configured: Record<string, Record<string, string>> | undefined, resolveOptions: { agentIds?: readonly string[] } = {}) {
    if (!providerEnv) return configured;
    const { values } = await providerEnv.resolve({}, resolveOptions);
    const merged: Record<string, Record<string, string>> = {};
    for (const id of new Set([...Object.keys(values), ...Object.keys(configured ?? {})])) merged[id] = { ...values[id], ...configured?.[id] };
    return merged;
  }
  const codex = codexOptionsWithAppStore({ codex: codexOptions }, { appDataDir, codexSessionStoreDir });
  if (state.discoveryDeps && state.acpModelProbe !== acpModelProbe) {
    state.discoveryDeps = { ...state.discoveryDeps, acp: createAcpDiscoveryAdapter({ probe: acpModelProbe }) };
  }
  state.acpModelProbe = acpModelProbe;
  attachDiscoveryRecorder(state, options.observability);
  attachCapabilityProbeReporter(state, options);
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
    state, hostEnv, codex, pi, ...providerEnvField({ providerEnv }),
    ...(driver ? { externalDriver: { run: (turn: Parameters<ExternalDriverPort['run']>[0]) => track(() => driver.run(turn)) } } : {}),
    detectAgents: (required, optional = {}) => track(async () => {
      const configuredEnvByAgent = await withProviderEnv(optional.configuredEnvByAgent);
      const agents = await detectAgents(required, { ...optional, state, env: hostEnv, ...(configuredEnvByAgent ? { configuredEnvByAgent } : {}) });
      return driver ? [...agents, ...driverInventory(required)] : agents;
    }),
    detectAgentsStream: (required, optional = {}) => trackStream(required, () => {
      optional.signal?.throwIfAborted();
      return (async function* () {
        const configuredEnvByAgent = await withProviderEnv(optional.configuredEnvByAgent);
        yield* detectAgentsStream(required, { ...optional, state, env: hostEnv, ...(configuredEnvByAgent ? { configuredEnvByAgent } : {}) });
      })();
    }),
    probeAgentModels: (required, optional = {}) => track(async () => {
      const configured = await withProviderEnv(optional.configuredEnv ? { [required.def.id]: optional.configuredEnv } : undefined, { agentIds: [required.def.id] });
      const configuredEnv = configured?.[required.def.id];
      return probeAgentModels(required, { ...optional, state, env: hostEnv, ...(configuredEnv ? { configuredEnv } : {}) });
    }),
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

/** What the preset builds its native agent runtime from: an owned state and the Codex / Pi definition policies. The executor takes the bound runtime, never these. */
export interface HostedAgentRuntimeOptions extends ExternalDriverOptions {
  readonly runtimeState?: AgentRuntimeState;
  readonly codexDisablePlugins?: boolean;
  readonly piGracefulShutdownMs?: number;
  /** Host-owned Codex state root. Defaults to a subdirectory of the host's persistent kernel data directory. */
  readonly codexSessionStoreDir?: string;
}

/** Resolve the host's native policies and retain only the remaining options for its executor. */
export function createHostedAgentRuntime<Options extends HostedAgentRuntimeOptions>(
  { env, hostOptions }: { env: RuntimeEnv; hostOptions: Options },
  { appDataDir, observability, onCapabilityProbeFailure }: { observability?: NativeProviderEnvOptions['observability']; appDataDir?: string | undefined; onCapabilityProbeFailure?: CapabilityProbeFailureReporter | undefined } = {},
) {
  const { runtimeState, codexDisablePlugins, piGracefulShutdownMs, codexSessionStoreDir,
    allowExternalDriver, isPackaged, externalDriverTimeoutMs, ...executorOptions } = hostOptions;
  // Only absence inherits the native policy. Explicit false and zero are intentional overrides.
  const runtime = createNativeAgentRuntime({ env }, {
    appDataDir, observability, codexSessionStoreDir, allowExternalDriver, isPackaged, externalDriverTimeoutMs, onCapabilityProbeFailure,
    ...(runtimeState ? { state: runtimeState } : {}),
    ...(codexDisablePlugins !== undefined ? { codex: { disablePlugins: codexDisablePlugins } } : {}),
    ...(piGracefulShutdownMs !== undefined ? { pi: { gracefulShutdownMs: piGracefulShutdownMs } } : {}),
  });
  const store = runtime.codex.sessionStoreDirectory;
  // Existing decorators can forward the resolved store via their options even if they rebind the port.
  const bindingOptions = store === undefined ? undefined : { codexSessionStoreDir: store };
  return { runtime, executorOptions, bindingOptions };
}
