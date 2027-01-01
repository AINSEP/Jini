import { startupFailureEvidence } from '../session-coordination.js';
import { tryRecordFailureReference } from '@jini-ai/core/errors/reporter';
import type { AgentBehaviorSettings } from '@jini-ai/core/settings';
import { createAcpServerNotices } from './acp-server-notices.js';
import { applyCliIsolationEnv, applyCliIsolationPolicy, createCliIsolationRoot, prepareCliWorkspace, reportCliIsolationCapabilities } from './cli-isolation.js';
import { legacyWarmOption } from '@jini-ai/core/contracts/agents/live-chat-session';
import { replyLengthGuidance } from '@jini-ai/core/contracts/agents/reply-length';
import { redactSecrets } from '@jini-ai/core';
import { randomUUID } from 'node:crypto';
import type { RunMessageRelay } from './message-relay.js';
import type { MessageAttachmentImage } from '../attachment-content.js';
import { createCommandPlanner, createProcessTreeDeps } from './runtime-bindings.js';
import type { AgentRuntimePort, PreparedRunHome } from '../ports/agent-runtime.js';
import {
  type ModelCatalogSnapshot,
  type PreparedAgentLogFile, type PreparedPromptFile,
  type RuntimeAgentDef,
} from '@jini-ai/core/contracts/agents';
import type { CommandInvocation, StartupTrace } from '@jini-ai/core/contracts/runtime';
import { dispatchExternalDriver } from './external-driver.js';
import { applyUnattendedPolicy, scopeForRunApprovals } from './run-approvals.js';
import { markUnattendedRun } from '../run-approval-timing.js';
import { overlayWithRuntimeGuidance } from './run-guidance.js';
import { traceAgentLaunch } from './startup-timing.js';
import { assertMcpServerName, requestsAgentConfigHome } from '@jini-ai/core/contracts/agents';
import { prepareOpenCodeModel, selectRunModel } from './launch-model.js';
import { applyImagePromptDelivery, type ImagePromptDelivery } from '../image-prompt-delivery.js';
import {
  type SupportedStreamFormat,
  AgentExecutorError,
  type AgentExecutorRunInput,
  type AgentExecutor,
  type McpBridgeDelivery,
  type CreateAgentExecutorOptions,
  type FailBeforeSpawn,
  type PreparedSystemPromptOverlayFile,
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
import { privateHomeDeleteRefusal } from './native-delete-process.js';
import { defaultPermissionMode, grantsCliParity, resolveSystemPromptOverlayDelivery } from './launch-arguments.js';
import { defaultLiveChats, resolveLiveChatsOptions } from './live-chat/options.js';
import { createLiveChatRegistry, type LiveChatRegistry } from './live-chat/registry.js';
import { handoffLaunch } from './launch-child.js';
import { createChatAttachments } from './live-chat/chat-attachments.js';
import { liveChatControls, sweepEndedAttachmentFolders, useChatAttachmentFolder } from './live-chat/launch-attachments.js';
import { computeRuntimeContext, enforceFilesystemRuntime, loadAgentBehavior, prepareLaunchInvocation, sessionRuntimeContext, stageLaunchConfiguration } from './launch-configuration.js';
import type { AcpPersonalServer } from './acp-personal-tools.js';
import { prepareLaunchMcp, withPrivateMcpJsonPath, type LaunchMcpResources } from './launch-mcp.js';
import { createFilesystemCleanup, defaultCleanupFailureSink } from './event-cleanup.js';
import { createArgvPromptComposer } from './argv-prompt-variants.js';
import { DEFAULT_BUFFERED_STDOUT_MAX_BYTES } from './child-stdout.js';
import { defaultRemoveMcpJsonFile, JINI_MCP_SERVER_KEY } from './mcp-json-file.js';
import type { StagedConfigDir } from './staged-config-dir.js';

import { acquireRuntimeLockIfConfigured } from './handoff.js';

export type NoOptions = Record<string, never>;
type StagedPromptFile = Awaited<ReturnType<typeof stagePromptFile>>;
type StagedLogFile = Awaited<ReturnType<typeof stageLogFile>>;
type RuntimeLockHold = Awaited<ReturnType<typeof acquireRuntimeLockIfConfigured>>;
type RunOverlay = ReturnType<typeof resolveRunOverlay>;
type RunRuntimeContext = ReturnType<typeof withPrivateMcpJsonPath>;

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
  preparedConfigDir: StagedConfigDir | null;
  /**
   * Set once `prepareSystemPromptOverlayFileIfNeeded` has actually staged this run's overlay file
   * for a `'config-instructions-file'` def, so `cleanupStagedFiles` knows there is a temp
   * directory to remove. Cleared as it is consumed, matching `preparedRunHome`'s identical
   * single-removal discipline. Only that one strategy stages a file this way — `null` for every
   * other def/strategy/no-overlay run.
   */
  preparedSystemPromptOverlayFile: PreparedSystemPromptOverlayFile | null;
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
  /** The CLI and its own arguments, before a Windows `.cmd` shim wraps them into `invocation`. */
  readonly cli: { readonly command: string; readonly args: readonly string[] };
  /** Set when the CLI was told to ask before these servers' tools; it asks over ACP. */
  readonly personalServers?: readonly AcpPersonalServer[] | undefined;
}

export interface ExecutorScope {
  readonly warm?: LiveChatRegistry;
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
  readonly chatAttachments: ReturnType<typeof createChatAttachments>;
  readonly liveRunInputs: Map<string, StdinCloseHandle['sendUserMessage']>;
  readonly liveRunRelays: Map<string, RunMessageRelay>;
  readonly shouldWarnAcpMcpServer: ReturnType<typeof createAcpServerNotices>;
  readonly shouldWarnAcpModelControl: (agentId: string, sessionId: string) => boolean;
  readonly processTree: ReturnType<typeof createProcessTreeDeps>;
  readonly createCommandInvocation: ReturnType<typeof createCommandPlanner>;
  readonly onCleanupFailure: ReturnType<typeof resolveMiscExecutorDeps>['onCleanupFailure'];
  readonly bufferedStdoutMaxBytes: ReturnType<typeof resolveMiscExecutorDeps>['bufferedStdoutMaxBytes'];
  readonly cliIsolationRoot: (parent?: string) => Promise<string>;
  readonly configDirIsolationEnabled: boolean;
  readonly configDirIsolation: CreateAgentExecutorOptions['claudeConfigDirIsolation'];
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
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', cause: err, message: `AgentExecutor: could not stage a prompt file for agent "${input.def.id}": ${errorMessageOf({ error: err })}` },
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
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', cause: err, message: `AgentExecutor: could not stage a log file for agent "${input.def.id}": ${errorMessageOf({ error: err })}` },
    );
  }
}

export type MutableRunInput = { -readonly [K in keyof AgentExecutorRunInput]: AgentExecutorRunInput[K] } & { agentBehavior?: AgentBehaviorSettings; keepCliDefaults?: boolean; cliIsolation?: 'app' | 'inherit-user'; filesystemRuntimeReadPaths?: readonly string[]; filesystemTempDir?: string; filesystemSharedTempRoots?: readonly string[]; filesystemRuntimeTempBase?: string; filesystemNotice?: string };

/** Validates launch input and selects the definition synchronously before yielding. */
async function prepareRunContext({ scope, requiredArgs, optionalArgs }: { scope: ExecutorScope;
  requiredArgs: Parameters<AgentExecutor['run']>[0]; optionalArgs: NonNullable<Parameters<AgentExecutor['run']>[1]>;
}, _options = {}): Promise<ResolvedDefAndFormat & { input: MutableRunInput }> {
  const input: MutableRunInput = { ...requiredArgs, ...optionalArgs };
  if (input.permissionMode !== undefined && input.permissionMode !== 'restricted' && input.permissionMode !== 'bypass') {
    return scope.failBeforeSpawn({ runId: input.runId, code: 'AGENT_PERMISSION_MODE_INVALID', message: 'AgentExecutor: permissionMode must be restricted or bypass' });
  }
  // Lookup runs before the first await so a subsequent registry replacement cannot change this run's definition.
  const resolved = await resolveDefAndStreamFormat({ input, deps: { getAgentDef: (required) => scope.agentRuntime.defs.get(required), failBeforeSpawn: scope.failBeforeSpawn } });
  prepareOpenCodeModel(input, scope.options.openCodeDefaultModel);
  await loadAgentBehavior({ scope, input });
  // Resolved after the person's preferences load, so their "no built-in tools" keeps the run restricted.
  input.permissionMode = defaultPermissionMode(input);
  // Previous launch rule: Install the default before launch staging so it follows the same path as explicit liveChat.
  // The default is gone because only the host knows which principal owns the process.
  return { input, ...resolved };
}

async function enforceNativeToolPolicy({ scope, input, def }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef }, _options = {}) {
  Object.assign(input, scope.agentRuntime.launch.resolveNativeToolPolicy({ def, policy: input }));
  // The user preference can narrow the launch policy. Enabling it leaves the host's limits intact.
  if (input.agentBehavior?.allowBuiltInTools === false) {
    input.nativeToolAccess = false;
    input.disableNativeBuiltins = true;
    input.chromeIntegration = false;
  }
  // Never silently ignore a host's locked native-tool policy on another CLI.
  // Parity cannot override an explicit lock or a restricted run.
  const fullAccess = grantsCliParity(input);
  // Omission grants access only. Keeping the CLI's own model and tool-loading defaults stays an explicit request.
  input.keepCliDefaults = fullAccess && input.cliParity === true;
  input.cliParity = fullAccess;
  // Hosts show ASK as an owner card before calling the executor. This backstop must
  // run before HTTP preparation or environment inheritance can mint/expose a run token.
  const isolatedConfigHome = planRuntimeConfigHome({ scope, input, def });
  if (typeof isolatedConfigHome === 'string') {
    return scope.failBeforeSpawn({ runId: input.runId, code: 'NATIVE_TOOL_POLICY_UNSUPPORTED', message: isolatedConfigHome });
  }
  await enforcePlan({ scope, input, def, isolatedConfigHome });
  const unheld = isolatedConfigHome ? privateHomeDeleteRefusal({ scope, def, input }) : undefined;
  if (unheld) return scope.failBeforeSpawn({ runId: input.runId, code: 'NATIVE_TOOL_POLICY_UNSUPPORTED', message: unheld });
  return isolatedConfigHome;
}

function planRuntimeConfigHome({ scope, input, def }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef }): boolean | string {
  const runtime = scope.agentRuntime.launch;
  // An older runtime binding can handle ordinary runs but cannot honor a new isolation request.
  if (!runtime.planConfigHome) return requestsAgentConfigHome(input) ? 'The agent runtime does not support a private configuration home.' : false;
  const plan = runtime.planConfigHome({ def, policy: input });
  // A runtime that opts into isolation must also stage the private directory before spawn.
  if (plan === true && !runtime.stageConfigHome) return 'The agent runtime cannot stage its private configuration home.';
  return plan;
}

async function enforcePlan({ scope, input, def, isolatedConfigHome }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef; isolatedConfigHome: boolean }): Promise<void> {
  if (input.nativeToolAccess === undefined && input.nativeCapabilities === undefined) return;
  const plan = scope.agentRuntime.launch.planRun({ def, policy: input, ...(isolatedConfigHome ? { host: { isolatedConfigHome } } : {}) });
  if (plan.verdict !== 'RUN') {
    const ask = plan.verdict === 'ASK';
    await scope.failBeforeSpawn({ runId: input.runId, code: ask ? 'NATIVE_TOOL_APPROVAL_REQUIRED' : 'NATIVE_TOOL_POLICY_UNSUPPORTED',
      message: `${def.name} needs your approval before it can use these tools: ${ask ? plan.keys.join(', ') : plan.reason}. Allow access for this agent or choose another installed agent.`,
      ...(ask ? { details: { keys: [...plan.keys] } } : {}) });
  }
}

/** Validate every directory after image augmentation, before model probes or resource staging.
 * Unknown containment fails this run; O(n) filesystem checks for n attachment directories.
 */
async function enforceFilesystemPaths({ scope, input, def }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef }, _options = {}) {
  if (input.filesystemRoot === undefined) return;
  // Path grants depend on the attachment paths, regardless of any pending peer mail.
  const imageDelivery = applyImagePromptDelivery({ imageDelivery: def.imageDelivery, prompt: '', imagePaths: input.imagePaths, extraAllowedDirs: input.extraAllowedDirs });
  try {
    input.filesystemRoot = scope.agentRuntime.filesystem.validateLaunch({ filesystemRoot: input.filesystemRoot, cwd: input.cwd,
      ...(imageDelivery.extraAllowedDirs ? { extraAllowedDirs: imageDelivery.extraAllowedDirs } : {}),
      ...(input.imagePaths ? { imagePaths: input.imagePaths } : {}),
    });
    await applyReadFolders(scope, input, input.filesystemRoot);
    input.cwd = input.filesystemRoot;
  } catch (cause) {
    await scope.failBeforeSpawn({ runId: input.runId, code: 'FILESYSTEM_POLICY_INVALID', cause, message: 'Folder-limited launch refused: invalid filesystem root, working directory or attachment path.' });
  }
}

function isNativeChatOverlay({ id, overlay }: { id: string; overlay: string | undefined }): boolean {
  return (id === 'claude' || id === 'codex') && Boolean(overlay?.trim());
}

function resolveRunOverlay({ scope, input, def, imageDelivery }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef; imageDelivery: ImagePromptDelivery }) {
  // Phase 8, hoisted deliberately above EVERY step that writes or sends the prompt. Four
  // different channels carry a prompt in this driver, and they do not all run at the same point:
  // the `promptViaFile` staging below writes its file BEFORE `buildArgs`, `buildArgs` itself runs
  // mid-`run()`, and stdin/ACP/pi-rpc all send theirs AFTER spawn. Resolving the overlay once,
  // here, is what lets all four consume the same decision; resolving it later (as this used to,
  // inside `buildRunArgs`) could only ever reach `buildArgs`, so the 17 defs that discard that
  // argument, plus grok-build's staged file, silently received no overlay at all.
  // The executor has no prior-turn counter; preserve the shared callback's existing zero.
  const hostOverlay = input.systemPromptOverlay ?? scope.options.promptAugmenter?.systemOverlay?.({ agentId: def.id, turnIndex: 0 });
  const instructions = overlayWithRuntimeGuidance(hostOverlay, def, input);
  // The host opts into chat guidance via its run overlay, not just by installing a prompt augmenter.
  const systemPromptOverlay = isNativeChatOverlay({ id: def.id, overlay: input.systemPromptOverlay })
    ? [instructions, replyLengthGuidance(input)].join('\n\n') : instructions;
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
async function resolveRunLaunch({ scope, input, def, isolatedConfigHome }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef; isolatedConfigHome: boolean }, _options = {}) {
  // The def's own declared env (e.g. claude's `ENABLE_TOOL_SEARCH=false`) is a default the run's
  // env can override. Detection already spawns with it (`detection.ts`); without this the run
  // spawn silently dropped it. Declared by the def itself, so it never widens SEC-001's allowlist.
  const defaults = { ...def.env };
  // Eager loading was cheap only for the isolated bridge. Let the user's CLI decide in parity.
  if (input.keepCliDefaults) delete defaults.ENABLE_TOOL_SEARCH;
  const resolvedEnv = { ...defaults, ...await resolveLaunchEnvironment(scope, input) };
  const launch = await resolveLaunch({ input: { runId: input.runId, def, resolvedEnv }, deps: { resolveAgentLaunch: (required, optional) => scope.agentRuntime.launch.resolve(required, optional), failBeforeSpawn: scope.failBeforeSpawn } }
  );

  const configHome = isolatedConfigHome ? await stageRunConfigHome({ scope, input, def }) : undefined;
  try {
    const spawnEnv = scope.agentRuntime.launch.applyEnv({
      env: { ...resolvedEnv }, launch, agentId: def.id, model: input.model, ...(configHome ? { configHome } : {}),
    });
    // A stricter host-managed configuration already provides the private launch environment.
    return { launch, spawnEnv: configHome ? spawnEnv : await applyCliIsolationEnv(scope, input, def, spawnEnv) };
  } catch (cause) {
    // Composing admitted config may fail on non-JSON host data. Release the scratch home before reporting.
    return scope.failBeforeSpawn({ runId: input.runId, code: 'AGENT_SPAWN_FAILED', cause, message: 'CLI_ISOLATION_ENV_FAILED: Could not prepare the agent launch environment.' });
  }
}

async function resolveLaunchEnvironment(scope: ExecutorScope, input: MutableRunInput) {
  const { agentId, model } = input;
  const credentials = !input.env && !input.credentialEnv && model
    ? await scope.agentRuntime.launch.modelCredentials?.({ agentId, model }) : undefined;
  return resolveRunEnv({ input: credentials ? { credentialEnv: credentials } : input, hostEnv: scope.hostEnv });
}

async function stageRunConfigHome({ scope, input, def }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef }) {
  try {
    // Isolation must use the host configuration, never environment values provided by the run.
    const staged = await scope.agentRuntime.launch.stageConfigHome!({ policy: input, hostEnv: scope.options.hostEnv });
    scope.filesystemTemps.set(input.runId, [...(scope.filesystemTemps.get(input.runId) ?? []), staged.home]);
    return staged;
  } catch (cause) {
    return scope.failBeforeSpawn({ runId: input.runId, code: 'AGENT_SPAWN_FAILED', cause,
      message: `Could not isolate the ${def.name} configuration for this run.` });
  }
}

async function resolveCliIsolation(scope: ExecutorScope, input: MutableRunInput): Promise<void> {
  const setting = scope.options.cliIsolation;
  try {
    input.cliIsolation = typeof setting === 'function' ? await setting() : setting ?? 'inherit-user';
  } catch (cause) {
    // A failed read must not start a CLI with a different policy than the stored setting.
    return scope.failBeforeSpawn({ runId: input.runId, code: 'AGENT_SPAWN_FAILED', cause, message: 'CLI_ISOLATION_SETTING_READ_FAILED: Could not read personal CLI settings.' });
  }
}

async function prepareLaunchWorkspace(scope: ExecutorScope, input: MutableRunInput, def: RuntimeAgentDef): Promise<void> {
  await enforceFilesystemPaths({ scope, input, def });
  // External drivers have no local CLI working directory.
  if (def.externalMcpInjection === 'external-driver') return;
  try {
    await prepareCliWorkspace(scope, input);
  } catch (cause) {
    return scope.failBeforeSpawn({ runId: input.runId, code: 'AGENT_SPAWN_FAILED', cause, message: 'CLI_ISOLATION_WORKSPACE_FAILED: Could not prepare the app workspace.' });
  }
}

async function admitLaunch({ scope, context }: {
  scope: ExecutorScope;
  context: Awaited<ReturnType<typeof prepareRunContext>>;
}, _optional: NoOptions = {}): Promise<AdmittedLaunch | undefined> {
  const { input, def, streamFormat } = context;

  // Delegated calls from this launch share the same unattended policy as native calls.
  if (input.approvals === 'unattended') markUnattendedRun({ lifecycle: scope.lifecycle, runId: input.runId });
  const isolatedConfigHome = await enforceNativeToolPolicy({ scope, input, def }, {});
  await prepareLaunchWorkspace(scope, input, def);
  // Resolve peer mail with the same workspace that will identify the live process.
  if (scope.warm) input.prompt = await scope.warm.preparePrompt({ input, def });
  await useChatAttachmentFolder({ scope, input, def });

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
  const imageDelivery = await resolveImageDeliveryAndArgvBudget({ input: { runId: input.runId, def, prompt: input.prompt, imagePaths: input.imagePaths, extraAllowedDirs: input.extraAllowedDirs }, deps: { promptArgvBudget: (required, optional) => scope.agentRuntime.launch.promptArgvBudget(required, optional), failBeforeSpawn: scope.failBeforeSpawn } }
  );
  if (def.externalMcpInjection === 'external-driver') {
    const { systemPromptOverlay } = resolveRunOverlay({ scope, input, def, imageDelivery });
    await dispatchExternalDriver({ scope, input, system: systemPromptOverlay });
    return;
  }
  await resolveCliIsolation(scope, input);
  applyCliIsolationPolicy(scope, input, def);
  applyUnattendedPolicy({ scope, input, def });
  const { launch, spawnEnv } = await resolveRunLaunch({ scope, input, def, isolatedConfigHome }, {});
  await enforceFilesystemRuntime({ scope, input, def, launch, spawnEnv });
  const modelCatalog = await selectRunModel({ scope, input, def, launch, spawnEnv }, {});
  // Fill the def's `--help` capability gate before `buildArgs` reads it. Without this, only a
  // host that happened to call `detectAgents` in THIS process ever had the gate filled, so e.g.
  // `claude` never got `--include-partial-messages` (no streamed text). A read is kept per binary;
  // never rejects (a failed probe keeps the safe no-optional-flags baseline until a later run retries).
  await scope.agentRuntime.defs.ensureCapabilities({ def, launchPath: launch.launchPath, env: spawnEnv });
  reportCliIsolationCapabilities(scope, input, def);
  const overlay = resolveRunOverlay({ scope, input, def, imageDelivery });

  return { input, def, streamFormat, imageDelivery, launch, spawnEnv, overlay, modelCatalog };
}

function createLaunchResources({ runId, preparedPromptFile, preparedLogFile }: { runId: string; preparedPromptFile: StagedPromptFile; preparedLogFile: StagedLogFile }, _optional: NoOptions = {}): LaunchResources {
  return { runId, preparedPromptFile, preparedLogFile, preparedHttpMcp: null, preparedPersonalMcp: null, writtenMcpJsonPath: undefined, preparedRunHome: null, preparedConfigDir: null, preparedSystemPromptOverlayFile: null };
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
    if (resources.preparedConfigDir) {
      const stagedConfigDirToRemove = resources.preparedConfigDir;
      resources.preparedConfigDir = null;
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
    observability: scope.options.processRecorder,
    mcpJsonInjection: scope.options.mcpJsonInjection, cleanupStagedFiles, failBeforeSpawn: scope.failBeforeSpawn,
    mcpServerName: scope.options.mcpServerName,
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

function createLaunchFailure({ lifecycle, cleanupFilesystemTemp, options }: Pick<ExecutorScope, 'lifecycle' | 'cleanupFilesystemTemp' | 'options'>, _optional = {}): FailBeforeSpawn {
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
  return async function failBeforeSpawn({ runId, code, message, details, cause }: Parameters<FailBeforeSpawn>[0]): Promise<never> {
    const rejection = new AgentExecutorError({ code, message }, { details, cause });
    const evidence = cause === undefined ? {} : startupFailureEvidence({ error: cause, runId, code, reason: message });
    // The reporter sees the original cause. The event carries caller-safe copy and the reference.
    rejection.requestId = tryRecordFailureReference(
      { error: cause ?? rejection, step: 'Start agent process', operation: 'agent-executor.start' },
      { reporter: options.reporter },
    );
    // The reason goes on the run's own stream before `end`, not only into the thrown error: the
    // thrown error reaches the server log, while a chat client sees only this stream. Without it
    // the user got a bare "Run failed". Best-effort: a stream that will not take the event must not
    // stop the run from finishing.
    await lifecycle
      .emit({ runId: runId, input: { event: 'error', data: { ...evidence, error: { code, message, ...(details ? { details } : {}), ...(rejection.requestId ? { requestId: rejection.requestId } : {}) }, message: `The assistant could not start: ${message.replace(/^AgentExecutor:\s*/, '')}` } } })
      .catch(() => undefined);
    await cleanupFilesystemTemp({ runId }, {});
    await lifecycle.finish({ runId, status: 'failed', code: null, signal: null, resumable: false }, evidence);
    throw rejection;
  };
}

/** Apply host defaults once at binding, preserving legacy-only bindings and their idle policy. */
export function liveChatBinding(options: NonNullable<Parameters<typeof createAgentExecutor>[1]>,
  revoke?: (input: { runId: string }) => void, peerTurns?: import('./live-chat/ports.js').PeerTurnStore) {
  const { liveChats, [legacyWarmOption]: legacyWarm } = options;
  const onRevoke = liveChats ? liveChats.revoke : legacyWarm?.revoke;
  const hooks = revoke ? { revoke(input: { runId: string }) { revoke(input); onRevoke?.(input); } } : {};
  if (legacyWarm && !liveChats) return { [legacyWarmOption]: { ...legacyWarm, ...hooks } };
  return { liveChats: defaultLiveChats({ ...liveChats, peerTurns: liveChats?.peerTurns ?? peerTurns, ...hooks }) };
}

/** Assembly holds injected host services and bounded run/session state. */
function createExecutorScope({ options }: { options: CreateAgentExecutorOptions }, _optional = {}): ExecutorScope {
  const { lifecycle, agentRuntime, runtime } = options;
  // The host supplies env and the runtime names the host-configured variables it reads.
  const hostEnv = selectAgentExecutorHostEnv({ env: options.hostEnv, hostEnvNames: agentRuntime.launch.hostEnvNames() });
  const createCommandInvocation = createCommandPlanner({ commandShell: runtime.commandShell });
  const processTree = createProcessTreeDeps({ processes: runtime.processes });
  const { onCleanupFailure, bufferedStdoutMaxBytes } = resolveMiscExecutorDeps(options);
  validateStdoutJournalOptions(options);
  assertMcpServerName({ name: options.mcpServerName ?? JINI_MCP_SERVER_KEY });
  const configDirIsolationEnabled = options.claudeConfigDirIsolationEnabled ?? false;
  const filesystemTemps = new Map<string, string[]>();
  const logger = options.logger ?? createConsoleLogger({ prefix: '[agent-executor]' });
  const liveChats = resolveLiveChatsOptions({ liveChats: options.liveChats, [legacyWarmOption]: options[legacyWarmOption] });
  const cleanupFilesystemTemp = createFilesystemCleanup({ filesystemTemps, logger, reporter: options.reporter });
  const failBeforeSpawn = createLaunchFailure({ lifecycle, cleanupFilesystemTemp, options });
  /**
   * Every run with a live child, keyed by run id, mapped to how a mid-run message reaches it — the
   * stdin handle's `sendUserMessage` for a stdin-driven run, a constant `'unsupported'` for an
   * ACP/pi run (whose RPC takes one prompt per turn). Removed on the child's `'close'`, so a
   * finished or unknown run reads as `'not-running'`. Bounded by the number of live children.
   */
  const liveRunInputs = new Map<string, StdinCloseHandle['sendUserMessage']>();
  const liveRunRelays = new Map<string, RunMessageRelay>();
  // One warning per agent/session across spawned turns. Bound retention in long-lived daemons.
  const warnedAcpSessions = new Set<string>();
  sweepEndedAttachmentFolders({ enabled: Boolean(liveChats), logger });
  return {
    options, logger, lifecycle, agentRuntime, runtime, hostEnv, failBeforeSpawn, cleanupFilesystemTemp,
    ...(liveChats ? { warm: createLiveChatRegistry(liveChats, {
      logger, supportsLiveWire: def => Boolean(agentRuntime.strategies.for({ def }).liveChatWire),
    }) } : {}),
    filesystemTemps, chatAttachments: createChatAttachments(), liveRunInputs, liveRunRelays,
    shouldWarnAcpMcpServer: createAcpServerNotices(),
    shouldWarnAcpModelControl: (agentId, sessionId) => {
      const key = JSON.stringify([agentId, sessionId]);
      if (warnedAcpSessions.has(key)) return false;
      if (warnedAcpSessions.size >= 2048) warnedAcpSessions.delete(warnedAcpSessions.values().next().value!);
      warnedAcpSessions.add(key);
      return true;
    },
    processTree, createCommandInvocation,
    onCleanupFailure, bufferedStdoutMaxBytes,
    cliIsolationRoot: createCliIsolationRoot(logger),
    configDirIsolationEnabled,
    configDirIsolation: options.claudeConfigDirIsolation,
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
export function createAgentExecutor(requiredArgs: Pick<CreateAgentExecutorOptions, "lifecycle" | "runtime" | "hostEnv" | "agentRuntime">, optionalArgs: Pick<CreateAgentExecutorOptions, "openCodeDefaultModel" | "readFolderGrants" | "personalToolApproval" | "readAgentBehavior" | "nativeDeleteApproval" | "liveChats" | typeof legacyWarmOption | "probeMcpBridge" | "acpPermissionHandler" | "onCleanupFailure" | "logger" | "reporter" | "journal" | "delegatedResultCorrelation" | "stdoutJournalBlobs" | "continuation" | "classifyFailure" | "mcpJsonInjection" | "mcpServerName" | "cliIsolation" | "processSupervisor" | "claudeConfigDirIsolation" | "claudeConfigDirIsolationEnabled" | "bufferedStdoutMaxBytes" | "promptAugmenter" | "processRecorder" | "startupSpanSink" | "startupNowMs"> = {}): AgentExecutor {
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
    runId: requiredArgs.runId, options, work: async selectTrace => {
      try {
        const context = await prepareRunContext({ scope, requiredArgs, optionalArgs });
        const startupTrace = selectTrace({ record: context.def.recordStartupTimings === true });
        const approvalScope = scopeForRunApprovals({ scope, input: context.input, def: context.def });
        const runScope = startupTrace ? { ...approvalScope, startupTrace } : approvalScope;
        const admitted = await admitLaunch({ scope: runScope, context });
        if (!admitted) return;
        // Supply the admitted prompt before peer messages and launch overlays are added.
        try { options.lifecycle.noteRunInput?.({ runId: requiredArgs.runId, input: requiredArgs.prompt }, { fallback: true }); }
        catch { /* Trace input capture cannot prevent a launch. */ }
        const prepared = await prepareLaunchInputs({ scope: runScope, admitted });
        const configuration = await stageLaunchConfiguration({ scope: runScope, prepared });
        const staged = await prepareLaunchInvocation({ scope: runScope, prepared, ...configuration });
        await handoffLaunch({ scope: runScope, staged });
      } finally {
        // Peer messages taken into this prompt go back to the chat's queue unless the prompt was dispatched.
        scope.warm?.settlePrompt({ runId: requiredArgs.runId, delivered: false });
      }
    },
  });

  return { run, ...messaging, ...liveChatControls({ scope }) };
}

async function applyReadFolders(scope: ExecutorScope, input: MutableRunInput, filesystemRoot: string): Promise<void> {
  const folders = await scope.options.readFolderGrants?.({ runId: input.runId, filesystemRoot });
  if (folders?.length) input.readOnlyExtraDirs = [...new Set([...(input.readOnlyExtraDirs ?? []), ...folders])];
  if (input.readOnlyExtraDirs) input.readOnlyExtraDirs = scope.agentRuntime.filesystem.validateReadOnlyExtraDirs({ filesystemRoot, dirs: input.readOnlyExtraDirs });
}
