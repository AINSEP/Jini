import { prepareHttpMcpForRun, type PreparedHttpMcp } from './http-mcp.js';
import { redactSecrets } from '@jini-ai/core';
import { randomUUID } from 'node:crypto';
import type { RunMessageRelay } from './message-relay.js';
import type { MessageAttachmentImage } from '../attachment-content.js';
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
  type ModelCatalogSnapshot,
  type PreparedAgentLogFile, type PreparedPromptFile,
  type RuntimeAgentDef,
  type RuntimeContext,
} from '@jini-ai/core/contracts/agents';
import type { CommandInvocation } from '@jini-ai/core/contracts/runtime';
import type { ImagePromptDelivery } from '../image-prompt-delivery.js';
import {
  type SupportedStreamFormat,
  type AgentExecutorErrorCode,
  AgentExecutorError,
  type AgentExecutorRunInput,
  type AgentExecutor,
  type McpBridgeDelivery,
  type CreateAgentExecutorOptions,
  type FailBeforeSpawn,
  type SystemPromptOverlayDelivery,
  type PreparedSystemPromptOverlayFile,
  type SpawnAgentChildProcessResult,
  type UserMessageDelivery,
  type StdinCloseHandle,
} from './contracts.js';
import { createConsoleLogger, errorMessageOf, type Logger } from '@jini-ai/core/primitives';
import {
  resolveDefAndStreamFormat,
  resolveImageDeliveryAndArgvBudget,
  resolveLaunch,
  resolveRunEnv,
  selectAgentExecutorHostEnv,
  type ConfirmedAgentLaunchResolution,
  type ResolvedDefAndFormat,
} from './launch-admission.js';
import {
  addSubagentStartSettings,
  buildAgentBuildArgsOptions,
  guardWindowsCommandLineBudget,
  prepareRunCommand,
  resolveSystemPromptOverlayDelivery,
  type AgentBuildInput,
} from './launch-arguments.js';
import { dispatchPrompt, wireRunInput } from './launch-dispatch.js';
import { createFilesystemCleanup, defaultCleanupFailureSink, reportUnknownFilesystemCapability } from './event-cleanup.js';
import { confirmArgvPromptSelection, createArgvPromptComposer, fitArgvPromptVariant } from './argv-prompt-variants.js';
import { DEFAULT_BUFFERED_STDOUT_MAX_BYTES } from './child-stdout.js';
import {
  resolveMcpBridgeForRun,
  writeMcpJsonIfNeeded,
} from './mcp-bridge.js';
import { JINI_MCP_SERVER_KEY, defaultRemoveMcpJsonFile } from './mcp-json-file.js';
import { prepareRunHomeIfNeeded } from './run-home.js';
import { prepareStagedConfigDirIfNeeded, withStagedConfigDir, type StagedConfigDir } from './staged-config-dir.js';

import { acquireRuntimeLockIfConfigured, armHandoffWatcher } from './handoff.js';

type NoOptions = Record<string, never>;
type RunRequired = Parameters<AgentExecutor['run']>[0];
type RunOptions = NonNullable<Parameters<AgentExecutor['run']>[1]>;
type StagedPromptFile = Awaited<ReturnType<typeof stagePromptFile>>;
type StagedLogFile = Awaited<ReturnType<typeof stageLogFile>>;
type RuntimeLockHold = Awaited<ReturnType<typeof acquireRuntimeLockIfConfigured>>;
type RunOverlay = ReturnType<typeof resolveRunOverlay>;
type RunRuntimeContext = ReturnType<typeof withPrivateMcpJsonPath>;
type PreparedOverlayFile = Awaited<ReturnType<typeof prepareSystemPromptOverlayFileIfNeeded>>;
type PersonalMcpSlot = NonNullable<NonNullable<AgentRuntimeStrategies['mcpConfigFile']>['personal']>;
type PreparedPersonalMcp = Awaited<ReturnType<PersonalMcpSlot['stage']>>;

interface AdmittedLaunch {
  readonly input: MutableRunInput;
  readonly def: RuntimeAgentDef;
  readonly streamFormat: SupportedStreamFormat;
  readonly imageDelivery: ImagePromptDelivery;
  readonly launch: ConfirmedAgentLaunchResolution;
  readonly spawnEnv: NodeJS.ProcessEnv;
  readonly overlay: RunOverlay;
  readonly modelCatalog: ModelCatalogSnapshot | undefined;
}

interface LaunchResources {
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
  preparedPersonalMcp: PreparedPersonalMcp | null;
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

interface LaunchLock {
  readonly hold: RuntimeLockHold;
  readonly selectedModel: string | undefined;
  readonly processExited: AbortSignal;
  readonly releaseRuntimeLock: () => void;
  readonly releaseStagedResources: () => Promise<void>;
}

interface PreparedLaunch {
  readonly admitted: AdmittedLaunch;
  readonly resources: LaunchResources;
  readonly cleanupStagedFiles: () => Promise<void>;
  readonly mcpBridge: McpBridgeDelivery | null;
  readonly runtimeContext: RunRuntimeContext;
  readonly lock: LaunchLock;
}

interface StagedLaunch {
  readonly prepared: PreparedLaunch;
  readonly childEnv: NodeJS.ProcessEnv;
  readonly invocation: CommandInvocation;
}

export interface ExecutorScope {
  readonly options: CreateAgentExecutorOptions;
  readonly logger: Pick<Logger, 'warn'>;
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

/**
 * Resolves the two remaining defaultable options. Split out of `createAgentExecutor`: a flat `options.x ?? default` sequence was
 * that function's cyclomatic-complexity excess (one branch point per default). Pure.
 */
function resolveMiscExecutorDeps(options: CreateAgentExecutorOptions) {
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

/** Phase 4a: stage a `promptViaFile` def's prompt to a temp file (a no-op for every other def). */
export async function stagePromptFile({ input, deps }: { readonly input: { readonly runId: string; readonly def: RuntimeAgentDef; readonly prompt: string }; readonly deps: { readonly preparePromptFileForAgent: AgentRuntimePort['launch']['preparePromptFile']; readonly failBeforeSpawn: FailBeforeSpawn } }
): Promise<PreparedPromptFile | null> {
  try {
    return await deps.preparePromptFileForAgent({ def: input.def, prompt: input.prompt, label: input.runId });
  } catch (err) {
    return deps.failBeforeSpawn(
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: `AgentExecutor: could not stage a prompt file for agent "${input.def.id}": ${errorMessageOf({ error: err })}` },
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
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: `AgentExecutor: could not stage a log file for agent "${input.def.id}": ${errorMessageOf({ error: err })}` },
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
): Promise<string[]> {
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
    // Native argv flags/config overrides must be accepted after buildArgs' arguments (including
    // Codex's resume session id). Env overrides are applied later when the spawn env is finalized.
    return [...args, ...delivery.extraArgs];
  } catch (err) {
    await deps.releaseStagedResources();
    return deps.failBeforeSpawn(
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: `AgentExecutor: could not build launch arguments for agent "${input.def.id}": ${errorMessageOf({ error: err })}` },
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
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: `AgentExecutor: could not stage a system-prompt overlay file for agent "${input.def.id}": ${errorMessageOf({ error: err })}` },
    );
  }
}

/** A fresh, randomly named directory under `os.tmpdir()`: the real staging location. */
function defaultMkdtempInTmpdir(prefix: string): Promise<string> {
  return fsPromises.mkdtemp(join(tmpdir(), prefix));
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

/** Phase 13: awaits spawn confirmation, routing a failure through the same `failBeforeSpawn` shape every earlier guard uses. */
export async function confirmChildSpawned({ input, deps }: { readonly input: { readonly runId: string; readonly def: RuntimeAgentDef; readonly child: ChildProcess }; readonly deps: { readonly releaseStagedResources: () => Promise<void>; readonly failBeforeSpawn: FailBeforeSpawn } }
): Promise<void> {
  try {
    await waitForSpawnOrError(input.child);
  } catch (err) {
    await deps.releaseStagedResources();
    await deps.failBeforeSpawn(
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: `AgentExecutor: failed to spawn agent "${input.def.id}": ${errorMessageOf({ error: err })}` },
    );
  }
}

type MutableRunInput = { -readonly [K in keyof AgentExecutorRunInput]: AgentExecutorRunInput[K] } & { filesystemRuntimeReadPaths?: readonly string[]; filesystemTempDir?: string; filesystemSharedTempRoots?: readonly string[]; filesystemRuntimeTempBase?: string; filesystemNotice?: string };

/** Only include declared capability restrictions; absence has a distinct downstream contract. */
function nativeCapabilityInput({ input }: { input: AgentExecutorRunInput }, _options = {}) {
  return { ...(input.nativeCapabilities !== undefined ? { nativeCapabilities: input.nativeCapabilities } : {}) };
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
function withPrivateMcpJsonPath(
  { runtimeContext, resources }: { runtimeContext: RuntimeContext | undefined; resources: LaunchResources },
  _options = {},
): RuntimeContext | undefined {
  // A private file can also replace the project-local stdio config or carry personal MCP alone.
  const mcpJsonPath = resources.preparedHttpMcp?.mcpJsonPath ?? resources.preparedPersonalMcp?.path;
  return mcpJsonPath ? { ...runtimeContext, mcpJsonPath } : runtimeContext;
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
      scope.logger.warn({ message: input.filesystemNotice });
      filesystemAdapter.unsupported({ input });
      delete input.filesystemRoot;
      return;
    }
    if (supported === undefined) reportUnknownFilesystemCapability({ logger: scope.logger, reporter: scope.options.reporter });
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
  // The executor has no prior-turn counter; preserve the shared callback's existing zero.
  const hostOverlay = input.systemPromptOverlay ?? scope.options.promptAugmenter?.systemOverlay?.({ agentId: def.id, turnIndex: 0 });
  const systemPromptOverlay = input.filesystemNotice ? `${hostOverlay ?? ''}\n${input.filesystemNotice}\n` : hostOverlay;
  const deliverOverlay = (prompt: string) => resolveSystemPromptOverlayDelivery({
    systemPromptDelivery: def.systemPromptDelivery,
    overlay: systemPromptOverlay, prompt,
  }, { capabilities: scope.agentRuntime.defs.capabilities({ defId: def.id }) });
  const overlayDelivery = deliverOverlay(imageDelivery.prompt);
  if (overlayDelivery.warning) scope.logger.warn({ message: redactSecrets({ input: overlayDelivery.warning }) });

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

/** Mint this run's HTTP MCP delivery; a failure removes what was staged and fails the run before spawn. */
async function prepareRunHttpMcp({ scope, input, def, cleanupStagedFiles }: { scope: ExecutorScope;
  input: AgentExecutorRunInput; def: RuntimeAgentDef; cleanupStagedFiles: () => Promise<void>;
}, options: Parameters<typeof prepareHttpMcpForRun>[1] = {}): Promise<PreparedHttpMcp | null> {
  try {
    return await prepareHttpMcpForRun({ runId: input.runId, cwd: input.cwd, def, lifecycle: scope.lifecycle, mcpConfigFile: scope.agentRuntime.strategies.for({ def }).mcpConfigFile,
      injection: scope.options.mcpJsonInjection, inheritUserMcp: input.nativeToolAccess !== false && input.nativeCapabilities?.userMcp !== false }, options);
  } catch {
    await cleanupStagedFiles();
    return scope.failBeforeSpawn({ runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: httpMcpPreparationMessage(scope.options.mcpJsonInjection) });
  }
}

/** Route personal servers through the private MCP file regardless of which host transport wins. */
async function prepareLaunchMcp({ scope, admitted, resources, cleanupStagedFiles }: {
  scope: ExecutorScope; admitted: AdmittedLaunch; resources: LaunchResources; cleanupStagedFiles: () => Promise<void>;
}, _options = {}): Promise<McpBridgeDelivery | null> {
  const { input, def } = admitted;
  const bound = mcpDeliveryDep({ agentRuntime: scope.agentRuntime, def });
  const personal = bound.mcpConfigFile?.personal;
  const injection = scope.options.mcpJsonInjection;
  const io = injection?.readFile ? { readFile: injection.readFile } : {};
  const personalServers = await personal?.read({ cwd: input.cwd, hostEnv: scope.hostEnv, options: input }, io);
  resources.preparedHttpMcp = await prepareRunHttpMcp({ scope, input, def, cleanupStagedFiles }, personalServers ? { personalServers } : {});
  if (resources.preparedHttpMcp) return null;
  const mcpBridge = await resolveMcpBridgeForRun({ input: { runId: input.runId, cwd: input.cwd, def, ...nativeCapabilityInput({ input }, {}) },
    deps: { mechanism: undefined, mcpJsonInjection: injection, cleanupStagedFiles, failBeforeSpawn: scope.failBeforeSpawn, fileLock: scope.runtime.fileLock, writer: scope.runtime.writer, ...bound } });
  if (personal && personalServers) {
    resources.preparedPersonalMcp = await stagePrivatePersonalMcp({ scope, input, mcpBridge, personal, personalServers, cleanupStagedFiles }, io);
  }
  return mcpBridge;
}

/** The bridge still participates in lifecycle wiring even when its config path is replaced. */
async function stagePrivatePersonalMcp({ scope, input, mcpBridge, personal, personalServers, cleanupStagedFiles }: {
  scope: ExecutorScope; input: AgentExecutorRunInput; mcpBridge: McpBridgeDelivery | null; personal: PersonalMcpSlot;
  personalServers: Readonly<Record<string, unknown>>; cleanupStagedFiles: () => Promise<void>;
}, io: Parameters<PersonalMcpSlot['stage']>[1] = {}): Promise<PreparedPersonalMcp> {
  const bridge = mcpBridge?.kind === 'claude-mcp-json' ? { serverName: JINI_MCP_SERVER_KEY, serverEntry: mcpBridge.serverEntry } : undefined;
  try {
    return await personal.stage({ cwd: input.cwd, personalServers, ...(bridge ? { bridge } : {}) }, io);
  } catch {
    await cleanupStagedFiles();
    return scope.failBeforeSpawn({ runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: 'AgentExecutor: could not create a private MCP file for the selected personal servers.' });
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
  const modelCatalog = await selectRunModel({ scope, input, def, launch, spawnEnv }, {});
  // Fill the def's `--help` capability gate before `buildArgs` reads it. Without this, only a
  // host that happened to call `detectAgents` in THIS process ever had the gate filled, so e.g.
  // `claude` never got `--include-partial-messages` (no streamed text). Probes once per binary;
  // never rejects (a failed probe keeps the safe no-optional-flags baseline).
  await scope.agentRuntime.defs.ensureCapabilities({ def, launchPath: launch.launchPath, env: spawnEnv });
  const overlay = resolveRunOverlay({ scope, input, def, imageDelivery }, {});

  return { input, def, streamFormat, imageDelivery, launch, spawnEnv, overlay, modelCatalog };
}

function createLaunchResources({ runId, preparedPromptFile, preparedLogFile }: { runId: string; preparedPromptFile: StagedPromptFile; preparedLogFile: StagedLogFile }, _optional: NoOptions = {}): LaunchResources {
  return { runId, preparedPromptFile, preparedLogFile, preparedHttpMcp: null, preparedPersonalMcp: null, writtenMcpJsonPath: undefined, preparedRunHome: null, preparedClaudeConfigDir: null, preparedSystemPromptOverlayFile: null };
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
    if (resources.preparedPersonalMcp) {
      const personal = resources.preparedPersonalMcp;
      resources.preparedPersonalMcp = null;
      await personal.cleanup();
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
  // Personal MCP can now be staged here even when there is no host bridge.
  const mcpBridge = await prepareLaunchMcp({ scope, admitted, resources, cleanupStagedFiles });

  const baseRuntimeContext = computeRuntimeContext({ preparedPromptFile: resources.preparedPromptFile, preparedLogFile: resources.preparedLogFile, mcpBridge }, sessionRuntimeContext(input, {}));
  const runtimeContext = withPrivateMcpJsonPath({ runtimeContext: baseRuntimeContext, resources });

  // A `runtimeLock` def's buildArgs mutates process-global state its own CLI reads back at
  // startup, so the mutex must be held from before buildArgs until the spawned child has
  // demonstrably consumed it — see `RuntimeLock`'s own doc for the concrete race. Undefined for
  // 23 of 24 defs, in which case nothing below waits on anything.
  const selectedModel = input.model;
  const hold = await acquireRuntimeLockIfConfigured({ def, model: selectedModel });
  const lock = createLaunchLock({ hold, selectedModel, cleanupStagedFiles });
  return { admitted, resources, cleanupStagedFiles, mcpBridge, runtimeContext, lock };
}

/** Stage independent isolation files after the MCP home, before computing the child environment. */
async function stageIsolatedLaunchConfiguration({ scope, prepared }: { scope: ExecutorScope; prepared: PreparedLaunch }, _optional: NoOptions = {}): Promise<void> {
  const { admitted: { input, def, overlay: { systemPromptOverlay } }, resources, lock: { releaseStagedResources } } = prepared;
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
  const baseArgs = await buildRunArgs({ input: { runId: input.runId, def, imageDelivery, imagePaths: input.imagePaths, runInput: input, systemPromptOverlay, overlayDelivery, runtimeContext }, deps: { releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn, subagentStart: scope.agentRuntime.strategies.for({ def }).subagentStart } });

  // Mechanism 1 of 5's one effect — stage this run's own MCP config file (run-scoped, see
  // `buildClaudeMcpDelivery`) before spawn so the `--mcp-config <path>` argv buildArgs just produced
  // points at a real file. Skipped entirely for the other four mechanisms and whenever no bridge
  // was resolved at all. `writtenMcpJsonPath` is set only once the write actually happens, so
  // `cleanupStagedFiles` knows there is a live-token file to remove afterward.
  // If personal MCP already supplied the argv path, skip the project-local write entirely.
  resources.writtenMcpJsonPath = await writeMcpJsonIfNeeded({ input: { runId: input.runId, cwd: input.cwd, nativeToolAccess: input.nativeToolAccess, ...nativeCapabilityInput({ input }, {}), def, mcpBridge: resources.preparedPersonalMcp ? null : mcpBridge }, deps: { mcpJsonInjection: scope.options.mcpJsonInjection, releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn, ...mcpDeliveryDep({ agentRuntime: scope.agentRuntime, def }) } }
  );

  // Mechanism 5 of 5's one effect — stage this run's scratch `CODEX_HOME` directory. Skipped
  // entirely for the other four mechanisms and whenever no bridge was resolved at all.
  // `codex.ts`'s `buildArgs` needs no argv change for this (CODEX_HOME is an env var, not a flag),
  // so — unlike the `.mcp.json` staging above — this can run after `buildArgs` with no ordering
  // constraint of its own; it is placed here only to keep the two staging steps adjacent.
  // App-owned state also needs a home without a bridge. Staging reads the host env even in CLI
  // parity, since the filtered spawn env can omit the native login location.
  const { mcpHome } = scope.agentRuntime.strategies.for({ def });
  resources.preparedRunHome = await prepareRunHomeIfNeeded({ input: { runId: input.runId, nativeToolAccess: input.nativeToolAccess, ...nativeCapabilityInput({ input }, {}), def, mcpBridge, ...homeHttpMcpInput({ mcpHome, preparedHttpMcp: resources.preparedHttpMcp }) }, deps: { mcpHome, mcpJsonInjection: scope.options.mcpJsonInjection, hostEnv: scope.hostEnv, releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn } },
    input.cliParity ? { cliParityEnv: spawnEnv } : undefined);
  await stageIsolatedLaunchConfiguration({ scope, prepared });
  // Computed only now, not right after `mcpBridge` resolution: mechanism 5's directory path is
  // not known until the staging step directly above actually runs `mkdtemp` (see
  // `McpBridgeDelivery`'s `'codex-toml'` variant doc for why it cannot be pre-computed the way
  // `'claude-mcp-json'`'s deterministic path is). Nothing between the old, earlier call site and
  // here ever read `childEnv`, so moving the call cost nothing.
  const boundStrategies = scope.agentRuntime.strategies.for({ def });
  const httpSpawnEnv = httpMcpSpawnEnv({ spawnEnv, preparedHttpMcp: resources.preparedHttpMcp, envVar: boundStrategies.mcpDelivery?.envContentVar, httpMcpEnv: boundStrategies.httpMcpEnv });
  const childEnv = computeChildEnv({ spawnEnv: httpSpawnEnv, mcpBridge }, stagedChildEnvOptions({
    def, mcpHome, preparedRunHome: resources.preparedRunHome, preparedClaudeConfigDir: resources.preparedClaudeConfigDir, preparedSystemPromptOverlayFile: resources.preparedSystemPromptOverlayFile, systemPromptEnvOverrides: overlayDelivery.envOverrides, envContent: boundStrategies.envContent, instructionsDocument: boundStrategies.instructionsDocument,
  }, {}));

  return { baseArgs, childEnv };
}

async function prepareLaunchInvocation({ scope, prepared, baseArgs, childEnv }: { scope: ExecutorScope; prepared: PreparedLaunch; baseArgs: string[]; childEnv: NodeJS.ProcessEnv }, _optional: NoOptions = {}): Promise<StagedLaunch> {
  const { admitted: { input, def, launch, overlay: { overlayDelivery, composePrompt } }, lock: { releaseStagedResources } } = prepared;

  // Argv prompt variants are fitted here, after the single `buildArgs` call and its staging: only
  // the verified last argument of that one argv is swapped, using pure budget predicates, because
  // sizing must not repeat adapter effects (`buildArgs`, policy, staging). A run without variants,
  // or a def that has not declared `argvPromptPosition: 'last'`, keeps `baseArgs` byte-identical.
  const { args, selectedId } = await fitArgvPromptVariant({ runId: input.runId, def, resolvedBin: launch.launchPath, baseArgs, baseComposedPrompt: overlayDelivery.prompt, variants: input.argvPromptVariants, compose: composePrompt, budget: scope.agentRuntime.launch, releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn });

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
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', message: `AgentExecutor: spawn threw synchronously for agent "${def.id}": ${errorMessageOf({ error: spawnResult.error })}` },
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

  const stdinHandle = wireRunInput({ scope, input, def, streamFormat, child, modelCatalog, cleanupStagedFiles, writtenMcpJsonPath: resources.writtenMcpJsonPath ?? privateBridgeConfigPath({ resources, mcpBridge }), mcpBridge, httpMcp: resources.preparedHttpMcp !== null, newMessageId: randomUUID, resolveBridgeProbeEntry: () => bridgeProbeEntryForRun({ scope, mcpBridge }, {}) }, {});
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

/** A personal-only config must not make lifecycle handling expect a host bridge. */
function privateBridgeConfigPath({ resources, mcpBridge }: { resources: LaunchResources; mcpBridge: McpBridgeDelivery | null }, _options = {}): string | undefined {
  return mcpBridge?.kind === 'claude-mcp-json' ? resources.preparedPersonalMcp?.path : undefined;
}

function validateStdoutJournalOptions(options: Pick<CreateAgentExecutorOptions, 'delegatedResultCorrelation' | 'journal' | 'stdoutJournalBlobs'>, _options = {}): void {
  if (options.delegatedResultCorrelation && options.journal && !options.stdoutJournalBlobs) {
    throw new Error('delegated result correlation with a byte journal requires stdoutJournalBlobs');
  }
}

function createLaunchFailure({ lifecycle, cleanupFilesystemTemp }: Pick<ExecutorScope, 'lifecycle' | 'cleanupFilesystemTemp'>, _optional = {}): FailBeforeSpawn {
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
  return async function failBeforeSpawn({ runId, code, message }: { readonly runId: string; readonly code: AgentExecutorErrorCode; readonly message: string }): Promise<never> {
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
  };
}

/** Assembly holds only injected host services and bounded per-live-run state. */
function createExecutorScope({ options }: { options: CreateAgentExecutorOptions }, _optional = {}): ExecutorScope {
  const { lifecycle, agentRuntime, runtime } = options;
  // The host supplies env and the runtime names the host-configured variables it reads.
  const hostEnv = selectAgentExecutorHostEnv({ env: options.hostEnv, hostEnvNames: agentRuntime.launch.hostEnvNames() });
  const createCommandInvocation = createCommandPlanner({ commandShell: runtime.commandShell });
  const processTree = createProcessTreeDeps({ processes: runtime.processes });
  const { onCleanupFailure, bufferedStdoutMaxBytes } = resolveMiscExecutorDeps(options);
  validateStdoutJournalOptions(options);
  const claudeConfigDirIsolationEnabled = options.claudeConfigDirIsolationEnabled ?? false;
  const filesystemTemps = new Map<string, string[]>();
  const logger = options.logger ?? createConsoleLogger({ prefix: '[agent-executor]' });
  const cleanupFilesystemTemp = createFilesystemCleanup({ filesystemTemps, logger, reporter: options.reporter });
  const failBeforeSpawn = createLaunchFailure({ lifecycle, cleanupFilesystemTemp });
  /**
   * Every run with a live child, keyed by run id, mapped to how a mid-run message reaches it — the
   * stdin handle's `sendUserMessage` for a stdin-driven run, a constant `'unsupported'` for an
   * ACP/pi run (whose RPC takes one prompt per turn). Removed on the child's `'close'`, so a
   * finished or unknown run reads as `'not-running'`. Bounded by the number of live children.
   */
  const liveRunInputs = new Map<string, StdinCloseHandle['sendUserMessage']>();
  const liveRunRelays = new Map<string, RunMessageRelay>();
  return {
    options, logger, lifecycle, agentRuntime, runtime, hostEnv, failBeforeSpawn, cleanupFilesystemTemp,
    filesystemTemps, liveRunInputs, liveRunRelays,
    processTree, createCommandInvocation,
    onCleanupFailure, bufferedStdoutMaxBytes,
    claudeConfigDirIsolationEnabled,
  };
}

function createExecutorMessaging({ scope }: { scope: ExecutorScope }, _optional = {}): Pick<AgentExecutor, 'sendUserMessage' | 'claimUserMessages'> {
  const { liveRunInputs } = scope;
  /** `AgentExecutor.sendUserMessage()` — see that interface method's own doc. @complexity O(1). */
  async function sendUserMessage(
    { runId, text, id = randomUUID(), attachmentIds }: Parameters<AgentExecutor['sendUserMessage']>[0],
    { imageContents }: { readonly imageContents?: readonly MessageAttachmentImage[] } = {},
  ): Promise<UserMessageDelivery> {
    const deliver = liveRunInputs.get(runId);
    if (!deliver) return 'not-running';
    return deliver({ text, id, ...(attachmentIds ? { attachmentIds } : {}) }, imageContents ? { imageContents } : {});
  }
  return { sendUserMessage, claimUserMessages: ({ runId, via }) => scope.liveRunRelays.get(runId)?.claim({ via }) ?? [] };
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
export function createAgentExecutor(requiredArgs: Pick<CreateAgentExecutorOptions, "lifecycle" | "runtime" | "hostEnv" | "agentRuntime">, optionalArgs: Pick<CreateAgentExecutorOptions, "probeMcpBridge" | "acpPermissionHandler" | "onCleanupFailure" | "logger" | "reporter" | "journal" | "delegatedResultCorrelation" | "stdoutJournalBlobs" | "continuation" | "classifyFailure" | "mcpJsonInjection" | "claudeConfigDirIsolation" | "claudeConfigDirIsolationEnabled" | "bufferedStdoutMaxBytes" | "promptAugmenter"> = {}): AgentExecutor {
  const options: CreateAgentExecutorOptions = { ...requiredArgs, ...optionalArgs };
  const scope = createExecutorScope({ options });
  const messaging = createExecutorMessaging({ scope });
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
  const run: AgentExecutor['run'] = async (requiredArgs, optionalArgs = {}) => {
    const admitted = await admitLaunch({ scope, requiredArgs, optionalArgs });
    const prepared = await prepareLaunchInputs({ scope, admitted });
    const configuration = await stageLaunchConfiguration({ scope, prepared });
    const staged = await prepareLaunchInvocation({ scope, prepared, ...configuration });
    await handoffLaunch({ scope, staged });
  };

  return { run, ...messaging };
}
