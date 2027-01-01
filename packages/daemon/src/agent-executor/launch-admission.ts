import type { AgentLaunchResolution, RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import { applyImagePromptDelivery, type ImagePromptDelivery } from '../image-prompt-delivery.js';
import type { AgentRuntimePort } from '../ports/agent-runtime.js';
import { buildAgentEnv } from './agent-env.js';
import {
  SUPPORTED_STREAM_FORMATS,
  type AgentExecutorCompatibility,
  type AgentExecutorRunInput,
  type FailBeforeSpawn,
  type SupportedStreamFormat,
} from './contracts.js';

/**
 * Narrows a `RuntimeAgentDef.streamFormat` string to the supported
 * families.
 * @param value - The def's raw `streamFormat` string.
 * @returns `true` when `value` is one of the JSON-stream-parser, ACP, pi-rpc, or plain formats this driver wires.
 * @complexity O(1) — fixed membership check.
 * @overallScore 100/100
 */
export function isSupportedStreamFormat(args: { readonly value: string }): args is { readonly value: SupportedStreamFormat } {
  const { value } = args;
  return (SUPPORTED_STREAM_FORMATS as readonly string[]).includes(value);
}

/**
 * The single source of truth for whether this executor can drive a def.
 *
 * It exists because that knowledge was previously reachable only by *calling* `run()` and inspecting
 * the failure. Anything that lists agents for a user to pick from — a discovery route, an agent
 * picker, a CLI healthcheck — needs the same answer *before* a run exists, and had no way to ask it.
 * The observable symptom was a consumer advertising an agent that its own executor then rejected the
 * instant it was selected.
 *
 * `run()` consumes this rather than re-checking the conditions itself, so the discovery-time answer
 * and the run-time guards cannot disagree. A predicate that merely duplicated the guards would be
 * the same bug in a second location.
 *
 * @param def - The def to assess. Must be the **full** `RuntimeAgentDef`, not a projected
 * `DetectedAgent`: that type omits `maxPromptArgBytes`, one of the three prompt-delivery signals
 * checked here, so the argv-bound defs (`aider`, `deepseek`) would be misjudged as unsupported.
 * @returns A discriminated result — see {@link AgentExecutorCompatibility}. The `reason` text is
 * operator-facing and is what `run()` reports as its `AGENT_RUNTIME_UNSUPPORTED` message.
 * @complexity O(1) — fixed field checks.
 * @overallScore 100/100
 */
export function assessAgentExecutorCompatibility({ def }: { readonly def: RuntimeAgentDef }): AgentExecutorCompatibility {
  const format = { value: def.streamFormat };
  if (!isSupportedStreamFormat(format)) {
    return {
      supported: false,
      reason: `AgentExecutor: agent "${def.id}" has streamFormat "${format.value}", which is not implemented in v1 — only ${SUPPORTED_STREAM_FORMATS.join(', ')} are supported`,
    };
  }
  // Reject stale definitions before output is wired: silently streaming them could expose secrets.
  // 'until-close' is supported again (restored 12-01 in child-stdout.ts), so it must pass this gate.
  if (def.stdoutPolicy && !['live', 'line', 'until-close'].includes(def.stdoutPolicy.buffering)) {
    return { supported: false, reason: `AgentExecutor: agent "${def.id}" has an unsupported stdout policy` };
  }
  const streamFormat = format.value;
  if (
    def.externalMcpInjection !== 'external-driver' &&
    streamFormat !== 'acp-json-rpc' &&
    def.promptViaStdin !== true &&
    def.promptViaFile !== true &&
    typeof def.maxPromptArgBytes !== 'number'
  ) {
    return {
      supported: false,
      reason: `AgentExecutor: agent "${def.id}" does not deliver its prompt via stdin, a staged prompt file, or a byte-budgeted argv — v1 has no other prompt delivery path`,
    };
  }
  return { supported: true, streamFormat };
}

/**
 * Whether `run()` can actually drive this def — the discovery-time counterpart to the guards inside
 * `run()`, so a consumer never offers a user an agent that fails the moment it is selected.
 *
 * @param def - The full `RuntimeAgentDef`; see {@link assessAgentExecutorCompatibility} for why a
 * projected `DetectedAgent` is not sufficient.
 * @returns `true` when this executor would attempt the run.
 * @complexity O(1).
 * @overallScore 100/100
 */
export function isAgentExecutorSupported({ def }: { readonly def: RuntimeAgentDef }): boolean {
  return assessAgentExecutorCompatibility({ def: def }).supported;
}

/**
 * Drops `undefined` values so `NodeJS.ProcessEnv` (whose values are
 * `string | undefined`) can feed `resolveAgentLaunch`'s
 * `Record<string, string>` parameter.
 * @param env - The source environment (the caller-supplied `input.env` escape hatch — the
 * default path builds its env via `buildAgentEnv` instead, never this function on `process.env`).
 * @returns A new object containing only the string-valued entries.
 * @complexity O(n) in the number of env entries.
 * @overallScore 100/100
 */
function toStringEnvRecord(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') result[key] = value;
  }
  return result;
}

/** Snapshot only host configuration used by spawn and config staging; credentials stay per-run.
 * Returns an independent allowlisted record. @complexity O(1), fixed key list. */
export function selectAgentExecutorHostEnv({ env, hostEnvNames }: { env: NodeJS.ProcessEnv; hostEnvNames: readonly string[] }, _optional: Record<string, never> = {}): NodeJS.ProcessEnv {
  const selected = buildAgentEnv({ hostEnv: env });
  for (const key of ['AGENT_RUNTIME_HOME', 'AGENT_RUNTIME_RESOURCE_ROOT', 'VP_HOME', 'NPM_CONFIG_PREFIX', 'npm_config_prefix', 'APPDATA', 'LOCALAPPDATA', 'MISE_DATA_DIR', 'FNM_DIR'] as const) {
    if (typeof env[key] === 'string') selected[key] = env[key];
  }
  // Host-configured resolution names are explicit configuration (the runtime's `launch.hostEnvNames()`), never a scan of the env bag.
  for (const key of hostEnvNames) {
    if (typeof env[key] === 'string') selected[key] = env[key];
  }
  return selected;
}

export interface ResolvedDefAndFormat {
  readonly def: RuntimeAgentDef;
  readonly streamFormat: SupportedStreamFormat;
}

/** Phase 1: registry lookup + `assessAgentExecutorCompatibility` guard. */
export async function resolveDefAndStreamFormat({ input, deps }: { readonly input: Pick<AgentExecutorRunInput, 'runId' | 'agentId'>; readonly deps: { readonly getAgentDef: AgentRuntimePort['defs']['get']; readonly failBeforeSpawn: FailBeforeSpawn } }
): Promise<ResolvedDefAndFormat> {
  const def = deps.getAgentDef({ id: input.agentId });
  if (!def && input.agentId === 'external-driver') {
    return deps.failBeforeSpawn({ runId: input.runId, code: 'EXTERNAL_DRIVER_DISABLED', message: 'External driver is disabled.' });
  }
  if (!def) {
    return deps.failBeforeSpawn({ runId: input.runId, code: 'AGENT_NOT_FOUND', message: `AgentExecutor: unknown agentId "${input.agentId}"` });
  }
  const compatibility = assessAgentExecutorCompatibility({ def: def });
  if (!compatibility.supported) {
    return deps.failBeforeSpawn({ runId: input.runId, code: 'AGENT_RUNTIME_UNSUPPORTED', message: compatibility.reason });
  }
  return { def, streamFormat: compatibility.streamFormat };
}

/** Phase 2: image-prompt-delivery augmentation + argv-budget guard for argv-bound defs. */
export async function resolveImageDeliveryAndArgvBudget({ input, deps }: { readonly input: {
    readonly runId: string;
    readonly def: RuntimeAgentDef;
    readonly prompt: string;
    readonly imagePaths: readonly string[] | undefined;
    readonly extraAllowedDirs: readonly string[] | undefined;
  }; readonly deps: { readonly promptArgvBudget: AgentRuntimePort['launch']['promptArgvBudget']; readonly failBeforeSpawn: FailBeforeSpawn } }
): Promise<ImagePromptDelivery> {
  const imageDelivery = applyImagePromptDelivery({ imageDelivery: input.def.imageDelivery, prompt: input.prompt, imagePaths: input.imagePaths, extraAllowedDirs: input.extraAllowedDirs });
  const argvBudgetError = deps.promptArgvBudget({ def: input.def, composed: imageDelivery.prompt });
  if (argvBudgetError) {
    return deps.failBeforeSpawn({ runId: input.runId, code: 'AGENT_PROMPT_TOO_LARGE', message: argvBudgetError.message });
  }
  return imageDelivery;
}

/**
 * Phase 3a: the subprocess environment this run's launch resolution and spawn should use — the
 * caller-supplied escape hatch verbatim, or the deny-by-default `BASELINE_AGENT_ENV_KEYS` allowlist.
 * Pure.
 */
export function resolveRunEnv({ input, hostEnv }: { readonly input: Pick<AgentExecutorRunInput, 'env' | 'credentialEnv'>; readonly hostEnv: NodeJS.ProcessEnv }
): Record<string, string> {
  return input.env !== undefined ? toStringEnvRecord(input.env) : buildAgentEnv({ hostEnv }, { credentialEnv: input.credentialEnv });
}

/** A resolved launch whose `launchPath` is confirmed non-null — see {@link resolveLaunch}. */
export type ConfirmedAgentLaunchResolution = AgentLaunchResolution & { readonly launchPath: string };

/** Phase 3b: launch-path resolution + binary-not-resolved guard. */
export async function resolveLaunch({ input, deps }: { readonly input: { readonly runId: string; readonly def: RuntimeAgentDef; readonly resolvedEnv: Record<string, string> }; readonly deps: { readonly resolveAgentLaunch: AgentRuntimePort['launch']['resolve']; readonly failBeforeSpawn: FailBeforeSpawn } }
): Promise<ConfirmedAgentLaunchResolution> {
  let launch: AgentLaunchResolution;
  try {
    launch = deps.resolveAgentLaunch({ def: input.def }, { configuredEnv: input.resolvedEnv });
  } catch (cause) {
    return deps.failBeforeSpawn({ runId: input.runId, code: 'AGENT_BINARY_NOT_RESOLVED', cause,
      message: 'AgentExecutor: could not resolve the agent executable.' });
  }
  if (!launch.launchPath) {
    return deps.failBeforeSpawn(
      { runId: input.runId, code: 'AGENT_BINARY_NOT_RESOLVED', message: `AgentExecutor: could not resolve an executable for agent "${input.def.id}" (bin "${input.def.bin}")` },
    );
  }
  // Narrowed by the guard above; `resolveAgentLaunch`'s own return type still declares
  // `launchPath: string | null` since it can't know this call site already checked.
  return launch as ConfirmedAgentLaunchResolution;
}
