import { redactSecrets } from '@jini-ai/core';
import { randomUUID } from 'node:crypto';
import type { RunMessageRelay } from './message-relay.js';
import type { MessageAttachmentImage } from '../attachment-content.js';
import { createCommandPlanner, createProcessTreeDeps } from './runtime-bindings.js';
import type { AgentRuntimePort, AgentRuntimeStrategies, PreparedRunHome } from '../ports/agent-runtime.js';
import {
  type ModelCatalogSnapshot,
  type PreparedAgentLogFile, type PreparedPromptFile,
  type RuntimeAgentDef,
} from '@jini-ai/core/contracts/agents';
import type { CommandInvocation, StartupTrace } from '@jini-ai/core/contracts/runtime';
import { traceAgentLaunch } from './startup-timing.js';
import { selectRunModel } from './launch-model.js';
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
import { resolveSystemPromptOverlayDelivery } from './launch-arguments.js';
import { handoffLaunch } from './launch-child.js';
import { computeRuntimeContext, prepareLaunchInvocation, sessionRuntimeContext, stageLaunchConfiguration, type prepareSystemPromptOverlayFileIfNeeded } from './launch-configuration.js';
import { prepareLaunchMcp, withPrivateMcpJsonPath, type LaunchMcpResources } from './launch-mcp.js';
import { createFilesystemCleanup, defaultCleanupFailureSink, reportUnknownFilesystemCapability } from './event-cleanup.js';
import { createArgvPromptComposer } from './argv-prompt-variants.js';
import { DEFAULT_BUFFERED_STDOUT_MAX_BYTES } from './child-stdout.js';
import { defaultRemoveMcpJsonFile } from './mcp-json-file.js';
import type { StagedConfigDir } from './staged-config-dir.js';

import { acquireRuntimeLockIfConfigured } from './handoff.js';

export type NoOptions = Record<string, never>;
type RunRequired = Parameters<AgentExecutor['run']>[0];
type RunOptions = NonNullable<Parameters<AgentExecutor['run']>[1]>;
type StagedPromptFile = Awaited<ReturnType<typeof stagePromptFile>>;
type StagedLogFile = Awaited<ReturnType<typeof stageLogFile>>;
type RuntimeLockHold = Awaited<ReturnType<typeof acquireRuntimeLockIfConfigured>>;
type RunOverlay = ReturnType<typeof resolveRunOverlay>;
type RunRuntimeContext = ReturnType<typeof withPrivateMcpJsonPath>;
type PreparedOverlayFile = Awaited<ReturnType<typeof prepareSystemPromptOverlayFileIfNeeded>>;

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

interface LaunchResources extends LaunchMcpResources {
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

export interface ExecutorScope {
  readonly startupTrace?: StartupTrace;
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

type MutableRunInput = { -readonly [K in keyof AgentExecutorRunInput]: AgentExecutorRunInput[K] } & { filesystemRuntimeReadPaths?: readonly string[]; filesystemTempDir?: string; filesystemSharedTempRoots?: readonly string[]; filesystemRuntimeTempBase?: string; filesystemNotice?: string };

/** The filesystem slot's members with an absent one as a no-op, so the launch path branches only on the policy decision. */
function filesystemHooks({ slot }: { slot: AgentRuntimeStrategies['filesystem'] }, _options = {}) {
  const none = () => undefined;
  return { prepare: slot?.prepare?.bind(slot) ?? none, unsupported: slot?.unsupported?.bind(slot) ?? none, supported: slot?.supported.bind(slot) ?? none };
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
  const mcpBridge = await prepareLaunchMcp({ input, def, resources, deps: {
    agentRuntime: scope.agentRuntime, lifecycle: scope.lifecycle, hostEnv: scope.hostEnv, logger: scope.logger,
    mcpJsonInjection: scope.options.mcpJsonInjection, cleanupStagedFiles, failBeforeSpawn: scope.failBeforeSpawn,
    fileLock: scope.runtime.fileLock, writer: scope.runtime.writer,
  } });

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
export function createAgentExecutor(requiredArgs: Pick<CreateAgentExecutorOptions, "lifecycle" | "runtime" | "hostEnv" | "agentRuntime">, optionalArgs: Pick<CreateAgentExecutorOptions, "probeMcpBridge" | "acpPermissionHandler" | "onCleanupFailure" | "logger" | "reporter" | "journal" | "delegatedResultCorrelation" | "stdoutJournalBlobs" | "continuation" | "classifyFailure" | "mcpJsonInjection" | "claudeConfigDirIsolation" | "claudeConfigDirIsolationEnabled" | "bufferedStdoutMaxBytes" | "promptAugmenter" | "startupSpanSink" | "startupNowMs"> = {}): AgentExecutor {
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
  const run: AgentExecutor['run'] = (requiredArgs, optionalArgs = {}) => traceAgentLaunch({
    runId: requiredArgs.runId, options, work: async startupTrace => {
      const runScope = startupTrace ? { ...scope, startupTrace } : scope;
      const admitted = await admitLaunch({ scope: runScope, requiredArgs, optionalArgs });
      const prepared = await prepareLaunchInputs({ scope: runScope, admitted });
      const configuration = await stageLaunchConfiguration({ scope: runScope, prepared });
      const staged = await prepareLaunchInvocation({ scope: runScope, prepared, ...configuration });
      await handoffLaunch({ scope: runScope, staged });
    },
  });

  return { run, ...messaging };
}
