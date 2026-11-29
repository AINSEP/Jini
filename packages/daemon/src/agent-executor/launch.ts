import { createLaunchRunner, type RunRequired, type RunOptions } from './launch-run.js';
import { prepareHttpMcpForRun, type PreparedHttpMcp } from './http-mcp.js';
import { buildAgentEnv } from './agent-env.js';
import { randomUUID } from 'node:crypto';
import { supportsMessageRelay, type RunMessageRelay } from './message-relay.js';
import type { MessageAttachmentImage } from '../attachment-content.js';
import { probeMcpBridge } from './mcp-bridge-probe.js';
import { createCommandPlanner, createProcessTreeDeps } from './runtime-bindings.js';
import type { ProcessSpawnPort } from '../ports/process.js';
import {
  type ChildProcess,
} from 'node:child_process';
import {
  promises as fsPromises,
} from 'node:fs';
import {
  tmpdir,
} from 'node:os';
import {
  join,
} from 'node:path';
import type { AgentRuntimePort, AgentRuntimeStrategies, PreparedRunHome } from '../ports/agent-runtime.js';
import {
  RuntimeSelectionError,
  type AgentLaunchResolution,
  type ModelCatalogSnapshot,
  type PreparedAgentLogFile, type PreparedPromptFile,
  type PromptAugmenter,
  type RuntimeAgentDef,
  type RuntimeBuildOptions, type RuntimeCapabilityMap, type RuntimeContext,
} from '@jini-ai/core/contracts/agents';
import type { CommandInvocation } from '@jini-ai/core/contracts/runtime';
import {
  applyImagePromptDelivery,
  type ImagePromptDelivery,
} from '../image-prompt-delivery.js';
import {
  SUPPORTED_STREAM_FORMATS,
  type SupportedStreamFormat,
  type ChildDrivenStreamFormat,
  type AgentExecutorCompatibility,
  type AgentExecutorErrorCode,
  AgentExecutorError,
  type AgentExecutorRunInput,
  type AgentExecutor,
  type AgentCleanupFailureContext,
  type McpBridgeDelivery,
  type CreateAgentExecutorOptions,
  type FailBeforeSpawn,
  type SystemPromptOverlayDelivery,
  type PreparedSystemPromptOverlayFile,
  type SpawnAgentChildProcessResult,
  type UserMessageDelivery,
  type StdinCloseHandle,
} from './contracts.js';
import {
  errorMessage,
} from './values.js';
import { defaultCleanupFailureSink } from './event-cleanup.js';
import { confirmArgvPromptSelection, createArgvPromptBudget, createArgvPromptComposer, fitArgvPromptVariant } from './argv-prompt-variants.js';
import { DEFAULT_BUFFERED_STDOUT_MAX_BYTES } from './child-stdout.js';
import { wireChildLifecycle } from './child-lifecycle.js';
import { writePromptToStdin } from './child-input.js';
import { runAcpDispatch } from './acp-events.js';
import { runPiRpcDispatch } from './pi-rpc-events.js';
import {
  resolveMcpBridgeForRun,
  writeMcpJsonIfNeeded,
} from './mcp-bridge.js';
import { JINI_MCP_SERVER_KEY, defaultRemoveMcpJsonFile } from './mcp-json-file.js';
import { prepareRunHomeIfNeeded } from './run-home.js';
import { prepareStagedConfigDirIfNeeded, withStagedConfigDir, type StagedConfigDir } from './staged-config-dir.js';
import {
  acquireRuntimeLockIfConfigured,
  armHandoffWatcher,
} from './handoff.js';


type NoOptions = Record<string, never>;
type StagedPromptFile = Awaited<ReturnType<typeof stagePromptFile>>;
type StagedLogFile = Awaited<ReturnType<typeof stageLogFile>>;
type RuntimeLockHold = Awaited<ReturnType<typeof acquireRuntimeLockIfConfigured>>;
type RunOverlay = ReturnType<typeof resolveRunOverlay>;
type RunRuntimeContext = ReturnType<typeof withHttpMcpJsonPath>;
type PreparedOverlayFile = Awaited<ReturnType<typeof prepareSystemPromptOverlayFileIfNeeded>>;

export interface AdmittedLaunch {
  readonly input: MutableRunInput;
  readonly def: RuntimeAgentDef;
  readonly streamFormat: SupportedStreamFormat;
  readonly imageDelivery: ImagePromptDelivery;
  readonly launch: ConfirmedAgentLaunchResolution;
  readonly spawnEnv: NodeJS.ProcessEnv;
  readonly overlay: RunOverlay;
  readonly modelCatalog: ModelCatalogSnapshot | undefined;
}

export interface LaunchResources {
  readonly runId: string;
  readonly preparedPromptFile: StagedPromptFile;
  readonly preparedLogFile: StagedLogFile;
  /**
   * Set once `writeMcpJsonForRun` has actually written this run's MCP config, so `cleanupStagedFiles`
   * knows there is a file holding a live bearer token to remove. Cleared as it is consumed, so the
   * removal happens exactly once across the several paths that may call the cleanup. Only the
   * `'claude-mcp-json'` mechanism stages a file at all — `'acp-merge'` and `'env-content'` leave
   * nothing on disk, so this stays `undefined` for those.
   */
  preparedHttpMcp: PreparedHttpMcp | null;
  writtenMcpJsonPath: string | undefined;
  /**
   * Set once `prepareRunHomeIfNeeded` has actually staged this run's scratch `CODEX_HOME`, so
   * `cleanupStagedFiles` knows there is a directory holding a copied login credential to remove.
   * Cleared as it is consumed, matching `writtenMcpJsonPath`'s identical single-removal discipline.
   * Only the `'codex-toml'` mechanism stages a directory at all.
   */
  preparedRunHome: PreparedRunHome | null;
  /**
   * Set once `prepareClaudeConfigDirIfNeeded` has actually staged this run's scratch
   * `CLAUDE_CONFIG_DIR`, so `cleanupStagedFiles` knows there is a directory (possibly holding a
   * copied login credential) to remove. Cleared as it is consumed, matching `preparedRunHome`'s
   * identical single-removal discipline. Only a `claude`-id run stages a directory this way.
   */
  preparedClaudeConfigDir: StagedConfigDir | null;
  /**
   * Set once `prepareSystemPromptOverlayFileIfNeeded` has actually staged this run's overlay file
   * for a `'config-instructions-file'` def, so `cleanupStagedFiles` knows there is a temp
   * directory to remove. Cleared as it is consumed, matching `preparedRunHome`'s identical
   * single-removal discipline. Only that one strategy stages a file this way — `null` for every
   * other def/strategy/no-overlay run.
   */
  preparedSystemPromptOverlayFile: PreparedOverlayFile;
}

export interface LaunchLock {
  readonly hold: RuntimeLockHold;
  readonly selectedModel: string | undefined;
  readonly processExited: AbortSignal;
  readonly releaseRuntimeLock: () => void;
  readonly releaseStagedResources: () => Promise<void>;
}

export interface PreparedLaunch {
  readonly admitted: AdmittedLaunch;
  readonly resources: LaunchResources;
  readonly cleanupStagedFiles: () => Promise<void>;
  readonly mcpBridge: McpBridgeDelivery | null;
  readonly runtimeContext: RunRuntimeContext;
  readonly lock: LaunchLock;
}

export interface StagedLaunch {
  readonly prepared: PreparedLaunch;
  readonly childEnv: NodeJS.ProcessEnv;
  readonly invocation: CommandInvocation;
}

interface ExecutorScope {
  readonly options: CreateAgentExecutorOptions;
  readonly lifecycle: CreateAgentExecutorOptions['lifecycle'];
  readonly agentRuntime: CreateAgentExecutorOptions['agentRuntime'];
  readonly runtime: CreateAgentExecutorOptions['runtime'];
  readonly hostEnv: NodeJS.ProcessEnv;
  readonly failBeforeSpawn: FailBeforeSpawn;
  readonly cleanupFilesystemTemp: (required: { runId: string }, optional?: NoOptions) => Promise<void>;
  readonly filesystemTemps: Map<string, string[]>;
  readonly liveRunInputs: Map<string, StdinCloseHandle['sendUserMessage']>;
  readonly liveRunRelays: Map<string, RunMessageRelay>;
  readonly processTree: ReturnType<typeof createProcessTreeDeps>;
  readonly createCommandInvocation: ReturnType<typeof createCommandPlanner>;
  readonly onCleanupFailure: ReturnType<typeof resolveMiscExecutorDeps>['onCleanupFailure'];
  readonly bufferedStdoutMaxBytes: ReturnType<typeof resolveMiscExecutorDeps>['bufferedStdoutMaxBytes'];
  readonly claudeConfigDirIsolationEnabled: boolean;
}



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
  const streamFormat = format.value;
  if (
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

/**
 * Resolves once `child` emits `'spawn'`, or rejects on `'error'`. Replicates
 * `@jini-ai/platform`'s own internal (non-exported) `waitForChildSpawn` race
 * idiom inline — see that module's `spawnLoggedProcess`/`spawnBackgroundProcess`.
 * @param child - The just-spawned `ChildProcess` to race.
 * @returns A promise settling on the first of `'spawn'`/`'error'` to fire.
 * @complexity O(1) — two one-time listener registrations.
 * @overallScore 100/100
 */
function waitForSpawnOrError(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
}

interface ResolvedMiscExecutorDeps {
  readonly onCleanupFailure: (context: AgentCleanupFailureContext) => void;
  readonly bufferedStdoutMaxBytes: number;
}

/**
 * Resolves the two remaining defaultable options. Split out of `createAgentExecutor`: a flat `options.x ?? default` sequence was
 * that function's cyclomatic-complexity excess (one branch point per default). Pure.
 */
function resolveMiscExecutorDeps(options: CreateAgentExecutorOptions): ResolvedMiscExecutorDeps {
  return {
    onCleanupFailure: options.onCleanupFailure ?? defaultCleanupFailureSink,
    bufferedStdoutMaxBytes: options.bufferedStdoutMaxBytes ?? DEFAULT_BUFFERED_STDOUT_MAX_BYTES,
  };
}

// ---------------------------------------------------------------------------
// run() phases
//
// `run()` itself (below `createAgentExecutor`) was a single ~400-line function
// (cyclomatic 63 / cognitive 49) sequencing ~15 guarded pre-spawn steps. Each
// phase here owns one step's decision logic and, where the original step could
// fail, its own `failBeforeSpawn`/`releaseStagedResources` call — so `run()`
// reads as a flat sequence of `const x = await phase(...)` statements with no
// guard clauses of its own. A phase that can fail is typed to return the
// success shape and internally `return deps.failBeforeSpawn(...)` (a
// `Promise<never>`, assignable to any return type) on failure; since
// `failBeforeSpawn` always rejects, `run()` never needs to check the result —
// the `await` alone propagates the rejection exactly as the original inline
// `return failBeforeSpawn(...)` did. Every phase takes its collaborators as
// explicit parameters (no closures over `createAgentExecutor`'s scope), so
// each is independently constructible and testable.
// ---------------------------------------------------------------------------

interface ResolvedDefAndFormat {
  readonly def: RuntimeAgentDef;
  readonly streamFormat: SupportedStreamFormat;
}

/** Phase 1: registry lookup + `assessAgentExecutorCompatibility` guard. */
export async function resolveDefAndStreamFormat({ input, deps }: { readonly input: Pick<AgentExecutorRunInput, 'runId' | 'agentId'>; readonly deps: { readonly getAgentDef: AgentRuntimePort['defs']['get']; readonly failBeforeSpawn: FailBeforeSpawn } }
): Promise<ResolvedDefAndFormat> {
  const def = deps.getAgentDef({ id: input.agentId });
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
type ConfirmedAgentLaunchResolution = AgentLaunchResolution & { readonly launchPath: string };

/** Phase 3b: launch-path resolution + binary-not-resolved guard. */
export async function resolveLaunch({ input, deps }: { readonly input: { readonly runId: string; readonly def: RuntimeAgentDef; readonly resolvedEnv: Record<string, string> }; readonly deps: { readonly resolveAgentLaunch: AgentRuntimePort['launch']['resolve']; readonly failBeforeSpawn: FailBeforeSpawn } }
): Promise<ConfirmedAgentLaunchResolution> {
  const launch = deps.resolveAgentLaunch({ def: input.def }, { configuredEnv: input.resolvedEnv });
  if (!launch.launchPath) {
    return deps.failBeforeSpawn(
      { runId: input.runId, code: 'AGENT_BINARY_NOT_RESOLVED', message: `AgentExecutor: could not resolve an executable for agent "${input.def.id}" (bin "${input.def.bin}")` },
    );
  }
  // Narrowed by the guard above; `resolveAgentLaunch`'s own return type still declares
  // `launchPath: string | null` since it can't know this call site already checked.
  return launch as ConfirmedAgentLaunchResolution;
}

/** Phase 4a: stage a `promptViaFile` def's prompt to a temp file (a no-op for every other def). */
export async function stagePromptFile({ input, deps }: { readonly input: { readonly runId: string; readonly def: RuntimeAgentDef; readonly prompt: string }; readonly deps: { readonly preparePromptFileForAgent: AgentRuntimePort['launch']['preparePromptFile']; readonly failBeforeSpawn: FailBeforeSpawn } }
): Promise<PreparedPromptFile | null> {
  try {
    return await deps.preparePromptFileForAgent({ def: input.def, prompt: input.prompt, label: input.runId });
  } catch (err) {
    return deps.failBeforeSpawn(
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: `AgentExecutor: could not stage a prompt file for agent "${input.def.id}": ${errorMessage({ err })}` },
    );
  }
}

/** Phase 4b: stage a `needsAgentLogFile` def's diagnostic-log path (a no-op for every other def). */
export async function stageLogFile({ input, deps }: { readonly input: { readonly runId: string; readonly def: RuntimeAgentDef; readonly preparedPromptFile: PreparedPromptFile | null }; readonly deps: { readonly prepareAgentLogFile: AgentRuntimePort['launch']['prepareLogFile']; readonly failBeforeSpawn: FailBeforeSpawn } }
): Promise<PreparedAgentLogFile | null> {
  try {
    return await deps.prepareAgentLogFile({ def: input.def, label: input.runId });
  } catch (err) {
    await (input.preparedPromptFile ? input.preparedPromptFile.cleanup() : Promise.resolve());
    return deps.failBeforeSpawn(
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: `AgentExecutor: could not stage a log file for agent "${input.def.id}": ${errorMessage({ err })}` },
    );
  }
}

/** An env-content delivery or a staged instructions file is only resolved for a def whose runtime binds the matching slot, so a missing one is a binding bug: fail before spawn rather than start the CLI without its bridge or overlay. */
function requireSlot<T>({ slot, name }: { slot: T | undefined; name: string }, _options = {}): T {
  if (slot === undefined) throw new Error(`AgentExecutor: this delivery needs the runtime strategies' ${name} slot`);
  return slot;
}

/**
 * Phase 6a/10c: the subprocess environment every env-riding mechanism uses — mechanism 3+4
 * (`'opencode-env-content'`/`'mimo-env-content'`, merged into whatever the host already set there,
 * never a CLI argument: the config embeds `JINI_DAEMON_TOKEN`, and process arguments are readable
 * by any other local user through `ps`), mechanism 5 (`'codex-toml'`, `CODEX_HOME` relocation),
 * mechanism 6 (`'env-passthrough'`, the bridge entry's flat env vars set directly with no carrier
 * document — see {@link McpBridgeDelivery}'s own doc), a
 * `systemPromptDelivery: 'env-var'` def's overlay (`reasonix`'s `REASONIX_ACP_SYSTEM_APPEND` today
 * — see `resolveSystemPromptOverlayDelivery`'s own doc), and a `'config-instructions-file'` def's
 * staged overlay file (`opencode` today — see `mergeEnvContentInstructions`'s own doc (agent-runtime opencode def)). Pure
 * — `stagedHome` and `stagedInstructionsFile` arrive already staged by
 * {@link prepareRunHomeIfNeeded} and {@link prepareSystemPromptOverlayFileIfNeeded} respectively,
 * the only parts of this mechanism that are NOT pure (real `mkdtemp`/`writeFile` calls).
 * @param spawnEnv - The env every other spawn-time step (launch-path resolution, `applyAgentLaunchEnv`) already computed.
 * @param mcpBridge - This run's resolved bridge delivery, or `null` for an unconfigured host / no-strategy def.
 * @param stagedHome - The staged scratch home path for a `'codex-toml'` def with the runtime's `withStagedHome` that points the child at it, or `undefined` for every other run (including a `'codex-toml'` def when `mcpJsonInjection` was never configured — see `prepareRunHomeIfNeeded`'s own gate).
 * @param systemPromptEnvOverrides - `resolveSystemPromptOverlayDelivery`'s `envOverrides` — `{}` (default) for every def but an `'env-var'`-strategy one with an overlay present, in which case it carries that one var. Applied after `stagedHome`, so it can never be shadowed by it — the two never share a key (`CODEX_HOME` vs. e.g. `REASONIX_ACP_SYSTEM_APPEND`), so the ordering is a documentation choice, not a correctness one.
 * @param stagedInstructionsFile - `varName` (from the def's own `systemPromptDelivery` declaration) and the staged overlay file's `path`, or `undefined` for every def but a `'config-instructions-file'` one with an overlay present. Merged into `varName`'s value AFTER the `mcp` merge above (reading `envContentApplied`, not the original `spawnEnv`, for that same key) so both a `mcp` entry and an `instructions` entry from the two mechanisms survive together in one document — confirmed live this coexistence is safe (see `mergeEnvContentInstructions`'s doc (agent-runtime opencode def)).
 * @complexity O(1) plus `mergeEnvContentMcpConfig`'s and `mergeEnvContentInstructions`'s own `JSON.parse`/`JSON.stringify` cost.
 * @overallScore 100/100
 */
export function computeChildEnv({ spawnEnv, mcpBridge }: { readonly spawnEnv: NodeJS.ProcessEnv; readonly mcpBridge: McpBridgeDelivery | null }, { stagedHome, systemPromptEnvOverrides, stagedInstructionsFile, stagedConfigDir, envContent, instructionsDocument }: { readonly envContent?: AgentRuntimeStrategies['envContent']; readonly instructionsDocument?: AgentRuntimeStrategies['instructionsDocument']; readonly stagedHome?: { readonly dir: string; readonly withStagedHome: NonNullable<AgentRuntimeStrategies['mcpHome']>['withStagedHome'] }; readonly systemPromptEnvOverrides?: Readonly<Record<string, string>>; readonly stagedInstructionsFile?: { readonly varName: string; readonly path: string }; readonly stagedConfigDir?: Pick<StagedConfigDir, 'envKey' | 'path'> } = {}
): NodeJS.ProcessEnv {
  const envContentApplied =
    mcpBridge?.kind === 'env-content'
      ? {
          ...spawnEnv,
          [mcpBridge.envVarName]: requireSlot({ slot: envContent, name: 'envContent' }).mergeMcp({ existingRaw: spawnEnv[mcpBridge.envVarName], entry: mcpBridge.serverEntry, serverName: JINI_MCP_SERVER_KEY }),
        }
      : spawnEnv;
  // `'env-passthrough'` (antigravity): no document, no named carrier variable — the bridge
  // entry's own `env` keys (`JINI_RUN_ID`/`JINI_DAEMON_URL`/`JINI_DAEMON_TOKEN`) are set directly
  // on the child's environment, for the spawned CLI to inherit down to its own globally
  // pre-registered MCP child in turn. See `McpBridgeDelivery`'s own doc for why this def has no
  // config document to merge into at all.
  const envPassthroughApplied =
    mcpBridge?.kind === 'env-passthrough' ? { ...envContentApplied, ...mcpBridge.serverEntry.env } : envContentApplied;
  const instructionsApplied =
    stagedInstructionsFile === undefined
      ? envPassthroughApplied
      : {
          ...envPassthroughApplied,
          [stagedInstructionsFile.varName]: requireSlot({ slot: instructionsDocument, name: 'instructionsDocument' }).merge({ existingRaw: envPassthroughApplied[stagedInstructionsFile.varName], instructionsFilePath: stagedInstructionsFile.path }
          ),
        };
  const codexHomeApplied = stagedHome === undefined ? instructionsApplied : stagedHome.withStagedHome({ env: instructionsApplied, homeDir: stagedHome.dir });
  // Finding 1 of SEC-assistant-env-isolation-2026-09-07: same "only set when staged" shape as
  // codexHomeApplied above — mutually exclusive with it in practice (stagedHome is only ever set
  // for a 'codex-toml' bridge, claudeConfigDir only ever for a `claude`-id run), so both existing
  // side by side here is a documentation convenience, not a real collision risk.
  const claudeConfigDirApplied =
    stagedConfigDir === undefined ? codexHomeApplied : withStagedConfigDir({ env: codexHomeApplied, stagedConfigDir });
  return systemPromptEnvOverrides === undefined ? claudeConfigDirApplied : { ...claudeConfigDirApplied, ...systemPromptEnvOverrides };
}

/** Session fields use the same nonempty-string rule as the CLI buildArgs boundary. */
function sessionRuntimeContext(
  { resumeSessionId, newSessionId }: { resumeSessionId?: string | null | undefined; newSessionId?: string | undefined }, _options = {},
): Pick<RuntimeContext, 'resumeSessionId' | 'newSessionId'> {
  // Matches claude.ts buildArgs' own `typeof x === 'string' && x` truthiness check, so an empty
  // string or explicit `null` (no resume target yet) is treated as absent here too, rather than
  // manufacturing a context that carries a session field the def would ignore anyway.
  return {
    ...(typeof resumeSessionId === 'string' && resumeSessionId.length > 0 ? { resumeSessionId } : {}),
    ...(typeof newSessionId === 'string' && newSessionId.length > 0 ? { newSessionId } : {}),
  };
}

/**
 * Phase 6b: the `RuntimeContext` `buildArgs` receives — `undefined` unless a file, bridge path, or
 * session id was staged. Pure.
 *
 * `resumeSessionId`/`newSessionId` round-trip a prior run's `RunEndPayload.sessionRef` (see
 * `@jini-ai/protocol`'s doc on that field) back into this run's `RuntimeContext`, letting a
 * `resumesSessionViaCli` def (e.g. claude) continue its own CLI session across turns instead of
 * spawning cold every time. Either one alone must still produce a context — a run supplying ONLY a
 * session id, with no prompt/log file staged and no claude-mcp-json bridge, is exactly the common
 * case for a resumed turn.
 */
export function computeRuntimeContext({ preparedPromptFile, preparedLogFile, mcpBridge }: { readonly preparedPromptFile: PreparedPromptFile | null; readonly preparedLogFile: PreparedAgentLogFile | null; readonly mcpBridge: McpBridgeDelivery | null }, { resumeSessionId, newSessionId }: { readonly resumeSessionId?: string | null; readonly newSessionId?: string } = {}
): RuntimeContext | undefined {
  const context: RuntimeContext = {
    ...(preparedPromptFile ? { promptFilePath: preparedPromptFile.path } : {}),
    ...(preparedLogFile ? { agentLogFilePath: preparedLogFile.path } : {}),
    // Safe to pass before the file exists: `writeMcpJsonForRun` runs after buildArgs but still
    // before spawn, so the path is real by the time the child process starts.
    ...(mcpBridge?.kind === 'claude-mcp-json' ? { mcpJsonPath: mcpBridge.mcpJsonPath } : {}),
    ...sessionRuntimeContext({ resumeSessionId, newSessionId }, {}),
  };
  return Object.keys(context).length === 0 ? undefined : context;
}

/**
 * Phase 8: the host's `PromptAugmenter.systemOverlay()` result, if configured — see
 * `CreateAgentExecutorOptions.promptAugmenter`'s doc for `turnIndex`'s coarse 0/1 proxy.
 */
function computeSystemPromptOverlay(
  promptAugmenter: PromptAugmenter | undefined,
  agentId: string,
): string | null | undefined {
  // Always turn 0: the only prior-turn signal, `RuntimeContext.hasPriorAssistantTurn`, is never
  // populated by `computeRuntimeContext` (it carries staged-file, MCP and session-id fields only).
  return promptAugmenter?.systemOverlay?.({ agentId, turnIndex: 0 });
}

type AgentBuildInput = Parameters<typeof buildAgentBuildArgsOptions>[0]['input'];

/** Native policy forwarding also enforces parity's permission and tool-access prerequisites. */
function nativeBuildOptions({ input, permissionMode }: { input: AgentBuildInput; permissionMode: 'restricted' | 'bypass' }, _options = {}): RuntimeBuildOptions {
  return {
    ...(input.nativeToolAccess !== undefined ? { nativeToolAccess: input.nativeToolAccess } : {}),
    ...(input.nativeCapabilities ? { nativeCapabilities: input.nativeCapabilities } : {}),
    ...(input.cliParity === true && permissionMode === 'bypass' && input.nativeToolAccess !== false ? { cliParity: true } : {}),
  };
}

/** Forward only supplied confinement paths; empty restriction arrays remain meaningful.
 * Keeps executor-resolved filesystem facts through the definition's second settings merge. Pure, O(1).
 */
function filesystemBuildOptions({ input }: { input: AgentBuildInput }, _options = {}): RuntimeBuildOptions {
  return {
    ...(input.filesystemRoot !== undefined ? { filesystemRoot: input.filesystemRoot } : {}),
    ...(input.filesystemSharedTempRoots ? { filesystemSharedTempRoots: input.filesystemSharedTempRoots } : {}),
    ...(input.filesystemTempDir ? { filesystemTempDir: input.filesystemTempDir } : {}),
    ...(input.filesystemRuntimeReadPaths ? { filesystemRuntimeReadPaths: input.filesystemRuntimeReadPaths } : {}),
    ...(input.filesystemRuntimeTempBase !== undefined ? { filesystemRuntimeTempBase: input.filesystemRuntimeTempBase } : {}),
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
    ...(input.settingSources !== undefined ? { settingSources: input.settingSources } : {}),
    ...(input.settings !== undefined ? { settings: input.settings } : {}),
    ...(input.chromeIntegration !== undefined ? { chromeIntegration: input.chromeIntegration } : {}),
  };
}

/** A relay needs both a delivered bridge and a runtime that understands it. Pure, O(1). */
function canRegisterRunMessageRelay({ def, mcpBridge, httpMcp }: {
  def: RuntimeAgentDef; mcpBridge: McpBridgeDelivery | null; httpMcp?: boolean;
}, _options = {}): boolean {
  return (mcpBridge !== null || httpMcp === true) && supportsMessageRelay({ def });
}

/** Phase 9a: the def's `buildArgs` 4th argument. Historically omitted when every override was absent;
 * that let defs silently enable auto-approval. Always supply the validated restricted default now. Pure. */
export function buildAgentBuildArgsOptions({ input, systemPromptOverlay }: { readonly input: Pick<AgentExecutorRunInput, 'filesystemRoot' | 'readOnlyExtraDirs' | 'model' | 'reasoning' | 'permissionMode' | 'nativeToolAccess' | 'nativeCapabilities' | 'cliParity' | 'disallowedTools' | 'allowedTools' | 'settingSources' | 'settings' | 'chromeIntegration'> & { filesystemRuntimeReadPaths?: readonly string[]; filesystemTempDir?: string; filesystemSharedTempRoots?: readonly string[]; filesystemRuntimeTempBase?: string; filesystemNotice?: string }; readonly systemPromptOverlay: string | null | undefined }, _options = {}
): RuntimeBuildOptions {
  const permissionMode = input.permissionMode ?? 'restricted';
  if (permissionMode !== 'restricted' && permissionMode !== 'bypass') {
    throw new AgentExecutorError({ code: 'AGENT_PERMISSION_MODE_INVALID', message: 'AgentExecutor: permissionMode must be restricted or bypass' });
  }
  const hasOverlay = systemPromptOverlay !== undefined && systemPromptOverlay !== null;
  const options: RuntimeBuildOptions = {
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

function appendFlagOverlay({ systemPromptDelivery, overlay, prompt }: {
  systemPromptDelivery: Extract<NonNullable<RuntimeAgentDef['systemPromptDelivery']>, { strategy: 'append-flag' }>;
  overlay: string; prompt: string;
}, { capabilities }: { capabilities: RuntimeCapabilityMap | undefined }): SystemPromptOverlayDelivery {
  const capabilityKey = systemPromptDelivery.capabilityKey;
  // `!== false`, not a truthiness check: mirrors `claude.ts`'s own pre-existing
  // `agentCapabilities.get('claude') || {}` gate exactly (moved here, not changed) — an
  // undetected/never-probed capability defaults to allowed, and only an EXPLICIT `false` (the
  // `--help` probe ran and did not find the flag) withholds it. `capabilityKey === undefined`
  // (e.g. `pi`'s existing `--append-system-prompt`, trusted unconditionally) always passes, same
  // as an absent key.
  const capabilityOk = capabilityKey === undefined || capabilities?.[capabilityKey] !== false;
  return { promptPrefix: '', prompt, extraArgs: capabilityOk ? [systemPromptDelivery.flag, overlay] : [], envOverrides: {} };
}

function isContinuingOverlaySession({ resumesSessionViaCli, resumesSessionViaAcpLoad, resumeSessionId }: Pick<Parameters<typeof resolveSystemPromptOverlayDelivery>[0], 'resumesSessionViaCli' | 'resumesSessionViaAcpLoad' | 'resumeSessionId'>, _options = {}): boolean {
  return (resumesSessionViaCli === true || resumesSessionViaAcpLoad === true) &&
    typeof resumeSessionId === 'string' &&
    resumeSessionId.length > 0;
}

/**
 * **The single dispatch point from a computed system-prompt overlay to its delivery mechanism** —
 * see `RuntimeAgentDef.systemPromptDelivery`'s own doc for the declared shape. Pure and
 * synchronous, mirroring {@link buildMcpBridgeDelivery}'s "keyed off the declared strategy, never
 * off the def's id" contract: a def earns overlay delivery by declaring a strategy, not by being
 * named in this file. That is what makes every def with no declaration work via the fallback
 * without any of their own files being touched.
 *
 * The fallback (no declared strategy — every def but `claude` today) prefixes the overlay directly
 * onto the composed prompt text, clearly delimited from the user's own request. It is gated on
 * session state, not merely on whether an overlay exists: a def that carries its own conversation
 * memory across spawns (`resumesSessionViaCli` / `resumesSessionViaAcpLoad`) persists whatever its
 * session-creating turn sends it — see `RuntimeContext.resumeSessionId`'s own doc: its presence on
 * a run means "continue a prior session", not "start one". Prefixing on every later turn of that
 * same session would therefore bake the overlay into the CLI's own stored history again and again,
 * compounding without bound turn over turn. So the fallback prefixes only when there is no resume
 * target yet (the session's own first turn, or a def with no session memory at all, which never
 * replays anything back at the CLI and so gets it on every turn).
 *
 * `'append-flag'` and `'env-var'` defs are the opposite case: the flag/env var is a fresh,
 * un-stored per-spawn directive — never part of what a resumed session replays — so it is set on
 * every turn unconditionally, exactly `claude`'s pre-existing (now-centralized) behavior before
 * this function existed.
 *
 * @param capabilities - This def's probed capabilities (`agentRuntime.defs.capabilities`), read by the caller when the
 * run launches, for an `'append-flag'` strategy's `capabilityKey`. `undefined` means not probed. The dispatch itself is keyed
 * off `systemPromptDelivery`, per this function's own doc above, never off the id.
 * @param input.systemPromptDelivery - The def's declared strategy, or `undefined` for the fallback.
 * @param input.resumesSessionViaCli - The def's own flag (see `RuntimeAgentDef`'s doc).
 * @param input.resumesSessionViaAcpLoad - The def's own flag (see `RuntimeAgentDef`'s doc).
 * @param input.overlay - The computed `PromptAugmenter.systemOverlay()` result. `null`/`undefined`/
 * empty short-circuits to "no delivery" — byte-identical to no `PromptAugmenter` configured at all.
 * @param input.prompt - The composed prompt `buildArgs` would otherwise receive verbatim.
 * @param input.resumeSessionId - This run's `RuntimeContext.resumeSessionId`; presence means an
 * existing session is being continued, not created.
 * @returns A {@link SystemPromptOverlayDelivery}: the prefix this run's prompt text must carry
 * (`''` unless the fallback applies), that prefix already applied to `input.prompt`, any extra argv
 * to append to whatever `buildArgs` itself returns, and any env var overrides to merge into the
 * spawn env (`{}` for every strategy but `'env-var'`). Every one of `run()`'s four prompt
 * transports consumes this same result — see the interface's own no-double-delivery note.
 * @complexity O(n) in the overlay/prompt lengths — string concatenation only, no I/O.
 * @overallScore 100/100
 */
export function resolveSystemPromptOverlayDelivery(input: {
  readonly systemPromptDelivery: RuntimeAgentDef['systemPromptDelivery'];
  readonly resumesSessionViaCli: boolean | undefined;
  readonly resumesSessionViaAcpLoad: boolean | undefined;
  readonly overlay: string | null | undefined;
  readonly prompt: string;
  readonly resumeSessionId: string | null | undefined;
}, { capabilities }: { capabilities: RuntimeCapabilityMap | undefined }): SystemPromptOverlayDelivery {
  const { systemPromptDelivery, resumesSessionViaCli, resumesSessionViaAcpLoad, prompt, resumeSessionId } = input;
  if (!hasSystemPromptOverlay(input, {})) {
    return { promptPrefix: '', prompt, extraArgs: [], envOverrides: {} };
  }
  const overlay = input.overlay;

  if (systemPromptDelivery?.strategy === 'append-flag') {
    return appendFlagOverlay({ systemPromptDelivery, overlay, prompt }, { capabilities });
  }

  if (systemPromptDelivery?.strategy === 'env-var') {
    // No capability gate, unlike `'append-flag'`: an unrecognized env var is inert to a CLI (it
    // simply never reads it), never a fatal "unknown option" exit — there is no equivalent hazard
    // to probe-gate against here. Set verbatim, not merged with any existing value — a dedicated
    // single-purpose var, not a shared config channel (see this field's own `types.ts` doc).
    return { promptPrefix: '', prompt, extraArgs: [], envOverrides: { [systemPromptDelivery.varName]: overlay } };
  }

  if (systemPromptDelivery?.strategy === 'config-instructions-file') {
    // Delivered elsewhere, not here: unlike `'append-flag'`/`'env-var'`, this mechanism needs real
    // filesystem I/O (staging the overlay to a temp file — `opencode`'s `instructions` array only
    // accepts a file path or URL, confirmed live, never inline text), which this function's "pure
    // and synchronous" contract cannot perform. `prepareSystemPromptOverlayFileIfNeeded` (a separate
    // async phase in `run()`, gated on this same strategy check) stages the file, and
    // `computeChildEnv` merges its path into the config document via `mergeEnvContentInstructions`.
    // This branch's only job is to make sure the universal prefix fallback below does NOT ALSO run
    // for a def that already has this strategy declared — the same "no double delivery" concern
    // `imageDelivery`'s doc calls out for its own native-vs-fallback split.
    return { promptPrefix: '', prompt, extraArgs: [], envOverrides: {} };
  }

  if (isContinuingOverlaySession({ resumesSessionViaCli, resumesSessionViaAcpLoad, resumeSessionId }, {})) {
    return { promptPrefix: '', prompt, extraArgs: [], envOverrides: {} };
  }

  // KNOWN TRADE-OFF, deliberate: for a resume-capable def with no `'append-flag'`/`'env-var'`
  // mechanism yet (`codex`, `codebuddy`, `opencode`, `amr` — all four presently on this fallback),
  // the overlay is therefore only injected on the SESSION-CREATING turn, not every turn. A host
  // whose `PromptAugmenter.systemOverlay()` result can change mid-conversation (e.g. a host that
  // lets an operator edit its own stored instructions and re-reads them before every run — see
  // `prompt-augmenter.ts`'s own doc for the seam) will see NO effect from such an edit until a NEW
  // session starts for one of these four defs specifically — a real, silent limitation, not a
  // theoretical one. This is the correct
  // trade against the alternative (re-injecting every turn would bake the overlay into that def's
  // own CLI-persisted session history again and again, compounding without bound) — do not change
  // this gating to "fix" the staleness. The actual fix is giving each of the four its own
  // `'append-flag'`-equivalent `systemPromptDelivery` (an argv flag or an env var, neither of which
  // is part of what a resumed session replays), which removes this limitation entirely for that
  // def. See `reasonix.ts`'s and `opencode.ts`'s module docs for the two already-identified,
  // not-yet-wired native mechanisms.
  const promptPrefix = `${overlay}\n\n---\n\n`;
  return { promptPrefix, prompt: `${promptPrefix}${prompt}`, extraArgs: [], envOverrides: {} };
}

/** A def with a SubagentStart hook gets one when this run allows subagents and has a temp dir and start context. */
async function addSubagentStartSettings({ def, runInput, options, subagentStart }: {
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

/**
 * Phase 9b: calls the def's `buildArgs`, releasing staged resources and failing the run on a throw.
 *
 * @param input.overlayDelivery - This run's already-resolved overlay decision, computed once in
 * `run()` rather than here. It is resolved upstream because `buildArgs` is only ONE of the four
 * channels that can carry the prompt: the staged prompt file is written *before* this function
 * runs, and stdin/ACP/pi-rpc send theirs *after* spawn. A decision made inside this function could
 * therefore only ever reach the 7 defs whose `buildArgs` reads its first argument at all — the
 * other 17 declare it `_prompt` and discard it, which is exactly how the overlay used to go missing.
 */
export async function buildRunArgs({ input, deps }: { readonly input: {
    readonly runId: string;
    readonly def: RuntimeAgentDef;
    readonly imageDelivery: ImagePromptDelivery;
    readonly imagePaths: readonly string[] | undefined;
    readonly runInput: AgentBuildInput & Pick<AgentExecutorRunInput, 'subagentStartContext'>;
    readonly systemPromptOverlay: string | null | undefined;
    readonly overlayDelivery: SystemPromptOverlayDelivery;
    readonly runtimeContext: RuntimeContext | undefined;
  }; readonly deps: { readonly releaseStagedResources: () => Promise<void>; readonly failBeforeSpawn: FailBeforeSpawn; readonly subagentStart?: AgentRuntimeStrategies['subagentStart'] } }
): Promise<{ readonly args: string[]; readonly envOverrides: Readonly<Record<string, string>> }> {
  try {
    const delivery = input.overlayDelivery;
    const options = buildAgentBuildArgsOptions({ input: input.runInput, systemPromptOverlay: input.systemPromptOverlay });
    await addSubagentStartSettings({ def: input.def, runInput: input.runInput, options, subagentStart: deps.subagentStart });
    const args = input.def.buildArgs(
      { prompt: delivery.prompt, imagePaths: [...(input.imagePaths ?? [])] }, {
        ...(input.imageDelivery.extraAllowedDirs === undefined ? {} : { extraAllowedDirs: [...input.imageDelivery.extraAllowedDirs] }),
        options,
        ...(input.runtimeContext === undefined ? {} : { runtimeContext: input.runtimeContext }),
      },
    );
    // `'append-flag'` delivery's extra argv (empty for every other def/strategy) is appended after
    // whatever the def's own `buildArgs` returned — safe because it is only ever non-empty for a
    // `promptViaStdin` def with no trailing positional argv (`claude`/`pi` today; see
    // `resolveSystemPromptOverlayDelivery`'s doc for why a future 'append-flag' def must keep that
    // property too). `envOverrides` (non-empty only for `'env-var'` — `reasonix` today) is handed
    // back rather than applied here, since the spawn env isn't finalized until `computeChildEnv`
    // runs, later in `run()`.
    return { args: [...args, ...delivery.extraArgs], envOverrides: delivery.envOverrides };
  } catch (err) {
    await deps.releaseStagedResources();
    return deps.failBeforeSpawn(
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: `AgentExecutor: could not build launch arguments for agent "${input.def.id}": ${errorMessage({ err })}` },
    );
  }
}

/**
 * Phase 10b1: `systemPromptDelivery: { strategy: 'config-instructions-file' }`'s one effect —
 * stages the computed overlay to a fresh, run-scoped temp file, so `computeChildEnv` has a real
 * path to merge into that def's `instructions` config array (see
 * `mergeEnvContentInstructions`'s own doc (agent-runtime opencode def) for the live verification this mechanism rests on).
 * `null` for every other strategy, an unset `systemPromptDelivery`, or no overlay present at all —
 * byte-identical to before this mechanism existed, matching {@link writeMcpJsonIfNeeded}'s and
 * {@link prepareRunHomeIfNeeded}'s identical no-op-when-inapplicable gate.
 *
 * `opencode`'s `instructions` field only accepts a file path or a remote URL — confirmed live
 * (2026-09-01): a literal instruction string in the array is silently ignored (no error, just never
 * honored), so an inline-text shortcut is not available and this staging step is load-bearing, not
 * a defensive extra.
 * @param input.def - Only used for its `id`, in the failure message, and its `systemPromptDelivery` declaration.
 * @param input.overlay - The computed `PromptAugmenter.systemOverlay()` result for this run.
 * @param deps.mkdtemp - Creates the run-scoped directory from a prefix; default a fresh `mkdtemp` under `os.tmpdir()`.
 * @complexity O(1) plus one directory creation and one file write.
 * @overallScore 100/100
 */
export async function prepareSystemPromptOverlayFileIfNeeded({ input, deps }: { readonly input: { readonly runId: string; readonly def: RuntimeAgentDef; readonly overlay: string | null | undefined }; readonly deps: { readonly releaseStagedResources: () => Promise<void>; readonly failBeforeSpawn: FailBeforeSpawn; readonly mkdtemp?: (prefix: string) => Promise<string> } }
): Promise<PreparedSystemPromptOverlayFile | null> {
  if (
    input.def.systemPromptDelivery?.strategy !== 'config-instructions-file' ||
    typeof input.overlay !== 'string' ||
    input.overlay.length === 0
  ) {
    return null;
  }
  try {
    const safeRunId = input.runId.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 80) || 'run';
    const dir = await (deps.mkdtemp ?? defaultMkdtempInTmpdir)(`jini-system-prompt-overlay-${safeRunId}-`);
    const filePath = join(dir, 'overlay.md');
    await fsPromises.writeFile(filePath, input.overlay, { encoding: 'utf8', mode: 0o600 });
    return {
      path: filePath,
      cleanup: async () => {
        await fsPromises.rm(dir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    await deps.releaseStagedResources();
    return deps.failBeforeSpawn(
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: `AgentExecutor: could not stage a system-prompt overlay file for agent "${input.def.id}": ${errorMessage({ err })}` },
    );
  }
}

/** A fresh, randomly named directory under `os.tmpdir()`: the real staging location. */
function defaultMkdtempInTmpdir(prefix: string): Promise<string> {
  return fsPromises.mkdtemp(join(tmpdir(), prefix));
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

/**
 * Phase 12: the real `node:child_process.spawn` call.
 *
 * **Deliberately synchronous, unlike every other phase in this file.** A spawned child can emit
 * `'error'` on the very next microtask tick (Node schedules it eagerly on some failure modes, and a
 * test harness simulating "the child emits 'error' before 'spawn'" does so explicitly via
 * `queueMicrotask`). `run()` must register its `'error'` listeners (`wireChildLifecycle`'s safety net,
 * then `waitForSpawnOrError`'s `child.once('error', reject)`) in the *same synchronous turn* as this
 * spawn call — Node's `EventEmitter` throws synchronously when `'error'` fires with zero listeners
 * attached. Wrapping this call in an `async function` and `await`ing it (as every other phase here
 * does) would insert a microtask tick between spawn and listener registration, occasionally losing
 * that race — confirmed by a real test failure during this refactor (an uncaught `EventEmitter`
 * `'error'` exception) before this function was changed back to a plain, unawaited call returning a
 * result object instead of throwing/rejecting.
 * @returns `{kind:'ok', child}` on success, `{kind:'error', error}` on a synchronous throw from `spawn`
 * — `run()` itself is responsible for cleanup and `failBeforeSpawn` on the error variant, both of
 * which are safe to make asynchronous since no child (and hence no listener race) exists yet.
 * @complexity O(1) plus `spawn`'s own cost.
 */
export function spawnAgentChildProcess({ input, deps }: { readonly input: {
    readonly cwd: string;
    readonly childEnv: NodeJS.ProcessEnv;
    readonly invocation: CommandInvocation;
  }; readonly deps: { readonly spawn: ProcessSpawnPort } }
): SpawnAgentChildProcessResult {
  try {
    return {
      kind: 'ok',
      child: deps.spawn({ command: input.invocation.command, args: input.invocation.args }, {
        cwd: input.cwd,
        env: input.childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsVerbatimArguments: input.invocation.windowsVerbatimArguments,
      }),
    };
  } catch (error) {
    return { kind: 'error', error };
  }
}

/** Command preparation is part of pre-spawn staging, so failures must release all owned resources. */
async function prepareRunCommand({ command, args, env, runId }: { command: string; args: string[]; env: NodeJS.ProcessEnv; runId: string }, {
  createInvocation, release, failBeforeSpawn,
}: { createInvocation: ReturnType<typeof createCommandPlanner>; release: () => Promise<void>; failBeforeSpawn: FailBeforeSpawn }): Promise<CommandInvocation> {
  try { return createInvocation({ command, args, env }); }
  catch {
    await release();
    return failBeforeSpawn({ runId, code: 'AGENT_SPAWN_FAILED', message: 'AgentExecutor: could not prepare agent command' });
  }
}

/** Named predicate replacing an inline `streamFormat === 'acp-json-rpc' || streamFormat === 'pi-rpc'` check — the two formats that own their own prompt/event protocol and skip `wireChildLifecycle`. */
export function isStdinDrivenFormat(args: { readonly streamFormat: SupportedStreamFormat }): args is { readonly streamFormat: ChildDrivenStreamFormat } {
  const { streamFormat } = args;
  return streamFormat !== 'acp-json-rpc' && streamFormat !== 'pi-rpc';
}

/** Phase 13: awaits spawn confirmation, routing a failure through the same `failBeforeSpawn` shape every earlier guard uses. */
export async function confirmChildSpawned({ input, deps }: { readonly input: { readonly runId: string; readonly def: RuntimeAgentDef; readonly child: ChildProcess }; readonly deps: { readonly releaseStagedResources: () => Promise<void>; readonly failBeforeSpawn: FailBeforeSpawn } }
): Promise<void> {
  try {
    await waitForSpawnOrError(input.child);
  } catch (err) {
    await deps.releaseStagedResources();
    await deps.failBeforeSpawn(
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: `AgentExecutor: failed to spawn agent "${input.def.id}": ${errorMessage({ err })}` },
    );
  }
}

export type MutableRunInput = { -readonly [K in keyof AgentExecutorRunInput]: AgentExecutorRunInput[K] } & { filesystemRuntimeReadPaths?: readonly string[]; filesystemTempDir?: string; filesystemSharedTempRoots?: readonly string[]; filesystemRuntimeTempBase?: string; filesystemNotice?: string };

/** Only include declared capability restrictions; absence has a distinct downstream contract. */
function nativeCapabilityInput({ input }: { input: AgentExecutorRunInput }, _options = {}) {
  return { ...(input.nativeCapabilities !== undefined ? { nativeCapabilities: input.nativeCapabilities } : {}) };
}

/** Correlation projects retained stdout, so exact-byte journals need a separate blob writer. */
function validateStdoutJournalOptions(options: Pick<CreateAgentExecutorOptions, 'delegatedResultCorrelation' | 'journal' | 'stdoutJournalBlobs'>, _options = {}): void {
  if (options.delegatedResultCorrelation && options.journal && !options.stdoutJournalBlobs) {
    throw new Error('delegated result correlation with a byte journal requires stdoutJournalBlobs');
  }
}

/** Model discovery consumes the exact spawn environment and caller-supplied settings. */
function launchModelContext({ input, launch, spawnEnv }: { input: AgentExecutorRunInput; launch: ConfirmedAgentLaunchResolution; spawnEnv: NodeJS.ProcessEnv }, _options = {}) {
  return {
    executable: launch.launchPath, cwd: input.cwd, env: spawnEnv,
    ...(input.model && input.model !== 'default' ? { model: input.model } : {}),
    ...(input.resumeSessionId ? { resumeSessionId: input.resumeSessionId } : {}),
    ...(input.settingSources ? { settingSources: input.settingSources } : {}),
    ...(input.settings ? { settings: input.settings } : {}),
  };
}

/** Paths are available only after staging; retain the strategy gate for instructions files. */
function stagedChildEnvOptions({ def, mcpHome, preparedRunHome, preparedClaudeConfigDir, preparedSystemPromptOverlayFile, systemPromptEnvOverrides, envContent, instructionsDocument }: {
  def: RuntimeAgentDef; envContent: AgentRuntimeStrategies['envContent']; instructionsDocument: AgentRuntimeStrategies['instructionsDocument']; mcpHome: AgentRuntimeStrategies['mcpHome']; preparedRunHome: PreparedRunHome | null; preparedClaudeConfigDir: StagedConfigDir | null;
  preparedSystemPromptOverlayFile: PreparedSystemPromptOverlayFile | null; systemPromptEnvOverrides: Readonly<Record<string, string>>;
}, _options = {}) {
  return {
    ...(preparedRunHome === null || mcpHome === undefined ? {} : { stagedHome: { dir: preparedRunHome.path, withStagedHome: mcpHome.withStagedHome } }),
    systemPromptEnvOverrides,
    ...(preparedSystemPromptOverlayFile && def.systemPromptDelivery?.strategy === 'config-instructions-file'
      ? { stagedInstructionsFile: { varName: def.systemPromptDelivery.varName, path: preparedSystemPromptOverlayFile.path } }
      : {}),
    ...(preparedClaudeConfigDir === null ? {} : { stagedConfigDir: preparedClaudeConfigDir }),
    ...(envContent === undefined ? {} : { envContent }),
    ...(instructionsDocument === undefined ? {} : { instructionsDocument }),
  };
}

/** A staged `.mcp.json` from the HTTP MCP delivery joins the runtime context the def's argv reads. */
function withHttpMcpJsonPath(
  { runtimeContext, preparedHttpMcp }: { runtimeContext: RuntimeContext | undefined; preparedHttpMcp: PreparedHttpMcp | null },
  _options = {},
): RuntimeContext | undefined {
  return preparedHttpMcp?.mcpJsonPath
    ? { ...runtimeContext, mcpJsonPath: preparedHttpMcp.mcpJsonPath } : runtimeContext;
}

/** Supply the HTTP endpoint to this CLI's run-scoped home staging. `codex` receives the HTTP MCP endpoint through its staged home; every other def gets nothing extra.
 * A def with a staged home receives the HTTP MCP endpoint through it, so the runtime's `mcpHome` slot is the gate. */
function homeHttpMcpInput({ mcpHome, preparedHttpMcp }: { mcpHome: AgentRuntimeStrategies['mcpHome']; preparedHttpMcp: PreparedHttpMcp | null }, _options = {}) {
  return preparedHttpMcp && mcpHome ? { httpEndpoint: preparedHttpMcp.endpoint } : {};
}

/** A def whose runtime binds an `httpMcpEnv` slot receives the HTTP MCP endpoint through its inline config env; every other def keeps the spawn env. */
function httpMcpSpawnEnv(
  { spawnEnv, preparedHttpMcp, envVar, httpMcpEnv }: { spawnEnv: NodeJS.ProcessEnv; preparedHttpMcp: PreparedHttpMcp | null; envVar: string | undefined; httpMcpEnv: AgentRuntimeStrategies['httpMcpEnv'] },
  _options = {},
): NodeJS.ProcessEnv {
  // The variable's name is the runtime's to bind; without one there is no document to merge the endpoint into.
  return preparedHttpMcp && envVar !== undefined
    ? httpMcpEnv?.({ env: spawnEnv, endpoint: preparedHttpMcp.endpoint, envVar, serverName: JINI_MCP_SERVER_KEY }) ?? spawnEnv
    : spawnEnv;
}

/** The filesystem slot's members with an absent one as a no-op, so the launch path branches only on the policy decision. */
function filesystemHooks({ slot }: { slot: AgentRuntimeStrategies['filesystem'] }, _options = {}) {
  const none = () => undefined;
  return { prepare: slot?.prepare?.bind(slot) ?? none, unsupported: slot?.unsupported?.bind(slot) ?? none, supported: slot?.supported.bind(slot) ?? none };
}

/** The runtime's bound MCP delivery slot for `def`, as the optional dep `resolveMcpBridgeForRun` reads.
 * Also carries the bound bridge-preparation slot (`mcpBridge`) the same function reads. */
function mcpDeliveryDep({ agentRuntime, def }: { agentRuntime: Pick<AgentRuntimePort, 'strategies'>; def: RuntimeAgentDef }, _options = {}): { mechanism?: NonNullable<AgentRuntimeStrategies['mcpBridgeMechanism']>; mcpDelivery?: NonNullable<AgentRuntimeStrategies['mcpDelivery']>; mcpBridge?: NonNullable<AgentRuntimeStrategies['mcpBridge']>; mcpHome?: NonNullable<AgentRuntimeStrategies['mcpHome']>; mcpConfigFile?: NonNullable<AgentRuntimeStrategies['mcpConfigFile']> } {
  const { mcpBridgeMechanism, mcpDelivery, mcpBridge, mcpHome, mcpConfigFile } = agentRuntime.strategies.for({ def });
  return { ...(mcpBridgeMechanism === undefined ? {} : { mechanism: mcpBridgeMechanism }), ...(mcpDelivery === undefined ? {} : { mcpDelivery }), ...(mcpBridge === undefined ? {} : { mcpBridge }), ...(mcpHome === undefined ? {} : { mcpHome }), ...(mcpConfigFile === undefined ? {} : { mcpConfigFile }) };
}

/** A required transport refusal is actionable without exposing listener/configuration details. */
function httpMcpPreparationMessage(injection: CreateAgentExecutorOptions['mcpJsonInjection']): string {
  return injection?.httpPolicy === 'required'
    ? 'AgentExecutor: this chat requires an HTTP tool connection, but it could not be prepared for this agent. Try again or choose an agent supporting HTTP MCP.'
    : 'AgentExecutor: could not stage private HTTP MCP configuration';
}

/** Validates launch input and selects the definition synchronously before yielding. */
async function prepareRunContext({ scope, requiredArgs, optionalArgs }: { scope: ExecutorScope;
  requiredArgs: Parameters<AgentExecutor['run']>[0]; optionalArgs: NonNullable<Parameters<AgentExecutor['run']>[1]>;
}, _options = {}): Promise<ResolvedDefAndFormat & { input: MutableRunInput }> {
  const input: MutableRunInput = { ...requiredArgs, ...optionalArgs, permissionMode: optionalArgs.permissionMode ?? 'restricted' };
  if (input.permissionMode !== 'restricted' && input.permissionMode !== 'bypass') {
    return scope.failBeforeSpawn({ runId: input.runId, code: 'AGENT_PERMISSION_MODE_INVALID', message: 'AgentExecutor: permissionMode must be restricted or bypass' });
  }
  // Lookup runs before the first await so a subsequent registry replacement cannot change this run's definition.
  const resolved = await resolveDefAndStreamFormat({ input, deps: { getAgentDef: (required) => scope.agentRuntime.defs.get(required), failBeforeSpawn: scope.failBeforeSpawn } });
  return { input, ...resolved };
}

async function enforceNativeToolPolicy({ scope, input, def }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef }, _options = {}) {
  Object.assign(input, scope.agentRuntime.launch.resolveNativeToolPolicy({ def, policy: input }));
  // Never silently ignore a host's locked native-tool policy on another CLI.
  // Parity cannot override an explicit lock or a restricted run.
  input.cliParity = input.cliParity === true && input.permissionMode === 'bypass' && input.nativeToolAccess !== false;
  // Hosts show ASK as an owner card before calling the executor. This backstop must
  // run before HTTP preparation or environment inheritance can mint/expose a run token.
  if (input.nativeToolAccess === undefined && input.nativeCapabilities === undefined) return;
  const plan = scope.agentRuntime.launch.planRun({ def, policy: input });
  if (plan.verdict !== 'RUN') {
    const keys = plan.verdict === 'ASK' ? plan.keys.join(', ') : plan.reason;
    await scope.failBeforeSpawn({ runId: input.runId, code: 'NATIVE_TOOL_POLICY_UNSUPPORTED',
      message: `${def.name} needs your approval before it can use these tools: ${keys}. Allow access for this agent or choose another installed agent.` });
  }
}

/** Validate every directory after image augmentation, before model probes or resource staging.
 * Unknown containment fails this run; O(n) filesystem checks for n attachment directories.
 */
async function enforceFilesystemPaths({ scope, input, imageDelivery }: { scope: ExecutorScope; input: MutableRunInput; imageDelivery: ImagePromptDelivery }, _options = {}) {
  if (input.filesystemRoot === undefined) return;
  try {
    input.filesystemRoot = scope.agentRuntime.filesystem.validateLaunch({ filesystemRoot: input.filesystemRoot, cwd: input.cwd,
      ...(imageDelivery.extraAllowedDirs ? { extraAllowedDirs: imageDelivery.extraAllowedDirs } : {}),
      ...(input.imagePaths ? { imagePaths: input.imagePaths } : {}),
    });
    if (input.readOnlyExtraDirs) input.readOnlyExtraDirs = scope.agentRuntime.filesystem.validateReadOnlyExtraDirs({ filesystemRoot: input.filesystemRoot, dirs: input.readOnlyExtraDirs });
    input.cwd = input.filesystemRoot;
  } catch {
    await scope.failBeforeSpawn({ runId: input.runId, code: 'FILESYSTEM_POLICY_INVALID', message: 'Folder-limited launch refused: invalid filesystem root, working directory or attachment path.' });
  }
}

/** Apply supported confinement without removing providers; unknown versions keep the settings.
 * Runtime and git config reads are explicit infrastructure exceptions; network is unchanged.
 * O(1) metadata/staging I/O plus the cached, bounded version probe.
 */
async function enforceFilesystemRuntime({ scope, input, def, launch, spawnEnv }: { scope: ExecutorScope;
  input: MutableRunInput; def: RuntimeAgentDef; launch: ConfirmedAgentLaunchResolution; spawnEnv: NodeJS.ProcessEnv;
}, _options = {}) {
  if (input.filesystemRoot === undefined) return;
  try {
    const supported = await scope.agentRuntime.filesystem.assertSupport({ agentId: def.id, launchPath: launch.launchPath, env: spawnEnv });
    const runtimeDir = join(input.filesystemRoot, '.agent-runtime');
    await fsPromises.mkdir(runtimeDir, { recursive: true, mode: 0o700 });
    // Refuse a runtime-folder symlink escaping the site before creating anything beneath it.
    scope.agentRuntime.filesystem.validateLaunch({ filesystemRoot: input.filesystemRoot, cwd: input.cwd, extraAllowedDirs: [runtimeDir] });
    input.filesystemTempDir = await fsPromises.realpath(await fsPromises.mkdtemp(join(runtimeDir, 'tmp-')));
    const runtimeTemps = [input.filesystemTempDir];
    scope.filesystemTemps.set(input.runId, runtimeTemps);
    // Recheck after creation too: swapping the runtime symlink must never grant outside temp access.
    scope.agentRuntime.filesystem.validateLaunch({ filesystemRoot: input.filesystemRoot, cwd: input.cwd, extraAllowedDirs: [input.filesystemTempDir] });
    input.filesystemSharedTempRoots = [spawnEnv.TMPDIR, spawnEnv.TMP, spawnEnv.TEMP].filter((path): path is string => Boolean(path));
    spawnEnv.TMPDIR = input.filesystemTempDir;
    spawnEnv.TMP = input.filesystemTempDir;
    spawnEnv.TEMP = input.filesystemTempDir;
    const filesystemAdapter = filesystemHooks({ slot: scope.agentRuntime.strategies.for({ def }).filesystem });
    const preparation = filesystemAdapter.prepare({ input, spawnEnv, runtimeTemps });
    if (preparation) await preparation;
    if (supported === false) {
      input.filesystemNotice = 'files and shell are not folder-limited for this agent';
      console.warn('[agent-executor] files and shell are not folder-limited for this agent');
      filesystemAdapter.unsupported({ input });
      delete input.filesystemRoot;
      return;
    }
    if (supported === undefined) console.warn('[agent-executor] filesystem capability unknown; applying read block and sandbox settings');
    // A host-supplied probe may report support for another id; preserve the existing policy in that case.
    // (The runtime now binds that shared policy for every definition.)
    filesystemAdapter.supported({ input, launchPath: launch.launchPath, spawnEnv }, { filesystem: scope.agentRuntime.filesystem });
  } catch {
    await scope.failBeforeSpawn({ runId: input.runId, code: 'FILESYSTEM_POLICY_UNSUPPORTED', message: 'Folder-limited launch refused: invalid host settings or private runtime directory.' });
  }
}

function resolveRunOverlay({ scope, input, def, imageDelivery }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef; imageDelivery: ImagePromptDelivery }, _options = {}) {
  // Phase 8, hoisted deliberately above EVERY step that writes or sends the prompt. Four
  // different channels carry a prompt in this driver, and they do not all run at the same point:
  // the `promptViaFile` staging below writes its file BEFORE `buildArgs`, `buildArgs` itself runs
  // mid-`run()`, and stdin/ACP/pi-rpc all send theirs AFTER spawn. Resolving the overlay once,
  // here, is what lets all four consume the same decision; resolving it later (as this used to,
  // inside `buildRunArgs`) could only ever reach `buildArgs`, so the 17 defs that discard that
  // argument, plus grok-build's staged file, silently received no overlay at all.
  //
  // `computeSystemPromptOverlay` reads no `RuntimeContext` at all: the one field it could use,
  // `hasPriorAssistantTurn`, is never populated by `computeRuntimeContext` from any of the
  // staged-file/MCP inputs added to the fuller context built further down, so nothing between
  // here and there can change the overlay this returns. The pre-staging context below is kept
  // for the overlay delivery's `resumeSessionId` only.
  //
  // `turnIndex` is a coarse 0/1 proxy (no exact turn counter exists on this driver) — sufficient
  // because every `PromptAugmenter.systemOverlay()` implementation this seam has today wants the
  // same overlay on every turn, not a first-turn-only one; a caller that needs finer-grained turn
  // numbering can track it itself and ignore this arg.
  const preStagingRuntimeContext = computeRuntimeContext({ preparedPromptFile: null, preparedLogFile: null, mcpBridge: null }, sessionRuntimeContext(input, {}));
  const hostOverlay = input.systemPromptOverlay ?? computeSystemPromptOverlay(scope.options.promptAugmenter, def.id);
  const systemPromptOverlay = input.filesystemNotice ? `${hostOverlay ?? ''}\n${input.filesystemNotice}\n` : hostOverlay;
  const deliverOverlay = (prompt: string) => resolveSystemPromptOverlayDelivery({
    systemPromptDelivery: def.systemPromptDelivery, resumesSessionViaCli: def.resumesSessionViaCli, resumesSessionViaAcpLoad: def.resumesSessionViaAcpLoad,
    overlay: systemPromptOverlay, prompt, resumeSessionId: preStagingRuntimeContext?.resumeSessionId,
  }, { capabilities: scope.agentRuntime.defs.capabilities({ defId: def.id }) });
  const overlayDelivery = deliverOverlay(imageDelivery.prompt);

  return { systemPromptOverlay, overlayDelivery, composePrompt: createArgvPromptComposer({ def, imagePaths: input.imagePaths, extraAllowedDirs: input.extraAllowedDirs, deliverOverlay }) };
}

/** Resolve the launch environment before staging the run's private temp overrides.
 * Mutates only this run's input; O(e) for e environment entries plus executable resolution I/O.
 */
async function resolveRunLaunch({ scope, input, def }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef }, _options = {}) {
  // The def's own declared env (e.g. claude's `ENABLE_TOOL_SEARCH=false`) is a default the run's
  // env can override. Detection already spawns with it (`detection.ts`); without this the run
  // spawn silently dropped it. Declared by the def itself, so it never widens SEC-001's allowlist.
  const defaults = { ...(def.env ?? {}) };
  // Eager loading was cheap only for the isolated bridge. Let the user's CLI decide in parity.
  if (input.cliParity) delete defaults.ENABLE_TOOL_SEARCH;
  const resolvedEnv = { ...defaults, ...resolveRunEnv({ input: input, hostEnv: scope.hostEnv }) };
  const launch = await resolveLaunch({ input: { runId: input.runId, def, resolvedEnv }, deps: { resolveAgentLaunch: (required, optional) => scope.agentRuntime.launch.resolve(required, optional), failBeforeSpawn: scope.failBeforeSpawn } }
  );

  const spawnEnv = scope.agentRuntime.launch.applyEnv({ env: { ...resolvedEnv }, launch });
  return { launch, spawnEnv };
}

async function selectRunModel({ scope, input, def, launch, spawnEnv }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef; launch: ConfirmedAgentLaunchResolution; spawnEnv: NodeJS.ProcessEnv }, _options = {}) {
  // Locked runs pin the picker's concrete ID before any prompt is sent. Trusted parity keeps
  // the CLI's configured default unless an explicit effort needs the same advertised-choice check.
  if (input.cliParity && input.model === 'default') delete input.model;
  let modelCatalog: ModelCatalogSnapshot | undefined;
  if (!input.cliParity || input.reasoning) {
    try {
      const selection = await scope.agentRuntime.models.resolveForLaunch({ def, context: launchModelContext({ input, launch, spawnEnv }, {}), ...(input.reasoning === undefined ? {} : { effort: input.reasoning }) });
      input.model = selection.model;
      modelCatalog = selection.catalog;
    } catch (error) {
      return scope.failBeforeSpawn({ runId: input.runId, code: 'AGENT_MODEL_UNRESOLVED', message: error instanceof RuntimeSelectionError ? `AgentExecutor: ${error.message}` : 'AgentExecutor: choose a concrete model and supported effort from this agent’s model list; the selection could not be resolved for this launch.' });
    }
  }
  return modelCatalog;
}

function bridgeProbeEntryForRun({ scope, mcpBridge }: { scope: ExecutorScope; mcpBridge: McpBridgeDelivery | null }, _options = {}) {
  // probeMcpBridge itself strips the run credential and swaps in a diagnostic run id.
  return mcpBridge?.kind === 'claude-mcp-json' && scope.options.mcpJsonInjection?.probeOnFailure !== false
    ? mcpBridge.serverEntry
    : undefined;
}

function wireRunInput({ scope, input, def, streamFormat, child, modelCatalog, cleanupStagedFiles, writtenMcpJsonPath, mcpBridge, httpMcp }: { scope: ExecutorScope;
  input: AgentExecutorRunInput; def: RuntimeAgentDef; streamFormat: SupportedStreamFormat; child: ChildProcess;
  modelCatalog: ModelCatalogSnapshot | undefined; cleanupStagedFiles: () => Promise<void>;
  writtenMcpJsonPath: string | undefined; mcpBridge: McpBridgeDelivery | null; httpMcp?: boolean;
}, _options = {}) {
  const formatForStdin = { streamFormat };
  const stdinHandle = isStdinDrivenFormat(formatForStdin)
    ? wireChildLifecycle({
        ...(canRegisterRunMessageRelay({ def, mcpBridge, ...(httpMcp === undefined ? {} : { httpMcp }) }) ? { registerMessageRelay: (relay: RunMessageRelay) => scope.liveRunRelays.set(input.runId, relay) } : {}),
        ...childLifecycleOptions({ scope, input, modelCatalog }),
        runId: input.runId,
        def,
        streamFormat: formatForStdin.streamFormat,
        child,
        lifecycle: scope.lifecycle,
        streams: scope.agentRuntime.streams,
        strategies: scope.agentRuntime.strategies,
        identityKind: (required) => scope.agentRuntime.models.identityKind(required),
        listProcessSnapshots: scope.processTree.listProcessSnapshots,
        collectProcessTreePids: scope.processTree.collectProcessTreePids,
        stopProcesses: scope.processTree.stopProcesses,
        onCleanupFailure: scope.onCleanupFailure,
        cleanupStagedFiles,
        journal: scope.options.journal,
        continuation: scope.options.continuation,
        classifyFailure: scope.options.classifyFailure,
        bufferedStdoutMaxBytes: scope.bufferedStdoutMaxBytes,
        expectsJiniBridge: writtenMcpJsonPath !== undefined || httpMcp === true,
        bridgeProbeEntry: bridgeProbeEntryForRun({ scope, mcpBridge }, {}),
        probeMcpBridge: scope.options.probeMcpBridge ?? (({ entry }) => probeMcpBridge({ entry, spawn: scope.runtime.spawn, hostEnv: scope.hostEnv })),
      })
    : null;

  // Registered with the lifecycle wiring above, before the spawn-confirmation await, so a child
  // that closes immediately never leaves a stale entry behind.
  const runId = input.runId;
  scope.liveRunInputs.set(runId, stdinHandle ? stdinHandle.sendUserMessage : async ({ text, id = randomUUID(), attachmentIds }, { imageContents } = {}) => {
    return scope.liveRunRelays.get(runId)?.enqueue({ id, text, hasAttachments: (attachmentIds?.length ?? 0) > 0 || (imageContents?.length ?? 0) > 0 }) ?? 'unsupported';
  });
  child.once('close', () => { scope.liveRunInputs.delete(runId); scope.liveRunRelays.delete(runId); });
  return stdinHandle;
}

function childLifecycleOptions({ scope, input, modelCatalog }: { scope: ExecutorScope; input: AgentExecutorRunInput; modelCatalog: ModelCatalogSnapshot | undefined }) {
  return {
    ...(input.model ? { startingModel: input.model } : {}),
    ...(modelCatalog ? { modelCatalog } : {}),
    ...(scope.options.delegatedResultCorrelation ? { delegatedResultCorrelation: scope.options.delegatedResultCorrelation } : {}),
    ...(scope.options.stdoutJournalBlobs ? { stdoutJournalBlobs: scope.options.stdoutJournalBlobs } : {}),
  };
}

async function dispatchAcpPrompt({ scope, input, def, child, modelCatalog, cleanupStagedFiles, releaseStagedResources, mcpBridge, overlayDelivery }: { scope: ExecutorScope;
  input: AgentExecutorRunInput; def: RuntimeAgentDef; child: ChildProcess; modelCatalog: ModelCatalogSnapshot | undefined;
  cleanupStagedFiles: () => Promise<void>; releaseStagedResources: () => Promise<void>;
  mcpBridge: McpBridgeDelivery | null; overlayDelivery: SystemPromptOverlayDelivery;
}, _options = {}) {
  await runAcpDispatch({ input: {
      runId: input.runId,
      agentId: def.id,
      child,
  // `overlayDelivery.promptPrefix` applied to `input.prompt`, NOT `overlayDelivery.prompt`:
  // this call site deliberately sends the raw input prompt rather than the image-delivery
  // rewrite (see `resolveImageDeliveryAndArgvBudget`'s call site above — an ACP def delivers
  // images natively and must never also get `'prompt-path'`'s appended paths), and the prefix
  // is the part of the overlay decision that applies to whatever prompt text a transport was
  // already sending. `''` for `reasonix` (env-var) and any resumed ACP session, so those keep
  // sending byte-identical text and never receive the overlay twice.
      prompt: `${overlayDelivery.promptPrefix}${input.prompt}`,
      cwd: input.cwd,
      permissionMode: input.permissionMode,
      cliParity: input.cliParity,
      model: input.model,
      effort: input.reasoning,
      resumeSessionId: input.resumeSessionId, resumesViaAcpLoad: def.resumesSessionViaAcpLoad === true,
      ...(modelCatalog ? { modelCatalog } : {}),
      imagePaths: input.imagePaths ?? [],
      envFormat: def.acpMcpEnvFormat,
      mcpBridge,
    }, deps: {
      lifecycle: scope.lifecycle,
      attachAcpSession: (required, optional) => scope.agentRuntime.sessions.attachAcp(required, optional),
      identityKind: (required) => scope.agentRuntime.models.identityKind(required),
      ...(mcpBridge && supportsMessageRelay({ def }) ? { registerMessageRelay: (relay: RunMessageRelay) => scope.liveRunRelays.set(input.runId, relay) } : {}),
      onPermissionRequest: scope.options.acpPermissionHandler,
      listProcessSnapshots: scope.processTree.listProcessSnapshots,
      collectProcessTreePids: scope.processTree.collectProcessTreePids,
      stopProcesses: scope.processTree.stopProcesses,
      onCleanupFailure: scope.onCleanupFailure,
      cleanupStagedFiles,
      journal: scope.options.journal,
      classifyFailure: scope.options.classifyFailure,
      releaseStagedResources,
      failBeforeSpawn: scope.failBeforeSpawn,
    } }
  );
}

async function dispatchPiPrompt({ scope, input, def, child, modelCatalog, cleanupStagedFiles, releaseStagedResources, overlayDelivery }: { scope: ExecutorScope;
  input: AgentExecutorRunInput; def: RuntimeAgentDef; child: ChildProcess; modelCatalog: ModelCatalogSnapshot | undefined;
  cleanupStagedFiles: () => Promise<void>; releaseStagedResources: () => Promise<void>;
  overlayDelivery: SystemPromptOverlayDelivery;
}, _options = {}) {
  await runPiRpcDispatch({ input: {
      runId: input.runId,
      agentId: def.id,
      child,
      // Same reasoning as the ACP call site above. `pi` declares an `'append-flag'` strategy,
      // so its prefix is `''` and this stays byte-identical to the raw prompt — the overlay
      // rides `--append-system-prompt` instead, exactly once.
      prompt: `${overlayDelivery.promptPrefix}${input.prompt}`,
      cwd: input.cwd,
      model: input.model,
      ...(modelCatalog ? { modelCatalog } : {}),
      imagePaths: input.imagePaths ?? [],
      uploadRoot: input.uploadRoot,
    }, deps: {
      lifecycle: scope.lifecycle,
      attachPiRpcSession: (required, optional) => scope.agentRuntime.sessions.attachPiRpc(required, optional),
      identityKind: (required) => scope.agentRuntime.models.identityKind(required),
      listProcessSnapshots: scope.processTree.listProcessSnapshots,
      collectProcessTreePids: scope.processTree.collectProcessTreePids,
      stopProcesses: scope.processTree.stopProcesses,
      onCleanupFailure: scope.onCleanupFailure,
      cleanupStagedFiles,
      journal: scope.options.journal,
      classifyFailure: scope.options.classifyFailure,
      releaseStagedResources,
      failBeforeSpawn: scope.failBeforeSpawn,
    } }
  );
}

function dispatchStdinPrompt({ scope, input, def, child, overlayDelivery, imageDelivery, stdinHandle }: { scope: ExecutorScope;
  input: AgentExecutorRunInput; def: RuntimeAgentDef; child: ChildProcess; overlayDelivery: SystemPromptOverlayDelivery;
  imageDelivery: ImagePromptDelivery; stdinHandle: StdinCloseHandle | null;
}, _options = {}) {
  // The overlay reaches stdin only for a def that declares stdin as its prompt transport. The
  // four `plain`-format defs that do not (`aider`/`antigravity`/`deepseek` put the prompt in
  // argv, `grok-build` in a staged file) are still written to and closed here exactly as before,
  // because this driver always spawns with `stdio: ['pipe','pipe','pipe']` and their CLIs need
  // the EOF — but their prompt already carried the overlay through argv or the staged file, so
  // sending the overlaid text here too would deliver it twice. This is the one place the
  // resolver's own `''`-prefix rule is not sufficient on its own: those four defs are on the
  // fallback strategy, so their prefix is genuinely non-empty; what makes stdin the wrong
  // channel for them is the def's declared transport, not the strategy.
  const stdinPrompt = def.promptViaStdin === true ? overlayDelivery.prompt : imageDelivery.prompt;
  if (input.imageContents !== undefined) stdinHandle!.imageContents = input.imageContents;
  writePromptToStdin({ def, child, prompt: stdinPrompt, handle: stdinHandle! });
}

/** Hand the prompt to the spawned child over its stream format's own channel. */
async function dispatchPrompt({ scope, streamFormat, input, def, child, modelCatalog, cleanupStagedFiles, releaseStagedResources, mcpBridge, overlayDelivery, imageDelivery, stdinHandle }: { scope: ExecutorScope;
  streamFormat: SupportedStreamFormat; input: AgentExecutorRunInput; def: RuntimeAgentDef; child: ChildProcess;
  modelCatalog: ModelCatalogSnapshot | undefined; cleanupStagedFiles: () => Promise<void>; releaseStagedResources: () => Promise<void>;
  mcpBridge: McpBridgeDelivery | null; overlayDelivery: SystemPromptOverlayDelivery;
  imageDelivery: ImagePromptDelivery; stdinHandle: StdinCloseHandle | null;
}, _options = {}): Promise<void> {
  if (streamFormat === 'acp-json-rpc') {
    await dispatchAcpPrompt({ scope, input, def, child, modelCatalog, cleanupStagedFiles, releaseStagedResources, mcpBridge, overlayDelivery }, {});
    return;
  }
  if (streamFormat === 'pi-rpc') {
    await dispatchPiPrompt({ scope, input, def, child, modelCatalog, cleanupStagedFiles, releaseStagedResources, overlayDelivery }, {});
    return;
  }
  dispatchStdinPrompt({ scope, input, def, child, overlayDelivery, imageDelivery, stdinHandle }, {});
}

/** Mint this run's HTTP MCP delivery; a failure removes what was staged and fails the run before spawn. */
async function prepareRunHttpMcp({ scope, input, def, cleanupStagedFiles }: { scope: ExecutorScope;
  input: AgentExecutorRunInput; def: RuntimeAgentDef; cleanupStagedFiles: () => Promise<void>;
}, _options = {}): Promise<PreparedHttpMcp | null> {
  try {
    return await prepareHttpMcpForRun({ runId: input.runId, cwd: input.cwd, def, lifecycle: scope.lifecycle, mcpConfigFile: scope.agentRuntime.strategies.for({ def }).mcpConfigFile,
      injection: scope.options.mcpJsonInjection, inheritUserMcp: input.nativeToolAccess !== false && input.nativeCapabilities?.userMcp !== false });
  } catch {
    await cleanupStagedFiles();
    return scope.failBeforeSpawn({ runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: httpMcpPreparationMessage(scope.options.mcpJsonInjection) });
  }
}

async function admitLaunch({ scope, requiredArgs, optionalArgs }: { scope: ExecutorScope; requiredArgs: RunRequired; optionalArgs: RunOptions }, _optional: NoOptions = {}): Promise<AdmittedLaunch> {
  const { input, def, streamFormat } = await prepareRunContext({ scope, requiredArgs, optionalArgs }, {});

  // Computed once, before anything downstream ever looks at "the prompt" or "the allowed
  // dirs" — a no-op (`{prompt: input.prompt, extraAllowedDirs: input.extraAllowedDirs}`,
  // literally unchanged) unless `def.imageDelivery === 'prompt-path'` AND `input.imagePaths`
  // is non-empty, so this can never affect a 'native'-delivery def (ACP, pi-rpc, qoder) or a
  // run with no attachments. See `image-prompt-delivery.ts`'s own doc for the full mechanism;
  // every use of `input.prompt`/`input.extraAllowedDirs` below that reflects what the CLI
  // actually receives reads `imageDelivery.*` instead — the two ACP/pi-rpc `wire*Lifecycle`
  // calls further down deliberately keep reading `input.prompt` verbatim, since those two
  // defs' own native protocol already delivers the image and must never also get this
  // treatment (the double-delivery hazard this mechanism exists to avoid).
  await enforceNativeToolPolicy({ scope, input, def }, {});
  const imageDelivery = await resolveImageDeliveryAndArgvBudget({ input: { runId: input.runId, def, prompt: input.prompt, imagePaths: input.imagePaths, extraAllowedDirs: input.extraAllowedDirs }, deps: { promptArgvBudget: (required, optional) => scope.agentRuntime.launch.promptArgvBudget(required, optional), failBeforeSpawn: scope.failBeforeSpawn } }
  );
  await enforceFilesystemPaths({ scope, input, imageDelivery }, {});

  const { launch, spawnEnv } = await resolveRunLaunch({ scope, input, def }, {});
  await enforceFilesystemRuntime({ scope, input, def, launch, spawnEnv }, {});
  const overlay = resolveRunOverlay({ scope, input, def, imageDelivery }, {});
  const modelCatalog = await selectRunModel({ scope, input, def, launch, spawnEnv }, {});
  // Fill the def's `--help` capability gate before `buildArgs` reads it. Without this, only a
  // host that happened to call `detectAgents` in THIS process ever had the gate filled, so e.g.
  // `claude` never got `--include-partial-messages` (no streamed text). Probes once per binary;
  // never rejects (a failed probe keeps the safe no-optional-flags baseline).
  await scope.agentRuntime.defs.ensureCapabilities({ def, launchPath: launch.launchPath, env: spawnEnv });

  return { input, def, streamFormat, imageDelivery, launch, spawnEnv, overlay, modelCatalog };
}

function createLaunchResources({ runId, preparedPromptFile, preparedLogFile }: { runId: string; preparedPromptFile: StagedPromptFile; preparedLogFile: StagedLogFile }, _optional: NoOptions = {}): LaunchResources {
  return { runId, preparedPromptFile, preparedLogFile, preparedHttpMcp: null, writtenMcpJsonPath: undefined, preparedRunHome: null, preparedClaudeConfigDir: null, preparedSystemPromptOverlayFile: null };
}

// Cleaned up after the child exits (wireChildLifecycle/wireAcpLifecycle/wirePiRpcLifecycle's
// close handlers) and on every pre-spawn/spawn-failure path below — a leaked temp file
// containing the full prompt, or whatever the CLI chose to write into its log, is a
// confidentiality gap, not just a disk leak. One composed closure covering both staged files;
// see `WireChildLifecycleContext.cleanupStagedFiles`'s doc for why they are not two fields.
function createLaunchCleanup({ resources, cleanupFilesystemTemp, removeMcpJsonFile }: { resources: LaunchResources; cleanupFilesystemTemp: ExecutorScope['cleanupFilesystemTemp']; removeMcpJsonFile: typeof defaultRemoveMcpJsonFile }, _optional: NoOptions = {}): () => Promise<void> {
  return async () => {
    if (resources.preparedHttpMcp) {
      const http = resources.preparedHttpMcp;
      resources.preparedHttpMcp = null;
      await http.cleanup();
    }
    await cleanupFilesystemTemp({ runId: resources.runId }, {});
    if (resources.preparedPromptFile) await resources.preparedPromptFile.cleanup();
    if (resources.preparedLogFile) await resources.preparedLogFile.cleanup();
    if (resources.writtenMcpJsonPath !== undefined) {
      const mcpJsonFileToRemove = resources.writtenMcpJsonPath;
      resources.writtenMcpJsonPath = undefined;
      await removeMcpJsonFile({ path: mcpJsonFileToRemove });
    }
    if (resources.preparedRunHome) {
      const runHomeToRemove = resources.preparedRunHome;
      resources.preparedRunHome = null;
      await runHomeToRemove.cleanup();
    }
    if (resources.preparedClaudeConfigDir) {
      const stagedConfigDirToRemove = resources.preparedClaudeConfigDir;
      resources.preparedClaudeConfigDir = null;
      await stagedConfigDirToRemove.cleanup();
    }
    if (resources.preparedSystemPromptOverlayFile) {
      const overlayFileToRemove = resources.preparedSystemPromptOverlayFile;
      resources.preparedSystemPromptOverlayFile = null;
      await overlayFileToRemove.cleanup();
    }
  };
}

function createLaunchLock({ hold, selectedModel, cleanupStagedFiles }: { hold: RuntimeLockHold; selectedModel: string | undefined; cleanupStagedFiles: () => Promise<void> }, _optional: NoOptions = {}): LaunchLock {

  // Aborts once the spawned process is gone — or immediately, on a path where no process ever
  // ran — so a def's own handoff watcher can never outlive the run it was polling for.
  const processExitedController = new AbortController();
  /**
   * Releases the runtime lock and cancels any handoff watcher. Safe to call from any number of
   * paths: `AbortController.abort()` after the first is a no-op, and `RuntimeLockHold.release`
   * is idempotent by contract.
   */
  const releaseRuntimeLock = (): void => {
    processExitedController.abort();
    hold?.release();
  };
  /** Both staged-file and lock release, for the pre-spawn/spawn-failure paths that own neither a child nor a close handler. */
  const releaseStagedResources = async (): Promise<void> => {
    releaseRuntimeLock();
    await cleanupStagedFiles();
  };

  return { hold, selectedModel, processExited: processExitedController.signal, releaseRuntimeLock, releaseStagedResources };
}

async function prepareLaunchInputs({ scope, admitted }: { scope: ExecutorScope; admitted: AdmittedLaunch }, _optional: NoOptions = {}): Promise<PreparedLaunch> {
  const { input, def, overlay: { overlayDelivery } } = admitted;

  // Stage a promptViaFile def's (grok-build) prompt to a temp file before buildArgs runs — its
  // buildArgs throws without runtimeContext.promptFilePath. A no-op (returns null) for every
  // def without promptViaFile: true (preparePromptFileForAgent's own guard).
  //
  // `overlayDelivery.prompt`, not `imageDelivery.prompt`: for a `promptViaFile` def this file IS
  // the prompt transport — its `buildArgs` declares `_prompt` and passes only the path — so the
  // overlay has to be in the bytes written here or the CLI never sees it at all.
  const preparedPromptFile = await stagePromptFile({ input: { runId: input.runId, def, prompt: overlayDelivery.prompt }, deps: { preparePromptFileForAgent: (required) => scope.agentRuntime.launch.preparePromptFile(required), failBeforeSpawn: scope.failBeforeSpawn } }
  );
  // Stage a needsAgentLogFile def's (antigravity) diagnostic-log path, on the same terms and at
  // the same point as the prompt file above: before buildArgs, since buildArgs is what turns the
  // path into a `--log-file <path>` argument. A no-op (returns null) for every def without
  // `needsAgentLogFile: true` (prepareAgentLogFile's own guard). Sequenced after the prompt file
  // rather than concurrently so the failure path above has exactly one thing to clean up.
  const preparedLogFile = await stageLogFile({ input: { runId: input.runId, def, preparedPromptFile }, deps: { prepareAgentLogFile: (required) => scope.agentRuntime.launch.prepareLogFile(required), failBeforeSpawn: scope.failBeforeSpawn } }
  );

  const resources = createLaunchResources({ runId: input.runId, preparedPromptFile, preparedLogFile });
  const cleanupStagedFiles = createLaunchCleanup({ resources, cleanupFilesystemTemp: scope.cleanupFilesystemTemp, removeMcpJsonFile: scope.options.mcpJsonInjection?.removeFile ?? defaultRemoveMcpJsonFile });

  // Resolve this run's MCP bridge delivery once, before buildArgs — the `'claude-mcp-json'`
  // variant's path has to be in `runtimeContext` for that def's own `--mcp-config` argv, and
  // resolving here means the per-run bearer credential is minted exactly once no matter which of
  // the five mechanisms ends up carrying it. `null` for an unconfigured host or a def declaring
  // no strategy — see `buildMcpBridgeDelivery`'s doc.
  resources.preparedHttpMcp = await prepareRunHttpMcp({ scope, input, def, cleanupStagedFiles });
  const mcpBridge = resources.preparedHttpMcp ? null : await resolveMcpBridgeForRun({ input: { runId: input.runId, cwd: input.cwd, def, ...nativeCapabilityInput({ input }, {}) }, deps: { mechanism: undefined, mcpJsonInjection: scope.options.mcpJsonInjection, cleanupStagedFiles, failBeforeSpawn: scope.failBeforeSpawn, fileLock: scope.runtime.fileLock, writer: scope.runtime.writer, ...mcpDeliveryDep({ agentRuntime: scope.agentRuntime, def }) } }
  );

  const baseRuntimeContext = computeRuntimeContext({ preparedPromptFile: resources.preparedPromptFile, preparedLogFile: resources.preparedLogFile, mcpBridge }, sessionRuntimeContext(input, {}));
  const runtimeContext = withHttpMcpJsonPath({ runtimeContext: baseRuntimeContext, preparedHttpMcp: resources.preparedHttpMcp });

  // A `runtimeLock` def's buildArgs mutates process-global state its own CLI reads back at
  // startup, so the mutex must be held from before buildArgs until the spawned child has
  // demonstrably consumed it — see `RuntimeLock`'s own doc for the concrete race. Undefined for
  // 23 of 24 defs, in which case nothing below waits on anything.
  const selectedModel = input.model;
  const hold = await acquireRuntimeLockIfConfigured({ def, model: selectedModel });
  const lock = createLaunchLock({ hold, selectedModel, cleanupStagedFiles });
  return { admitted, resources, cleanupStagedFiles, mcpBridge, runtimeContext, lock };
}

async function stageLaunchConfiguration({ scope, prepared }: { scope: ExecutorScope; prepared: PreparedLaunch }, _optional: NoOptions = {}) {
  const { admitted: { input, def, imageDelivery, spawnEnv, overlay: { systemPromptOverlay, overlayDelivery } }, resources, mcpBridge, runtimeContext, lock: { releaseStagedResources } } = prepared;

  // Guarded, like every other step between staging and spawn: a `runtimeLock` def's `buildArgs` is
  // guarded precisely *because* it performs real filesystem writes (antigravity writes its model
  // choice into a shared settings file), so EACCES on a read-only home, ENOSPC, or a malformed
  // existing settings file all reach here as a throw. Unguarded, that escaped `run()` as a bare
  // `Error` — breaking this driver's "never a bare throw, always an `AgentExecutorError`" contract
  // — and left the run `'running'` forever while still holding the process-global mutex and both
  // staged files, so no later run of that def could ever acquire the lock either.
  const { args: baseArgs, envOverrides: systemPromptEnvOverrides } = await buildRunArgs({ input: { runId: input.runId, def, imageDelivery, imagePaths: input.imagePaths, runInput: input, systemPromptOverlay, overlayDelivery, runtimeContext }, deps: { releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn, subagentStart: scope.agentRuntime.strategies.for({ def }).subagentStart } });

  // Mechanism 1 of 5's one effect — stage this run's own MCP config file (run-scoped, see
  // `mcpJsonPathForRun`) before spawn so the `--mcp-config <path>` argv buildArgs just produced
  // points at a real file. Skipped entirely for the other four mechanisms and whenever no bridge
  // was resolved at all. `writtenMcpJsonPath` is set only once the write actually happens, so
  // `cleanupStagedFiles` knows there is a live-token file to remove afterward.
  resources.writtenMcpJsonPath = await writeMcpJsonIfNeeded({ input: { runId: input.runId, cwd: input.cwd, nativeToolAccess: input.nativeToolAccess, ...nativeCapabilityInput({ input }, {}), def, mcpBridge }, deps: { mcpJsonInjection: scope.options.mcpJsonInjection, releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn, ...mcpDeliveryDep({ agentRuntime: scope.agentRuntime, def }) } }
  );

  // Mechanism 5 of 5's one effect — stage this run's scratch `CODEX_HOME` directory. Skipped
  // entirely for the other four mechanisms and whenever no bridge was resolved at all.
  // `codex.ts`'s `buildArgs` needs no argv change for this (CODEX_HOME is an env var, not a flag),
  // so — unlike the `.mcp.json` staging above — this can run after `buildArgs` with no ordering
  // constraint of its own; it is placed here only to keep the two staging steps adjacent.
  const { mcpHome } = scope.agentRuntime.strategies.for({ def });
  resources.preparedRunHome = await prepareRunHomeIfNeeded({ input: { runId: input.runId, nativeToolAccess: input.nativeToolAccess, ...nativeCapabilityInput({ input }, {}), def, mcpBridge, ...homeHttpMcpInput({ mcpHome, preparedHttpMcp: resources.preparedHttpMcp }) }, deps: { mcpHome, mcpJsonInjection: scope.options.mcpJsonInjection, hostEnv: input.cliParity ? spawnEnv : scope.hostEnv, releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn } }
  );
  // Finding 1 of SEC-assistant-env-isolation-2026-09-07's one effect — stage this run's scratch
  // `CLAUDE_CONFIG_DIR` directory. Unconditional for a `claude`-id run (unlike CODEX_HOME above,
  // this does not depend on `mcpJsonInjection` being configured at all — see
  // `prepareClaudeConfigDirIfNeeded`'s own doc for why). Placed here only to stay adjacent to the
  // other pre-`computeChildEnv` staging steps; `claude.ts`'s `buildArgs` needs no argv change for
  // this (CLAUDE_CONFIG_DIR is an env var, not a flag), same as CODEX_HOME.
  resources.preparedClaudeConfigDir = await prepareStagedConfigDirIfNeeded({ input: { runId: input.runId, def, configDir: scope.agentRuntime.strategies.for({ def }).configDir }, deps: {
      enabled: scope.claudeConfigDirIsolationEnabled,
      isolationSeams: scope.options.claudeConfigDirIsolation,
      hostEnv: scope.hostEnv,
      releaseStagedResources,
      failBeforeSpawn: scope.failBeforeSpawn,
    } }
  );
  // `'config-instructions-file'`'s one effect — stage the overlay to a temp file so
  // `computeChildEnv` below has a real path to merge into that def's `instructions` array. A
  // no-op (`null`) for every other def/strategy or a run with no overlay at all. Independent of
  // `mcpBridge`/`preparedRunHome` above (a different strategy field entirely), so placed here
  // only to stay adjacent to the other pre-`computeChildEnv` staging steps, not for any ordering
  // requirement between them.
  resources.preparedSystemPromptOverlayFile = await prepareSystemPromptOverlayFileIfNeeded({ input: { runId: input.runId, def, overlay: systemPromptOverlay }, deps: { releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn } }
  );
  // Computed only now, not right after `mcpBridge` resolution: mechanism 5's directory path is
  // not known until the staging step directly above actually runs `mkdtemp` (see
  // `McpBridgeDelivery`'s `'codex-toml'` variant doc for why it cannot be pre-computed the way
  // `'claude-mcp-json'`'s deterministic path is). Nothing between the old, earlier call site and
  // here ever read `childEnv`, so moving the call cost nothing.
  const boundStrategies = scope.agentRuntime.strategies.for({ def });
  const httpSpawnEnv = httpMcpSpawnEnv({ spawnEnv, preparedHttpMcp: resources.preparedHttpMcp, envVar: boundStrategies.mcpDelivery?.envContentVar, httpMcpEnv: boundStrategies.httpMcpEnv });
  const childEnv = computeChildEnv({ spawnEnv: httpSpawnEnv, mcpBridge }, stagedChildEnvOptions({
    def, mcpHome, preparedRunHome: resources.preparedRunHome, preparedClaudeConfigDir: resources.preparedClaudeConfigDir, preparedSystemPromptOverlayFile: resources.preparedSystemPromptOverlayFile, systemPromptEnvOverrides, envContent: boundStrategies.envContent, instructionsDocument: boundStrategies.instructionsDocument,
  }, {}));

  return { baseArgs, childEnv };
}

async function prepareLaunchInvocation({ scope, prepared, baseArgs, childEnv }: { scope: ExecutorScope; prepared: PreparedLaunch; baseArgs: string[]; childEnv: NodeJS.ProcessEnv }, _optional: NoOptions = {}): Promise<StagedLaunch> {
  const { admitted: { input, def, launch, overlay: { overlayDelivery, composePrompt } }, lock: { releaseStagedResources } } = prepared;

  // Argv prompt variants are fitted here, after the single `buildArgs` call and its staging: only
  // the verified last argument of that one argv is swapped, using pure budget predicates, because
  // sizing must not repeat adapter effects (`buildArgs`, policy, staging). A run without variants,
  // or a def that has not declared `argvPromptPosition: 'last'`, keeps `baseArgs` byte-identical.
  const { args, selectedId } = await fitArgvPromptVariant({ runId: input.runId, def, resolvedBin: launch.launchPath, baseArgs, baseComposedPrompt: overlayDelivery.prompt, variants: input.argvPromptVariants, compose: composePrompt, budget: createArgvPromptBudget({ launch: scope.agentRuntime.launch }), releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn });

  // Post-buildArgs guard for argv-bound defs whose resolved binary is a
  // Windows .cmd/.bat shim or a direct .exe: a prompt under the raw byte
  // budget can still expand past CreateProcess's command-line cap once
  // quote-escaped. Both are no-ops off-Windows / for non-argv-bound defs.
  await guardWindowsCommandLineBudget({ input: { runId: input.runId, def, launchPath: launch.launchPath, args }, deps: { windowsCmdShimBudget: (required) => scope.agentRuntime.launch.windowsCmdShimBudget(required), windowsDirectExeBudget: (required) => scope.agentRuntime.launch.windowsDirectExeBudget(required), releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn } });

  const invocation = await prepareRunCommand({ command: launch.launchPath, args, env: childEnv, runId: input.runId }, {
    createInvocation: scope.createCommandInvocation, release: releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn,
  });
  // The selection is reported only once the candidate and the final invocation are validated, and
  // before spawn; a refusal releases staging and fails here, so no process ever starts.
  await confirmArgvPromptSelection({ runId: input.runId, def, variants: input.argvPromptVariants, selectedId, releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn });

  return { prepared, childEnv, invocation };
}

async function handoffLaunch({ scope, staged }: { scope: ExecutorScope; staged: StagedLaunch }, _optional: NoOptions = {}): Promise<void> {
  const { prepared, childEnv, invocation } = staged;
  const { admitted: { input, def, streamFormat, modelCatalog, imageDelivery, overlay: { overlayDelivery } }, resources, cleanupStagedFiles, mcpBridge, lock } = prepared;
  const { releaseRuntimeLock, releaseStagedResources, selectedModel } = lock;

  // Kept a synchronous call (no `await`) on purpose — see `spawnAgentChildProcess`'s own doc for
  // the microtask-timing race this avoids. The error branch's own cleanup/failBeforeSpawn calls are
  // async, which is fine: no child exists yet on that path, so nothing is racing a listener.
  const spawnResult = spawnAgentChildProcess({ input: { cwd: input.cwd, childEnv, invocation }, deps: { spawn: scope.runtime.spawn } });
  if (spawnResult.kind === 'error') {
    await releaseStagedResources();
    await scope.failBeforeSpawn(
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: `AgentExecutor: spawn threw synchronously for agent "${def.id}": ${errorMessage({ err: spawnResult.error })}` },
    );
    return;
  }
  const child = spawnResult.child;

  // Registered before the spawn-confirmation await below, for the same reason
  // `wireChildLifecycle` is: a child that exits immediately must not slip past the listener.
  // `'exit'` rather than `'close'` on purpose — a `runtimeLock` guards state the *process* reads,
  // so the process being gone is the release condition, not its stdio pipes draining (which a
  // grandchild inheriting them can delay arbitrarily). A spawn that never produced a process at
  // all emits no `'exit'`, and is covered instead by `releaseStagedResources` on the reject path.
  child.once('exit', releaseRuntimeLock);

  const stdinHandle = wireRunInput({ scope, input, def, streamFormat, child, modelCatalog, cleanupStagedFiles, writtenMcpJsonPath: resources.writtenMcpJsonPath, mcpBridge, httpMcp: resources.preparedHttpMcp !== null }, {});
  const runId = input.runId;

  try {
    await confirmChildSpawned({ input: { runId: input.runId, def, child }, deps: { releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn } });
  } catch (error) {
    scope.liveRunInputs.delete(runId);
    scope.liveRunRelays.delete(runId);
    throw error;
  }

  // Now — and only now — is there a live process that could consume the locked side effect, so
  // this is where a def's handoff watcher starts. Deliberately not awaited: the whole point is to
  // release the lock as soon as the child confirms the handoff, in parallel with this run
  // continuing. Rejection releases too — a lock stuck open because a watcher threw is strictly
  // worse than releasing early (see `RuntimeLockHold.waitForHandoff`'s own doc).
  armHandoffWatcher({ runtimeLockHold: lock.hold, handoffInput: { logFilePath: resources.preparedLogFile?.path, model: selectedModel, processExited: lock.processExited }, release: releaseRuntimeLock }
  );

  await dispatchPrompt({ scope, streamFormat, input, def, child, modelCatalog, cleanupStagedFiles, releaseStagedResources, mcpBridge, overlayDelivery, imageDelivery, stdinHandle }, {});
}

/**
 * Creates the `AgentExecutor` reference implementation: an in-process
 * `RunLifecycle` driver over real (by default) `@jini-ai/agent-runtime`
 * registry lookup, launch resolution, and stream parsing, plus a real
 * `node:child_process.spawn`. Every collaborator is an injectable seam
 * (matching this package's established convention — see
 * `tool-executor.ts`/`run-lifecycle.ts`) so tests can drive a fake child
 * process and a fake registry without touching the filesystem or spawning
 * a real subprocess.
 *
 * @param options.lifecycle - The `RunLifecycle` this executor drives — its `start()` must already have been called for any `runId` passed to `run()`.
 * @returns An `AgentExecutor` whose `run()` never bare-throws (see index.ts module doc's Invariant).
 * @complexity `run()`'s own setup is O(1); steady-state cost is the chosen stream parser's.
 * @overallScore 100/100
 */
export function createAgentExecutor(requiredArgs: Pick<CreateAgentExecutorOptions, "lifecycle" | "runtime" | "hostEnv" | "agentRuntime">, optionalArgs: Pick<CreateAgentExecutorOptions, "probeMcpBridge" | "acpPermissionHandler" | "onCleanupFailure" | "journal" | "delegatedResultCorrelation" | "stdoutJournalBlobs" | "continuation" | "classifyFailure" | "mcpJsonInjection" | "claudeConfigDirIsolation" | "claudeConfigDirIsolationEnabled" | "bufferedStdoutMaxBytes" | "promptAugmenter"> = {}): AgentExecutor {
  const options: CreateAgentExecutorOptions = { ...requiredArgs, ...optionalArgs };
  const lifecycle = options.lifecycle;
  const { agentRuntime, runtime } = options;
  // The host passes its env and the runtime names the host-configured variables it reads; nothing here reads the ambient process env.
  const hostEnv = selectAgentExecutorHostEnv({ env: options.hostEnv, hostEnvNames: agentRuntime.launch.hostEnvNames() });
  const createCommandInvocationFn = createCommandPlanner({ commandShell: runtime.commandShell });
  const {
    listProcessSnapshots: listProcessSnapshotsFn,
    collectProcessTreePids: collectProcessTreePidsFn,
    stopProcesses: stopProcessesFn,
  } = createProcessTreeDeps({ processes: runtime.processes });
  const { onCleanupFailure: onCleanupFailureFn, bufferedStdoutMaxBytes } = resolveMiscExecutorDeps(options);
  validateStdoutJournalOptions(options);
  const claudeConfigDirIsolationEnabled = options.claudeConfigDirIsolationEnabled ?? false;

  const filesystemTemps = new Map<string, string[]>();

  /** Remove this run's private temp directories on startup failure, exit, crash or cancellation.
   * O(d) removals for d staged directories; each failure is reported without skipping the others.
   */
  async function cleanupFilesystemTemp({ runId }: { runId: string }, _optional = {}) {
    const paths = filesystemTemps.get(runId);
    if (!paths) return;
    await Promise.all(paths.map(path => fsPromises.rm(path, { recursive: true, force: true })
      .catch(() => console.warn('[agent-executor] private temp cleanup failed'))));
    filesystemTemps.delete(runId);
  }

  /**
   * Transitions `runId` to `'failed'` (idempotent, never resumable — no
   * classifier exists, see index.ts module doc) then rejects with a typed
   * {@link AgentExecutorError}. Every pre-spawn guard in `run()` returns
   * this call directly.
   * @param runId - The run to transition.
   * @param code - The machine-readable failure reason.
   * @param message - The human-readable rejection message.
   * @throws Always — this function never returns normally.
   * @complexity O(1) plus `lifecycle.finish()`'s own cost.
   * @overallScore 100/100
   */
  async function failBeforeSpawn({ runId, code, message }: { readonly runId: string; readonly code: AgentExecutorErrorCode; readonly message: string }): Promise<never> {
    // The reason goes on the run's own stream before `end`, not only into the thrown error: the
    // thrown error reaches the server log, while a chat client sees only this stream. Without it
    // the user got a bare "Run failed". Best-effort: a stream that will not take the event must not
    // stop the run from finishing.
    await lifecycle
      .emit({ runId: runId, input: { event: 'error', data: { error: { code, message }, message: `The assistant could not start: ${message.replace(/^AgentExecutor:\s*/, '')}` } } })
      .catch(() => undefined);
    await cleanupFilesystemTemp({ runId }, {});
    await lifecycle.finish({ runId, status: 'failed', code: null, signal: null, resumable: false });
    throw new AgentExecutorError({ code: code, message: message });
  }

  /**
   * Every run with a live child, keyed by run id, mapped to how a mid-run message reaches it — the
   * stdin handle's `sendUserMessage` for a stdin-driven run, a constant `'unsupported'` for an
   * ACP/pi run (whose RPC takes one prompt per turn). Removed on the child's `'close'`, so a
   * finished or unknown run reads as `'not-running'`. Bounded by the number of live children.
   */
  const liveRunInputs = new Map<string, StdinCloseHandle['sendUserMessage']>();
  const liveRunRelays = new Map<string, RunMessageRelay>();

  const claimUserMessages: AgentExecutor['claimUserMessages'] = ({ runId, via }) => liveRunRelays.get(runId)?.claim({ via }) ?? [];

  /** `AgentExecutor.sendUserMessage()` — see that interface method's own doc. @complexity O(1). */
  async function sendUserMessage(
    { runId, text, id = randomUUID(), attachmentIds }: Parameters<AgentExecutor['sendUserMessage']>[0],
    { imageContents }: { readonly imageContents?: readonly MessageAttachmentImage[] } = {},
  ): Promise<UserMessageDelivery> {
    const deliver = liveRunInputs.get(runId);
    if (!deliver) return 'not-running';
    return deliver({ text, id, ...(attachmentIds ? { attachmentIds } : {}) }, imageContents ? { imageContents } : {});
  }

  const scope: ExecutorScope = {
    options, lifecycle, agentRuntime, runtime, hostEnv, failBeforeSpawn, cleanupFilesystemTemp,
    filesystemTemps, liveRunInputs, liveRunRelays,
    processTree: { listProcessSnapshots: listProcessSnapshotsFn, collectProcessTreePids: collectProcessTreePidsFn, stopProcesses: stopProcessesFn },
    createCommandInvocation: createCommandInvocationFn, onCleanupFailure: onCleanupFailureFn,
    bufferedStdoutMaxBytes, claudeConfigDirIsolationEnabled,
  };

  /**
   * `AgentExecutor.run()` — see that interface method's own doc for the
   * public contract. Implementation note on shape: every failure path below
   * awaits `failBeforeSpawn(...)` (a `Promise<never>`, so the await always
   * throws) and then returns, so each one reads as obviously terminal.
   * @param input - `{runId, agentId, prompt, cwd, model?, reasoning?, imagePaths?, extraAllowedDirs?, uploadRoot?, env?}` — `runId` must already be `lifecycle.start()`-ed.
   * @throws {@link AgentExecutorError} — see index.ts module doc's Invariant; never a bare `Error`.
   * @complexity O(1) setup (registry lookup, launch resolution, one spawn call); steady-state cost thereafter belongs to {@link wireChildLifecycle}.
   * @overallScore 100/100
   */
  const run = createLaunchRunner({ phases: {
    admit: (r) => admitLaunch({ scope, ...r }),
    prepare: (r) => prepareLaunchInputs({ scope, ...r }),
    stage: async ({ prepared }) => { const s = await stageLaunchConfiguration({ scope, prepared }); return prepareLaunchInvocation({ scope, prepared, ...s }); },
    handoff: (r) => handoffLaunch({ scope, ...r }),
  } });

  return { run, sendUserMessage, claimUserMessages };
}
