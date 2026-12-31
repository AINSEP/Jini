import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import type { RuntimeAgentDef, RuntimeBuildOptions, RuntimeCapabilityMap } from '@jini-ai/core/contracts/agents';
import type { CommandInvocation } from '@jini-ai/core/contracts/runtime';
import type { AgentRuntimePort, AgentRuntimeStrategies } from '../ports/agent-runtime.js';
import { AgentExecutorError, type AgentExecutorRunInput, type FailBeforeSpawn, type SystemPromptOverlayDelivery } from './contracts.js';
import type { createCommandPlanner } from './runtime-bindings.js';

export type AgentBuildInput = Parameters<typeof buildAgentBuildArgsOptions>[0]['input'];

/** The launch posture when the caller leaves it unset: everything on. An explicit `permissionMode`
 * wins. Turning built-in tools off keeps the run restricted, because bypass would auto-approve the
 * built-ins a native deny list does not name. Pure, O(1). */
export function defaultPermissionMode(input: Pick<AgentExecutorRunInput, 'permissionMode' | 'nativeToolAccess' | 'disableNativeBuiltins'> & {
  readonly agentBehavior?: { readonly allowBuiltInTools?: boolean } | undefined;
}): 'restricted' | 'bypass' {
  const builtInsOff = input.nativeToolAccess === false || input.disableNativeBuiltins === true
    || input.agentBehavior?.allowBuiltInTools === false;
  return input.permissionMode ?? (builtInsOff ? 'restricted' : 'bypass');
}

/** Full CLI access is on unless the caller says no. It needs bypass and native tool access. Pure, O(1). */
export function grantsCliParity(input: Pick<AgentExecutorRunInput, 'cliParity' | 'nativeToolAccess'> & {
  readonly permissionMode?: 'restricted' | 'bypass' | undefined;
}): boolean {
  return input.cliParity !== false && input.permissionMode === 'bypass' && input.nativeToolAccess !== false;
}

/** Native policy forwarding also enforces parity's permission and tool-access prerequisites. */
function nativeBuildOptions({ input, permissionMode }: { input: AgentBuildInput; permissionMode: 'restricted' | 'bypass' }, _options = {}): RuntimeBuildOptions {
  return {
    ...(input.nativeToolAccess !== undefined ? { nativeToolAccess: input.nativeToolAccess } : {}),
    ...(input.nativeCapabilities ? { nativeCapabilities: input.nativeCapabilities } : {}),
    ...(grantsCliParity({ ...input, permissionMode }) ? { cliParity: true } : {}),
  };
}

/** Keep the executor's scratch and runtime paths through the definition's second settings merge. */
function filesystemRuntimeBuildOptions({ input }: { input: AgentBuildInput }, _options = {}): RuntimeBuildOptions {
  return {
    ...(input.filesystemSharedTempRoots ? { filesystemSharedTempRoots: input.filesystemSharedTempRoots } : {}),
    ...(input.filesystemTempDir ? { filesystemTempDir: input.filesystemTempDir } : {}),
    ...(input.filesystemRuntimeReadPaths ? { filesystemRuntimeReadPaths: input.filesystemRuntimeReadPaths } : {}),
    ...(input.filesystemRuntimeTempBase !== undefined ? { filesystemRuntimeTempBase: input.filesystemRuntimeTempBase } : {}),
  };
}

/** Forward only supplied confinement paths; empty restriction arrays remain meaningful.
 * Keeps executor-resolved filesystem facts through the definition's second settings merge. Pure, O(1).
 */
function filesystemBuildOptions({ input }: { input: AgentBuildInput }, _options = {}): RuntimeBuildOptions {
  return {
    ...(input.filesystemRoot !== undefined ? { filesystemRoot: input.filesystemRoot } : {}),
    ...(input.filesystemRoot !== undefined && input.filesystemAccess ? { filesystemAccess: input.filesystemAccess } : {}),
    ...filesystemRuntimeBuildOptions({ input }),
    // Only while a folder limit applies: an unconfined CLI gets no extra grant, read-only or otherwise.
    ...(input.filesystemRoot !== undefined && input.readOnlyExtraDirs?.length ? { filesystemReadOnlyDirs: input.readOnlyExtraDirs } : {}),
  };
}

/** Preserve explicit empty restrictions and settings: they have meaning to the native CLI. */
function settingsBuildOptions({ input }: { input: AgentBuildInput }, _options = {}): RuntimeBuildOptions {
  return {
    ...filesystemBuildOptions({ input }),
    ...(input.disallowedTools !== undefined ? { disallowedTools: input.disallowedTools } : {}),
    ...(input.allowedTools !== undefined ? { allowedTools: input.allowedTools } : {}),
    // Forward only the opt-in so other launches keep their existing policy.
    ...(input.disableNativeBuiltins === true ? { disableNativeBuiltins: true } : {}),
    ...(input.settingSources !== undefined ? { settingSources: input.settingSources } : {}),
    ...(input.settings !== undefined ? { settings: input.settings } : {}),
    ...(input.chromeIntegration !== undefined ? { chromeIntegration: input.chromeIntegration } : {}),
  };
}


/** Phase 9a: the def's `buildArgs` 4th argument. Always supplies the validated permission mode, so a
 * def never has to guess what an absent one means. Pure. */
export function buildAgentBuildArgsOptions({ input, systemPromptOverlay }: { readonly input: Pick<AgentExecutorRunInput, 'filesystemRoot' | 'filesystemAccess' | 'readOnlyExtraDirs' | 'model' | 'reasoning' | 'permissionMode' | 'nativeToolAccess' | 'nativeCapabilities' | 'cliParity' | 'disallowedTools' | 'allowedTools' | 'disableNativeBuiltins' | 'settingSources' | 'settings' | 'chromeIntegration'> & Pick<RuntimeBuildOptions, 'selectionSource'> & { filesystemRuntimeReadPaths?: readonly string[]; filesystemTempDir?: string; filesystemSharedTempRoots?: readonly string[]; filesystemRuntimeTempBase?: string; filesystemNotice?: string }; readonly systemPromptOverlay: string | null | undefined }, _options = {}
): RuntimeBuildOptions {
  const permissionMode = defaultPermissionMode(input);
  if (permissionMode !== 'restricted' && permissionMode !== 'bypass') {
    throw new AgentExecutorError({ code: 'AGENT_PERMISSION_MODE_INVALID', message: 'AgentExecutor: permissionMode must be restricted or bypass' });
  }
  const hasOverlay = systemPromptOverlay !== undefined && systemPromptOverlay !== null;
  const options: RuntimeBuildOptions = {
    ...(input.selectionSource ? { selectionSource: input.selectionSource } : {}),
    ...(input.model !== undefined ? { model: input.model } : {}),
    ...(input.reasoning !== undefined ? { reasoning: input.reasoning } : {}),
    permissionMode,
    ...nativeBuildOptions({ input, permissionMode }, {}),
    ...settingsBuildOptions({ input }, {}),
    ...(hasOverlay ? { systemPromptOverlay } : {}),
  };
  return options;
}

function hasSystemPromptOverlay(args: { overlay: string | null | undefined }, _options = {}): args is { overlay: string } {
  return typeof args.overlay === 'string' && args.overlay.length > 0;
}

function promptDelimitedOverlay({ overlay, prompt }: { overlay: string; prompt: string }): SystemPromptOverlayDelivery {
  const promptPrefix = `<system-instructions>\n${overlay}\n</system-instructions>\n\n`;
  return { promptPrefix, prompt: `${promptPrefix}${prompt}`, extraArgs: [], envOverrides: {} };
}

function appendFlagOverlay({ systemPromptDelivery, overlay, prompt }: {
  systemPromptDelivery: Extract<NonNullable<RuntimeAgentDef['systemPromptDelivery']>, { strategy: 'append-flag' }>;
  overlay: string; prompt: string;
}, { capabilities }: { capabilities: RuntimeCapabilityMap | undefined }): SystemPromptOverlayDelivery {
  const capabilityKey = systemPromptDelivery.capabilityKey;
  // An unknown capability preserves the declared native path. An explicit denial must
  // preserve the overlay too, without sending an unsupported flag to the CLI.
  if (capabilityKey !== undefined && capabilities?.[capabilityKey] === false) {
    return {
      ...promptDelimitedOverlay({ overlay, prompt }),
      warning: 'The agent cannot accept its system prompt flag; sending system instructions before the user message instead.',
    };
  }
  return { promptPrefix: '', prompt, extraArgs: [systemPromptDelivery.flag, overlay], envOverrides: {} };
}

/**
 * Resolve this turn's overlay once for all prompt transports. Native system/developer channels
 * take precedence. Without one, an explicit system-instructions section precedes the user text
 * on every turn, including resumed sessions; prior history or compaction cannot substitute for
 * the host's current instructions. This fallback still travels as a user message and cannot
 * provide native system-role priority. CLI-owned history may retain earlier fallback sections;
 * this resolver neither replays nor mutates that history.
 *
 * Pure and synchronous: config-instructions-file staging happens separately. A failed native
 * flag probe returns the prompt fallback and a warning for the launch to log once, even when
 * argv budget selection composes several candidate prompts.
 */
export function resolveSystemPromptOverlayDelivery(input: {
  readonly systemPromptDelivery: RuntimeAgentDef['systemPromptDelivery'];
  readonly overlay: string | null | undefined;
  readonly prompt: string;
}, { capabilities }: { capabilities: RuntimeCapabilityMap | undefined }): SystemPromptOverlayDelivery {
  const { systemPromptDelivery, prompt } = input;
  if (!hasSystemPromptOverlay(input, {})) {
    return { promptPrefix: '', prompt, extraArgs: [], envOverrides: {} };
  }
  const overlay = input.overlay;
  if (systemPromptDelivery?.strategy === 'append-flag') {
    return appendFlagOverlay({ systemPromptDelivery, overlay, prompt }, { capabilities });
  }
  if (systemPromptDelivery?.strategy === 'config-override') {
    // JSON quoting produces a TOML basic string with escaped quotes, newlines and controls.
    const value = `${systemPromptDelivery.key}=${JSON.stringify(overlay)}`;
    return { promptPrefix: '', prompt, extraArgs: [systemPromptDelivery.flag, value], envOverrides: {} };
  }
  if (systemPromptDelivery?.strategy === 'env-var') {
    return { promptPrefix: '', prompt, extraArgs: [], envOverrides: { [systemPromptDelivery.varName]: overlay } };
  }
  if (systemPromptDelivery?.strategy === 'config-instructions-file') {
    // The async staging phase and computeChildEnv deliver this overlay through a config file.
    return { promptPrefix: '', prompt, extraArgs: [], envOverrides: {} };
  }
  return promptDelimitedOverlay({ overlay, prompt });
}

/** A def with a SubagentStart hook gets one when this run allows subagents and has a temp dir and start context. */
export async function addSubagentStartSettings({ def, runInput, options, subagentStart }: {
  readonly def: RuntimeAgentDef;
  readonly subagentStart: AgentRuntimeStrategies['subagentStart'];
  readonly runInput: AgentBuildInput & Pick<AgentExecutorRunInput, 'subagentStartContext'>;
  readonly options: RuntimeBuildOptions;
}, _optional = {}): Promise<void> {
  if (subagentStart && def.subagentStartHook && def.supportsSubagents === true && runInput.nativeCapabilities?.subagents !== false && runInput.filesystemTempDir && runInput.subagentStartContext) {
    options.settings = await subagentStart.prepare({ directory: runInput.filesystemTempDir,
      context: runInput.subagentStartContext, ...(options.settings === undefined ? {} : { settings: options.settings }),
    });
  }
}


/** Phase 11: post-`buildArgs` guard for argv-bound defs whose resolved binary is a Windows shim/.exe — a no-op off-Windows and for non-argv-bound defs. */
export async function guardWindowsCommandLineBudget({ input, deps }: { readonly input: { readonly runId: string; readonly def: RuntimeAgentDef; readonly launchPath: string; readonly args: readonly string[] }; readonly deps: { readonly windowsCmdShimBudget: AgentRuntimePort['launch']['windowsCmdShimBudget']; readonly windowsDirectExeBudget: AgentRuntimePort['launch']['windowsDirectExeBudget']; readonly releaseStagedResources: () => Promise<void>; readonly failBeforeSpawn: FailBeforeSpawn } }
): Promise<void> {
  const windowsBudgetError =
    deps.windowsCmdShimBudget({ def: input.def, resolvedBin: input.launchPath, args: input.args }) ??
    deps.windowsDirectExeBudget({ def: input.def, resolvedBin: input.launchPath, args: input.args });
  if (windowsBudgetError) {
    await deps.releaseStagedResources();
    // `failBeforeSpawn` always rejects (`Promise<never>`); awaiting it propagates that rejection.
    await deps.failBeforeSpawn({ runId: input.runId, code: 'AGENT_PROMPT_TOO_LARGE', message: windowsBudgetError.message });
  }
}

/** Command preparation is part of pre-spawn staging, so failures must release all owned resources. */
export async function prepareRunCommand({ command, args, env, runId }: { command: string; args: string[]; env: NodeJS.ProcessEnv; runId: string }, {
  createInvocation, release, failBeforeSpawn,
}: { createInvocation: ReturnType<typeof createCommandPlanner>; release: () => Promise<void>; failBeforeSpawn: FailBeforeSpawn }): Promise<CommandInvocation> {
  let cause: unknown;
  const invocation = orFallbackSync({
    step: 'Prepare agent command',
    fallback: undefined,
    work: () => createInvocation({ command, args, env }),
  }, { observe: ({ error }) => { cause = error; } });
  if (invocation !== undefined) return invocation;
  await release();
  return failBeforeSpawn({ runId, code: 'AGENT_SPAWN_FAILED', cause, message: 'AgentExecutor: could not prepare agent command' });
}
