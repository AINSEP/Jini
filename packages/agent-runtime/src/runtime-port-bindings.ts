import { getAgentDef } from './registry.js';
import { OPENCODE_PROVIDER_KEYS, withProviderKeyAliases } from './provider-keys.js';
import type { OpenCodeLaunchPolicy } from './defs/opencode/mcp-config.js';
/** @file One binding of the agent runtime to daemon's `AgentRuntimePort` shape, shared by every host (a product, the
 * `server` preset). It imports nothing from daemon: the result is checked with `satisfies AgentRuntimePort` by the host.
 * The runtime's state, host env and definition policies are closed over here, so a launcher never passes them. */
import type {
  AgentConfigHome, AgentLaunchResolution, ModelDiscoveryContext, NativeToolPolicyInput, RunPlanHost, RuntimeAgentDef, RuntimeBuildOptions, RuntimeEnv,
} from '@jini-ai/core/contracts/agents';
import type { StartupTrace } from '@jini-ai/core/contracts/runtime';
import { attachAcpSession } from './agent-protocol/acp/session.js';
import { withAgentTurn } from './agent-turns.js';
import { type AttachAcpSessionOptions } from './agent-protocol/acp/session-types.js';
import { attachPiRpcSession, type PiRpcSessionOptions } from './agent-protocol/pi-rpc/session.js';
import {
  claudeFilesystemRuntimePaths, claudeFilesystemSettings, createClaudeFilesystemSupportProbe, isOpenClaudeExecutable, validateFilesystemLaunch, validateReadOnlyExtraDirs,
} from './claude-filesystem-policy.js';
import { createClaudeStreamHandler } from './claude-stream-handler.js';
import { modelIdentityKind } from './core/model-discovery-shared.js';
import { CAPABILITY_PROBE_TIMEOUT_MS } from './capability-probe-failure.js';
import { capabilityProbeFailureFor, ensureAgentCapabilities } from './detection.js';
import { startupFailureMessage } from './diagnostics.js';
import type { CodexDefOptions } from './defs/codex/options.js';
import { createCodexSessionStore, type CodexSessionStore } from './defs/codex/session-store.js';
import { userToolchainBinDirs } from './executables.js';
import { createJsonEventStreamHandler } from './json-event-stream.js';
import { planConfigHome, stageConfigHome } from './defs/opencode/config-home.js';
import { applyAgentHousekeeping, isolatedOpenCodeEnv } from './env.js';
import { applyAgentLaunchEnv } from './launch.js';
import { prepareAgentLogFile } from './log-file.js';
import { getRuntimeModelDiscoveryDeps } from './model-discovery-adapters.js';
import { resolveModelForLaunch, type ModelLaunchOptions } from './model-discovery-native.js';
import { planRun, resolveNativeToolPolicy } from './native-tool-policy.js';
import type { NativeAgentRuntime } from './native-runtime.js';
import { checkPromptArgvBudget, checkWindowsCmdShimCommandLineBudget, checkWindowsDirectExeCommandLineBudget } from './prompt-budget.js';
import { preparePromptFileForAgent } from './prompt-file.js';
import { createQoderStreamHandler } from './qoder-stream.js';
import { bindRuntimeAgentDef } from './runtime-def-binding.js';
import { RUNTIME_STRATEGY_HOST_ENV_NAMES, strategiesForDef } from './runtime-strategies.js';

type StreamSink = (event: Record<string, unknown>) => void;
type LaunchProbe = { agentId: string; launchPath: string; env: RuntimeEnv };
type PlanningDef = Parameters<typeof planRun>[0]['def'];
type AcpRequired = Pick<AttachAcpSessionOptions, 'child' | 'prompt' | 'send'>;
type PiRequired = Pick<PiRpcSessionOptions, 'child' | 'prompt' | 'send'>;

function bindDefs({ runtime }: { runtime: NativeAgentRuntime }, { codex }: { codex?: CodexDefOptions | undefined } = {}) {
  const { state } = runtime;
  return {
    get: ({ id }: { id: string }) => codex && id === 'codex' ? runtime.getAgentDef({ id }, { codex }) : runtime.getAgentDef({ id }),
    bind: ({ def }: { def: RuntimeAgentDef }) => bindRuntimeAgentDef({ def, state }, { codex: codex ?? runtime.codex }),
    capabilities: ({ defId }: { defId: string }) => state.capabilities.get(defId),
    capabilityProbeFailure: ({ defId }: { defId: string }) => {
      const failure = capabilityProbeFailureFor({ state, defId });
      return failure && { ...failure, timeoutMs: CAPABILITY_PROBE_TIMEOUT_MS };
    },
    // A run is waiting on these, so this agent's probes go ahead of every other agent's.
    ensureCapabilities: (required: { def: RuntimeAgentDef; launchPath: string; env: RuntimeEnv }) =>
      withAgentTurn({ agentId: required.def.id, work: () => ensureAgentCapabilities(required, { state }) }),
  };
}

function openCodeKeyProvider(model: string | undefined): string | undefined {
  return OPENCODE_PROVIDER_KEYS.find(({ providerId, envName }) =>
    envName === 'OPENCODE_API_KEY' && model?.startsWith(providerId + '/'))?.providerId;
}

type LaunchEnvironment = {
  env: RuntimeEnv;
  agentId?: string;
  model?: string | undefined;
  configHome?: AgentConfigHome;
  openCodeIsolation?: { home: string; providers: Readonly<Record<string, unknown>>; policy: OpenCodeLaunchPolicy };
};

function prepareLaunchEnv({ env, agentId, model, configHome, openCodeIsolation = configHome }: LaunchEnvironment, _options = {}): RuntimeEnv {
  // OpenCode must receive the same housekeeping on real launches as on discovery probes.
  if (openCodeIsolation) return isolatedOpenCodeEnv({ env, ...openCodeIsolation, keyProvider: openCodeKeyProvider(model) });
  if (agentId !== 'opencode' && agentId !== 'opencode-acp') return env;
  const prepared = { ...env };
  if (model && !openCodeKeyProvider(model)) delete prepared.OPENCODE_API_KEY;
  applyAgentHousekeeping({ env: prepared, agentId });
  return prepared;
}

function bindLaunch({ runtime }: { runtime: NativeAgentRuntime }, _optional: Record<string, never> = {}) {
  const { state, hostEnv } = runtime;
  return {
    async modelCredentials({ agentId, model }: { agentId: string; model: string }): Promise<Record<string, string>> {
      if (!runtime.providerEnv || (agentId !== 'opencode' && agentId !== 'opencode-acp') || !openCodeKeyProvider(model)) return {};
      const { env } = await runtime.providerEnv.credentialEnv({ agentId });
      return env.OPENCODE_API_KEY ? { OPENCODE_API_KEY: env.OPENCODE_API_KEY } : {};
    },
    resolve: (required: { def: RuntimeAgentDef }, optional: { configuredEnv?: Record<string, string>; env?: RuntimeEnv } = {}) => runtime.resolveAgentLaunch(required, optional),
    // The toolchain dirs come from this runtime's state and host env, never from the process defaults.
    applyEnv: (required: LaunchEnvironment & { launch: Pick<AgentLaunchResolution, 'childPathPrepend'> }, optional: { nodeBinDir?: string; appendPathDirs?: string[] } = {}) =>
      applyAgentLaunchEnv({ ...required, env: withProviderKeyAliases({
        env: prepareLaunchEnv(required), keys: required.agentId ? getAgentDef({ id: required.agentId })?.providerKeys : undefined,
      }) }, { appendPathDirs: userToolchainBinDirs({}, { state, env: hostEnv }), ...optional }),
    planConfigHome,
    stageConfigHome,
    toolchainBinDirs: (_required: Record<string, never>, optional: { env?: RuntimeEnv } = {}) => userToolchainBinDirs({}, { env: hostEnv, ...optional, state }),
    hostEnvNames: (): readonly string[] => [...Object.values(state.executable.envNames), ...RUNTIME_STRATEGY_HOST_ENV_NAMES],
    planRun: (required: { def: PlanningDef; policy: NativeToolPolicyInput; host?: RunPlanHost }) => planRun(required),
    resolveNativeToolPolicy: (required: { def: { name?: string; fullCliAccessOnly?: boolean }; policy: NativeToolPolicyInput }) => resolveNativeToolPolicy(required),
    promptArgvBudget: (required: { def: RuntimeAgentDef; composed: unknown }, optional: { platform?: NodeJS.Platform } = {}) => checkPromptArgvBudget(required, optional),
    windowsCmdShimBudget: (required: { def: RuntimeAgentDef; resolvedBin: unknown; args: unknown }) => checkWindowsCmdShimCommandLineBudget(required),
    windowsDirectExeBudget: (required: { def: RuntimeAgentDef; resolvedBin: unknown; args: unknown }) => checkWindowsDirectExeCommandLineBudget(required),
    preparePromptFile: (required: { def: RuntimeAgentDef; prompt: string; label: string }) => preparePromptFileForAgent(required),
    prepareLogFile: (required: { def: RuntimeAgentDef; label: string }) => prepareAgentLogFile(required),
  };
}

/** Claude filesystem policy. One support-probe cache per bound runtime. */
function bindFilesystem(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
  const assertFilesystemSupport = createClaudeFilesystemSupportProbe({});
  return {
    validateLaunch: (required: Parameters<typeof validateFilesystemLaunch>[0]) => validateFilesystemLaunch(required),
    validateReadOnlyExtraDirs: (required: { filesystemRoot: string; dirs: readonly string[] }, optional: { homeDir?: string } = {}) => validateReadOnlyExtraDirs(required, optional),
    assertSupport: (required: LaunchProbe) => assertFilesystemSupport(required),
    localFullSupport: async (required: LaunchProbe): Promise<'protected' | 'unsupported' | 'unsupported-implementation' | 'unknown'> => {
      // The Claude definition can select this fallback, whose version cannot establish protection.
      if (required.agentId === 'claude' && isOpenClaudeExecutable(required)) return 'unsupported-implementation';
      const support = await assertFilesystemSupport(required);
      // Unknown versions have no evidence of incompatibility.
      if (support === undefined) return 'unknown';
      return support ? 'protected' : 'unsupported';
    },
    createSupportProbe: () => {
      const probe = createClaudeFilesystemSupportProbe({});
      return (required: LaunchProbe) => probe(required);
    },
    runtimePaths: (required: { launchPath: string }) => claudeFilesystemRuntimePaths(required),
    settings: (required: { options: RuntimeBuildOptions }, optional: { platform?: NodeJS.Platform; homeDir?: string; tempDir?: string; uid?: number; realpath?: (path: string) => string } = {}) =>
      claudeFilesystemSettings(required, optional),
  };
}

function bindSessionsAndStreams({ runtime }: { runtime: NativeAgentRuntime }, _optional: Record<string, never> = {}) {
  const { pi } = runtime;
  // The runtime's Pi shutdown grace always applies (explicit host option, else PI_GRACEFUL_SHUTDOWN_MS, else 5000 ms).
  const piGrace = pi.gracefulShutdownMs === undefined ? {} : { gracefulShutdownMs: pi.gracefulShutdownMs };
  return {
    sessions: {
      attachAcp: (required: AcpRequired, optional: Omit<AttachAcpSessionOptions, keyof AcpRequired> = {}) => attachAcpSession(required, optional),
      attachPiRpc: (required: PiRequired, optional: Omit<PiRpcSessionOptions, keyof PiRequired | 'gracefulShutdownMs'> = {}) => attachPiRpcSession(required, { ...optional, ...piGrace }),
    },
    streams: {
      claude: (required: { onEvent: StreamSink }, optional: { costBasis?: 'session' | 'run'; nowMs?: () => number } = {}) => createClaudeStreamHandler(required, optional),
      qoder: (required: { onEvent: StreamSink }) => createQoderStreamHandler(required),
      jsonEvents: (required: { kind: string; onEvent: StreamSink }, optional: { startupTrace?: StartupTrace | undefined; resumedSession?: boolean | undefined } = {}) => createJsonEventStreamHandler(required, optional),
    },
  };
}

/** The app-owned store wraps only Codex's existing home strategy, whose native state it owns. */
function bindStrategies({ store }: { store: CodexSessionStore | undefined }): { for(required: { def: RuntimeAgentDef }): ReturnType<typeof strategiesForDef> } {
  return { for: (required) => {
    // Vendor behaviour chosen by what the definition declares, never by its id (see runtime-strategies.ts).
    const slots = strategiesForDef(required);
    const { mcpHome } = slots;
    if (!store || required.def.id !== 'codex' || !mcpHome) return slots;
    const stage = store.wrapStage({ stage: mcpHome.stage });
    return { ...slots, mcpHome: { ...mcpHome, stage, stageWithoutBridge: stage } };
  } };
}

function assembleAgentRuntimeBindings({ runtime, store }: { runtime: NativeAgentRuntime; store: CodexSessionStore | undefined }) {
  const { state } = runtime;
  return {
    ...(runtime.externalDriver ? { externalDriver: runtime.externalDriver } : {}),
    defs: bindDefs({ runtime }, { codex: store && { ...runtime.codex, sqliteHome: store.sqliteHome } }),
    launch: bindLaunch({ runtime }),
    filesystem: bindFilesystem({}),
    strategies: bindStrategies({ store }),
    models: {
      resolveForLaunch: (required: { def: RuntimeAgentDef; context: ModelDiscoveryContext; effort?: string }, optional: ModelLaunchOptions = {}) =>
        resolveModelForLaunch(required, { ...optional, deps: getRuntimeModelDiscoveryDeps({ state }) }),
      identityKind: ({ id }: { id: string }) => modelIdentityKind({ id }),
    },
    ...bindSessionsAndStreams({ runtime }),
    failures: {
      startupMessage: (required: { stage: string; error: unknown }, optional: { exactSecrets?: readonly string[]; notice?: string } = {}) => startupFailureMessage(required, optional),
    },
  };
}

/** Bind a native runtime to the launcher's port shape. Every member forwards its arguments unchanged except where a
 * comment above says what the binding adds. @example createAgentRuntimeBindings({ runtime }) satisfies AgentRuntimePort */
export function createAgentRuntimeBindings({ runtime }: { runtime: NativeAgentRuntime }, { codexSessionStoreDir }: {
  /* Previous behavior: App-private root for Codex rollouts, SQLite and run-home aliases. Omit to keep using native state. */
  /** App-private root for Codex rollouts, SQLite and run-home aliases. Without a root, staged homes have scratch-only rollouts. */
  codexSessionStoreDir?: string;
} = {}): ReturnType<typeof assembleAgentRuntimeBindings> {
  const profile = runtime.codex.profileState;
  const dir = codexSessionStoreDir ?? runtime.codex.sessionStoreDirectory ?? profile?.directory;
  const store = dir === undefined ? undefined : createCodexSessionStore({ dir, hostEnv: runtime.hostEnv }, {
    profileConfig: profile !== undefined, authHome: profile?.authHome,
  });
  return assembleAgentRuntimeBindings({ runtime, store });
}
