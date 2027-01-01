import { verifiedOfferPolicy } from '@jini-ai/core/contracts/agents';
import { createLaunchTempDirectory } from '@jini-ai/platform/process';
import { promises as fsPromises } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PreparedAgentLogFile, PreparedPromptFile, RuntimeAgentDef, RuntimeContext } from '@jini-ai/core/contracts/agents';
import type { AgentBehaviorSettings } from '@jini-ai/core/settings';
import { personalMcpExplicitlyOff } from '@jini-ai/core/contracts/agents';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { errorMessageOf } from '@jini-ai/core/primitives';
import type { AgentRuntimeStrategies, LocalFullSupportStatus, PreparedRunHome } from '../ports/agent-runtime.js';
import type { ImagePromptDelivery } from '../image-prompt-delivery.js';
import type { AgentExecutorRunInput, FailBeforeSpawn, McpBridgeDelivery, PreparedSystemPromptOverlayFile, SystemPromptOverlayDelivery } from './contracts.js';
import type { PreparedHttpMcp } from './http-mcp.js';
import type { ExecutorScope, MutableRunInput, NoOptions, PreparedLaunch, StagedLaunch } from './launch.js';
import { addSubagentStartSettings, buildAgentBuildArgsOptions, guardWindowsCommandLineBudget, prepareRunCommand, type AgentBuildInput } from './launch-arguments.js';
import { confirmArgvPromptSelection, fitArgvPromptVariant } from './argv-prompt-variants.js';
import { reportUnknownFilesystemCapability } from './event-cleanup.js';
import type { ConfirmedAgentLaunchResolution } from './launch-admission.js';
import { mcpDeliveryDep } from './launch-mcp.js';
import { writeMcpJsonIfNeeded } from './mcp-bridge.js';
import { takesSingleTurn } from './live-chat/single-turn.js';
import { JINI_MCP_SERVER_KEY } from './mcp-json-file.js';
import { prepareRunHomeIfNeeded } from './run-home.js';
import { prepareStagedConfigDirIfNeeded, withStagedConfigDir, type StagedConfigDir } from './staged-config-dir.js';

export async function loadAgentBehavior({ scope, input }: { scope: ExecutorScope; input: MutableRunInput }) {
  if (!scope.options.readAgentBehavior) return;
  try {
    input.agentBehavior = await scope.options.readAgentBehavior({ runId: input.runId });
  } catch (cause) {
    await scope.failBeforeSpawn({ runId: input.runId, code: 'AGENT_SPAWN_FAILED', cause,
      message: 'The agent behavior preferences could not be read.' });
  }
}

export function agentBehaviorGuidance(settings: AgentBehaviorSettings | undefined): string | undefined {
  if (!settings) return undefined;
  const browser = settings.askBeforeBrowserPosting
    ? 'Before posting or publishing through your own browser, explain what you intend to post and ask the user for confirmation.'
    : 'You do not need a separate conversational confirmation to post through your own browser. Follow all approval prompts from the tool.';
  const reuse = settings.reuseExistingItem
    ? 'Before creating an item, look for an existing item that fits. Reuse it unless the user asks for a new item.'
    : undefined;
  return [browser, reuse].filter(Boolean).join('\n\n');
}

/** The filesystem slot's members with an absent one as a no-op, so the launch path branches only on the policy decision. */
function filesystemHooks({ slot }: { slot: AgentRuntimeStrategies['filesystem'] }) {
  const none = () => undefined;
  return { prepare: slot?.prepare?.bind(slot) ?? none, unsupported: slot?.unsupported?.bind(slot) ?? none, supported: slot?.supported.bind(slot) ?? none };
}

async function stageFilesystemRuntimeTemp({ scope, input, filesystemRoot, spawnEnv, fs }: {
  scope: Pick<ExecutorScope, 'agentRuntime' | 'filesystemTemps'>;
  input: MutableRunInput; filesystemRoot: string; spawnEnv: NodeJS.ProcessEnv;
  fs: Pick<typeof fsPromises, 'mkdir' | 'mkdtemp' | 'realpath'>;
}): Promise<string[]> {
  const runtimeDir = join(filesystemRoot, '.agent-runtime');
  await fs.mkdir(runtimeDir, { recursive: true, mode: 0o700 });
  // Refuse a runtime-folder symlink escaping the site before creating anything beneath it.
  scope.agentRuntime.filesystem.validateLaunch({ filesystemRoot, cwd: input.cwd, extraAllowedDirs: [runtimeDir] });
  const tempDir = await fs.realpath(await fs.mkdtemp(join(runtimeDir, 'tmp-')));
  input.filesystemTempDir = tempDir;
  const runtimeTemps = [...(scope.filesystemTemps.get(input.runId) ?? []), tempDir];
  scope.filesystemTemps.set(input.runId, runtimeTemps);
  // Recheck after creation too: swapping the runtime symlink must never grant outside temp access.
  scope.agentRuntime.filesystem.validateLaunch({ filesystemRoot, cwd: input.cwd, extraAllowedDirs: [tempDir] });
  input.filesystemSharedTempRoots = [spawnEnv.TMPDIR, spawnEnv.TMP, spawnEnv.TEMP].filter((path): path is string => Boolean(path));
  spawnEnv.TMPDIR = tempDir;
  spawnEnv.TMP = tempDir;
  spawnEnv.TEMP = tempDir;
  return runtimeTemps;
}

/** Why a `local-full` launch was refused, as a stable token the error text carries so a report can name it. */
type LocalFullRefusalDetail = 'AGENT_NOT_SUPPORTED' | 'IMPLEMENTATION_UNSUPPORTED' | 'VERSION_UNSUPPORTED' | 'VERSION_UNKNOWN' | 'NO_FILESYSTEM_SLOT' | 'STAGING_FAILED';

/** A slot the launch can actually apply: present and carrying the one hook every policy needs. A null or
 * half-bound slot must never pass as protection. Pure, O(1). */
function usableFilesystemSlot({ slot }: { slot: AgentRuntimeStrategies['filesystem'] }): boolean {
  return slot != null && typeof slot.supported === 'function';
}

type LocalFullRefusal = Exclude<LocalFullRefusalDetail, 'VERSION_UNSUPPORTED'>
  | { readonly detail: 'VERSION_UNSUPPORTED'; readonly displayName: string; readonly minimumVersion: string };

/** The first refusal the evidence can prove, in the order that decides the most specific message. Pure, O(1). */
function localFullRefusal({ supported, hasFilesystemSlot, protection }: {
  supported: LocalFullSupportStatus; hasFilesystemSlot: boolean; protection: AgentRuntimeStrategies['localAccessProtection'];
}): LocalFullRefusal | null {
  // A positive probe alone cannot establish that the definition protects this access level.
  if (protection === undefined) return 'AGENT_NOT_SUPPORTED';
  // Updating a fallback implementation cannot supply the official CLI's protection.
  if (supported === 'unsupported-implementation') return 'IMPLEMENTATION_UNSUPPORTED';
  // A negative probe for a declared capability means the installed CLI does not meet its requirements.
  if (supported === 'unsupported') return { detail: 'VERSION_UNSUPPORTED', ...protection };
  if (supported === 'unknown') return 'VERSION_UNKNOWN';
  return hasFilesystemSlot ? null : 'NO_FILESYSTEM_SLOT';
}

/** A refusal's own sentence plus its detail token. Staging text never names a host path. Pure, O(1). */
function localFullRefusalMessage({ refusal, displayName }: { refusal: LocalFullRefusal; displayName: string }): string {
  // Only a definition that declares protection can provide an actionable minimum version.
  if (typeof refusal === 'object') {
    return `Local access protection requires ${refusal.displayName} ${refusal.minimumVersion} or later. Update ${refusal.displayName} and try again. [FILESYSTEM_POLICY_UNSUPPORTED:${refusal.detail}]`;
  }
  const text: Record<typeof refusal, string> = {
    AGENT_NOT_SUPPORTED: `${displayName} does not support local access protection. There is no supported CLI version for this agent.`,
    IMPLEMENTATION_UNSUPPORTED: `This CLI implementation does not support local access protection. Select an official ${displayName} executable and try again.`,
    VERSION_UNKNOWN: `Local access could not be confirmed for ${displayName}: the CLI version is unknown. Update the CLI and try again.`,
    NO_FILESYSTEM_SLOT: `Local access is not available for ${displayName}: its agent runtime has no filesystem policy.`,
    STAGING_FAILED: `Local access could not be prepared for ${displayName}: staging the private runtime folder failed. Check the workspace folder and try again.`,
  };
  return `${text[refusal]} [FILESYSTEM_POLICY_UNSUPPORTED:${refusal}]`;
}

/** A kept chat process, or a single turn that has to ask before personal tools. */
function mayStartLive(scope: ExecutorScope, input: MutableRunInput, def: RuntimeAgentDef) {
  if (input.liveChat && scope.warm?.enabled(input.liveChat)) return true;
  return !!scope.warm && takesSingleTurn({ scope, def });
}

async function prepareOwnerScratch({ scope, input, def, spawnEnv }: { scope: ExecutorScope;
  input: MutableRunInput; def: RuntimeAgentDef; spawnEnv: NodeJS.ProcessEnv;
}): Promise<void> {
  // Only a gated peer transport uses the owner marker in private scratch.
  if (def.liveChat?.peerTurns === 'record-only') return;
  // The owner gate needs private scratch even for a host without a folder policy.
  if (!mayStartLive(scope, input, def) || !scope.agentRuntime.strategies.for({ def }).liveChatLaunch) return;
  const runtimeTemps: string[] = [];
  scope.filesystemTemps.set(input.runId, runtimeTemps);
  try {
    await scope.agentRuntime.strategies.for({ def }).filesystem?.prepare?.({ input, spawnEnv, runtimeTemps });
  } catch {
    return scope.failBeforeSpawn({ runId: input.runId, code: 'FILESYSTEM_POLICY_UNSUPPORTED',
      message: 'Could not prepare private storage for this chat.' });
  }
}

async function stageFolderLimitedRuntime({ scope, input, def, launch, spawnEnv, filesystemRoot, localFull }: {
  scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef; launch: ConfirmedAgentLaunchResolution;
  spawnEnv: NodeJS.ProcessEnv; filesystemRoot: string; localFull: boolean;
}): Promise<LocalFullRefusal | null> {
  const probe = { agentId: def.id, launchPath: launch.launchPath, env: spawnEnv };
  const { filesystem: slot, localAccessProtection } = scope.agentRuntime.strategies.for({ def });
  // Local-full needs the same cause-specific evidence available to host preflight.
  if (localFull) {
    const supported = await scope.agentRuntime.filesystem.localFullSupport(probe);
    const refusal = localFullRefusal({ supported, hasFilesystemSlot: usableFilesystemSlot({ slot }), protection: localAccessProtection });
    if (refusal) return refusal;
  }
  // Admission already proved support for local-full, so only an ordinary launch needs the boolean probe.
  const supported = localFull ? true : await scope.agentRuntime.filesystem.assertSupport(probe);
  const runtimeTemps = await stageFilesystemRuntimeTemp({ scope, input, filesystemRoot, spawnEnv, fs: fsPromises });
  const filesystemAdapter = filesystemHooks({ slot });
  const preparation = filesystemAdapter.prepare({ input, spawnEnv, runtimeTemps });
  if (preparation) await preparation;
  if (supported === false) {
    await reportUnsupportedFolders(scope, input);
    filesystemAdapter.unsupported({ input });
    delete input.filesystemRoot;
    return null;
  }
  if (supported === undefined) reportUnknownFilesystemCapability({ logger: scope.logger, reporter: scope.options.reporter });
  // A host-supplied probe may report support for another id; preserve the existing policy in that case.
  // (The runtime now binds that shared policy for every definition.)
  filesystemAdapter.supported({ input, launchPath: launch.launchPath, spawnEnv }, { filesystem: scope.agentRuntime.filesystem });
  return null;
}

/** Apply supported confinement without removing providers; unknown versions keep the settings.
 * Only an explicit local-full request requires positive evidence of protection: there an unsupported
 * or unknown version, or a runtime with no filesystem slot, refuses the launch instead, each with its
 * own message and detail token. An ordinary folder-limited run keeps the existing unsupported and
 * unknown provider behavior. Runtime and git config reads are explicit infrastructure exceptions;
 * network is unchanged. O(1) metadata/staging I/O plus the cached, bounded version probe.
 */
export async function enforceFilesystemRuntime({ scope, input, def, launch, spawnEnv }: { scope: ExecutorScope;
  input: MutableRunInput; def: RuntimeAgentDef; launch: ConfirmedAgentLaunchResolution; spawnEnv: NodeJS.ProcessEnv;
}): Promise<void> {
  const { filesystemRoot } = input;
  const localFull = input.filesystemAccess === 'local-full';
  if (localFull && filesystemRoot === undefined) {
    return scope.failBeforeSpawn({ runId: input.runId, code: 'FILESYSTEM_POLICY_INVALID',
      message: 'Local access needs a workspace folder to protect your settings. Open a folder and try again.' });
  }
  if (filesystemRoot === undefined) return prepareOwnerScratch({ scope, input, def, spawnEnv });
  // Any staging error fails closed with a fixed message because host errors can include private paths.
  let cause: unknown;
  const prepared = await orFallback<LocalFullRefusal | null>({
    step: 'Prepare folder-limited runtime', fallback: 'STAGING_FAILED',
    work: () => stageFolderLimitedRuntime({ scope, input, def, launch, spawnEnv, filesystemRoot, localFull }),
  }, { observe: ({ error }) => { cause = error; } });
  if (prepared !== null) {
    await scope.failBeforeSpawn({ runId: input.runId, code: 'FILESYSTEM_POLICY_UNSUPPORTED', cause, message: localFull
      ? localFullRefusalMessage({ refusal: prepared, displayName: def.name })
      : 'Folder-limited launch refused: invalid host settings or private runtime directory.' });
  }
}

/** An env-content delivery or a staged instructions file is only resolved for a def whose runtime binds the matching slot, so a missing one is a binding bug: fail before spawn rather than start the CLI without its bridge or overlay. */
function requireSlot<T>({ slot, name }: { slot: T | undefined; name: string }, _options = {}): T {
  if (slot === undefined) throw new Error(`AgentExecutor: this delivery needs the runtime strategies' ${name} slot`);
  return slot;
}

/** Assemble the child environment from the runtime's bound delivery slots.
 * Merge MCP and instructions in sequence so they can share a document. Keep bridge
 * credentials in the environment or staged files because process arguments can be inspected.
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
  const stagedHomeApplied = stagedHome === undefined ? instructionsApplied : stagedHome.withStagedHome({ env: instructionsApplied, homeDir: stagedHome.dir });
  const stagedConfigApplied =
    stagedConfigDir === undefined ? stagedHomeApplied : withStagedConfigDir({ env: stagedHomeApplied, stagedConfigDir });
  return systemPromptEnvOverrides === undefined ? stagedConfigApplied : { ...stagedConfigApplied, ...systemPromptEnvOverrides };
}

/** Session fields use the same nonempty-string rule as the CLI buildArgs boundary. */
export function sessionRuntimeContext(
  { resumeSessionId, newSessionId }: { resumeSessionId?: string | null | undefined; newSessionId?: string | undefined }, _options = {},
): Pick<RuntimeContext, 'resumeSessionId' | 'newSessionId'> {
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
 * `resumesSessionViaCli` def continue its own CLI session across turns instead of
 * spawning cold every time. Either one alone must still produce a context — a run supplying ONLY a
 * session id, with no prompt/log file staged and no file-based MCP bridge, is exactly the common
 * case for a resumed turn.
 */
export function computeRuntimeContext({ preparedPromptFile, preparedLogFile, mcpBridge }: { readonly preparedPromptFile: PreparedPromptFile | null; readonly preparedLogFile: PreparedAgentLogFile | null; readonly mcpBridge: McpBridgeDelivery | null }, { resumeSessionId, newSessionId }: { readonly resumeSessionId?: string | null; readonly newSessionId?: string } = {}
): RuntimeContext | undefined {
  const context: RuntimeContext = {
    ...(preparedPromptFile ? { promptFilePath: preparedPromptFile.path } : {}),
    ...(preparedLogFile ? { agentLogFilePath: preparedLogFile.path } : {}),
    // Safe to pass before the file exists: `writeMcpJsonForRun` runs after buildArgs but still
    // before spawn, so the path is real by the time the child process starts.
    ...(mcpBridge && 'mcpJsonPath' in mcpBridge ? { mcpJsonPath: mcpBridge.mcpJsonPath } : {}),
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
/** The launch must match the plan: a per-run isolation claim let `planRun` skip the personal-MCP
 * consent when that switch is off, so the final argv must really isolate. The definition owns the
 * CLI-specific check; this stays CLI-agnostic. Throws (refusing the spawn) on a mismatch. Pure, O(n). */
export function assertPerRunMcpIsolation({ def, options, argv }: {
  def: Pick<RuntimeAgentDef, 'id' | 'mcpIsolation'>; options: Parameters<typeof personalMcpExplicitlyOff>[0]; argv: readonly string[];
}, _optional: Record<string, never> = {}): void {
  const claim = def.mcpIsolation;
  if (typeof claim !== 'object' || !personalMcpExplicitlyOff(options)) return;
  if (!claim.isolatedArgs(argv)) throw new Error(`personal MCP is off but the launch arguments for "${def.id}" do not isolate MCP`);
}

export async function buildRunArgs({ input, deps }: { readonly input: {
    readonly runId: string;
    readonly def: RuntimeAgentDef;
    readonly imageDelivery: ImagePromptDelivery;
    readonly imagePaths: readonly string[] | undefined;
    readonly cliVersion?: string | undefined;
    readonly runInput: AgentBuildInput & Pick<AgentExecutorRunInput, 'subagentStartContext'>;
    readonly systemPromptOverlay: string | null | undefined;
    readonly overlayDelivery: SystemPromptOverlayDelivery;
    readonly runtimeContext: RuntimeContext | undefined;
  }; readonly deps: { readonly releaseStagedResources: () => Promise<void>; readonly failBeforeSpawn: FailBeforeSpawn; readonly subagentStart?: AgentRuntimeStrategies['subagentStart'] } }
): Promise<string[]> {
  try {
    const delivery = input.overlayDelivery;
    const options = buildAgentBuildArgsOptions({ input: input.runInput, systemPromptOverlay: input.systemPromptOverlay });
    if (input.cliVersion) options.cliVersion = input.cliVersion;
    await addSubagentStartSettings({ def: input.def, runInput: input.runInput, options, subagentStart: deps.subagentStart });
    const args = input.def.buildArgs(
      { prompt: delivery.prompt, imagePaths: [...(input.imagePaths ?? [])] }, {
        ...(input.imageDelivery.extraAllowedDirs === undefined ? {} : { extraAllowedDirs: [...input.imageDelivery.extraAllowedDirs] }),
        options,
        ...(input.runtimeContext === undefined ? {} : { runtimeContext: input.runtimeContext }),
      },
    );
    // Native argv flags/config overrides must be accepted after buildArgs' arguments (including
    // the resume session id). Env overrides are applied later when the spawn env is finalized.
    const argv = [...args, ...delivery.extraArgs];
    assertPerRunMcpIsolation({ def: input.def, options, argv });
    return argv;
  } catch (err) {
    await deps.releaseStagedResources();
    return deps.failBeforeSpawn(
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', cause: err, message: `AgentExecutor: could not build launch arguments for agent "${input.def.id}": ${errorMessageOf({ error: err })}` },
    );
  }
}

/** Stage the overlay for runtimes that accept instructions as a file path. */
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
      { runId: input.runId, code: 'AGENT_SPAWN_FAILED', cause: err, message: `AgentExecutor: could not stage a system-prompt overlay file for agent "${input.def.id}": ${errorMessageOf({ error: err })}` },
    );
  }
}

/** A fresh, randomly named directory under `os.tmpdir()`: the real staging location. */
function defaultMkdtempInTmpdir(prefix: string): Promise<string> {
  return createLaunchTempDirectory({ prefix: join(tmpdir(), prefix) });
}

/** Only include declared capability restrictions; absence has a distinct downstream contract. */
function nativeCapabilityInput({ input }: { input: AgentExecutorRunInput }, _options = {}) {
  return input.nativeCapabilities !== undefined ? { nativeCapabilities: input.nativeCapabilities } : {};
}

/** Paths are available only after staging; retain the strategy gate for instructions files. */
function stagedChildEnvOptions({ def, mcpHome, preparedRunHome, preparedConfigDir, preparedSystemPromptOverlayFile, systemPromptEnvOverrides, envContent, instructionsDocument }: {
  def: RuntimeAgentDef; envContent: AgentRuntimeStrategies['envContent']; instructionsDocument: AgentRuntimeStrategies['instructionsDocument']; mcpHome: AgentRuntimeStrategies['mcpHome']; preparedRunHome: PreparedRunHome | null; preparedConfigDir: StagedConfigDir | null;
  preparedSystemPromptOverlayFile: PreparedSystemPromptOverlayFile | null; systemPromptEnvOverrides: Readonly<Record<string, string>>;
}, _options = {}) {
  return {
    ...(preparedRunHome === null || mcpHome === undefined ? {} : { stagedHome: { dir: preparedRunHome.path, withStagedHome: mcpHome.withStagedHome } }),
    systemPromptEnvOverrides,
    ...(preparedSystemPromptOverlayFile && def.systemPromptDelivery?.strategy === 'config-instructions-file'
      ? { stagedInstructionsFile: { varName: def.systemPromptDelivery.varName, path: preparedSystemPromptOverlayFile.path } }
      : {}),
    ...(preparedConfigDir === null ? {} : { stagedConfigDir: preparedConfigDir }),
    ...(envContent === undefined ? {} : { envContent }),
    ...(instructionsDocument === undefined ? {} : { instructionsDocument }),
  };
}

/** A runtime with a staged home can receive its HTTP MCP endpoint there. */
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

/** Stage independent isolation files after the MCP home, before computing the child environment. */
async function stageIsolatedLaunchConfiguration({ scope, prepared }: { scope: ExecutorScope; prepared: PreparedLaunch }, _optional: NoOptions = {}): Promise<void> {
  const { admitted: { input, def, overlay: { systemPromptOverlay } }, resources, lock: { releaseStagedResources } } = prepared;
  resources.preparedConfigDir = await prepareStagedConfigDirIfNeeded({ input: { runId: input.runId, def, configDir: scope.agentRuntime.strategies.for({ def }).configDir }, deps: {
      enabled: scope.configDirIsolationEnabled,
      isolationSeams: scope.configDirIsolation,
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

/** Give the local-full filesystem policy the config paths it must protect. */
function withLocalFullConfigPaths({ runtimeContext, resources, sourceConfigDir, configDir, spawnEnv }: {
  runtimeContext: RuntimeContext | undefined;
  resources: Pick<PreparedLaunch['resources'], 'preparedConfigDir'>;
  sourceConfigDir: string | undefined;
  configDir: { readonly envKey: string } | undefined;
  spawnEnv: Readonly<Record<string, string | undefined>>;
}, _optional: NoOptions = {}): RuntimeContext {
  const stagedConfigDir = resources.preparedConfigDir?.path ?? (configDir && spawnEnv[configDir.envKey]);
  return {
    ...runtimeContext,
    ...(stagedConfigDir ? { stagedConfigDir } : {}),
    ...(sourceConfigDir ? { sourceConfigDir } : {}),
  };
}

export async function stageLaunchConfiguration({ scope, prepared }: { scope: ExecutorScope; prepared: PreparedLaunch }, _optional: NoOptions = {}) {
  const { admitted: { input, def, imageDelivery, spawnEnv, overlay: { systemPromptOverlay, overlayDelivery } }, resources, mcpBridge, runtimeContext, lock: { releaseStagedResources } } = prepared;

  // Guarded, like every other step between staging and spawn: a `runtimeLock` def's `buildArgs` is
  // guarded precisely *because* it performs real filesystem writes (such as persisting a model choice), so EACCES on a read-only home, ENOSPC, or a malformed
  // existing settings file all reach here as a throw. Unguarded, that escaped `run()` as a bare
  // `Error` — breaking this driver's "never a bare throw, always an `AgentExecutorError`" contract
  // — and left the run `'running'` forever while still holding the process-global mutex and both
  // staged files, so no later run of that def could ever acquire the lock either.
  // Staged before buildArgs so the filesystem policy can deny the per-run config dir (it may hold a
  // copied credential) and a relocated host config dir; neither staging step reads the built argv.
  // Only the 'local-full' policy consumes the staged/source config dirs, so only that level stages
  // early and widens the context; a restricted run keeps its original order and exact context.
  const localFull = input.filesystemAccess === 'local-full';
  if (localFull) await stageIsolatedLaunchConfiguration({ scope, prepared });
  const configDir = scope.agentRuntime.strategies.for({ def }).configDir;
  const sourceConfigDir = configDir && scope.hostEnv[configDir.envKey]?.trim();
  const policyRuntimeContext = localFull
    ? withLocalFullConfigPaths({ runtimeContext, resources, sourceConfigDir, configDir, spawnEnv })
    : runtimeContext;
  const baseArgs = await buildRunArgs({ input: { runId: input.runId, def, imageDelivery, imagePaths: input.imagePaths, runInput: input, cliVersion: prepared.admitted.launch.cliVersion, systemPromptOverlay, overlayDelivery, runtimeContext: policyRuntimeContext }, deps: { releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn, subagentStart: scope.agentRuntime.strategies.for({ def }).subagentStart } });

  // Write a bridge file before spawn so the path already passed to buildArgs exists.
  // If personal MCP already supplied the argv path, skip the project-local write entirely.
  resources.writtenMcpJsonPath = await writeMcpJsonIfNeeded({ input: { runId: input.runId, cwd: input.cwd, nativeToolAccess: input.nativeToolAccess, ...nativeCapabilityInput({ input }, {}), def, mcpBridge: resources.preparedPersonalMcp ? null : mcpBridge }, deps: { mcpJsonInjection: scope.options.mcpJsonInjection, releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn, ...mcpDeliveryDep({ agentRuntime: scope.agentRuntime, def }) } }
  );

  // App-owned state also needs a home without a bridge. Staging reads the host env even in CLI
  // parity, since the filtered spawn env can omit the native login location.
  const { mcpHome } = scope.agentRuntime.strategies.for({ def });
  resources.preparedRunHome = await prepareRunHomeIfNeeded({ input: { runId: input.runId, nativeToolAccess: input.nativeToolAccess, resumeSessionId: input.resumeSessionId, ...nativeCapabilityInput({ input }, {}), def, mcpBridge, ...homeHttpMcpInput({ mcpHome, preparedHttpMcp: resources.preparedHttpMcp }) }, deps: { mcpHome, mcpJsonInjection: scope.options.mcpJsonInjection, hostEnv: scope.hostEnv, releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn } },
    { ...(input.cliParity ? { cliParityEnv: spawnEnv } : {}), startupTrace: scope.startupTrace, isolateCli: input.cliIsolation === 'app' });
  if (!localFull) await stageIsolatedLaunchConfiguration({ scope, prepared });
  // Wait for home staging before merging the environment because the directory path is generated.
  const boundStrategies = scope.agentRuntime.strategies.for({ def });
  const httpSpawnEnv = httpMcpSpawnEnv({ spawnEnv, preparedHttpMcp: resources.preparedHttpMcp, envVar: boundStrategies.mcpDelivery?.envContentVar, httpMcpEnv: boundStrategies.httpMcpEnv });
  const childEnv = computeChildEnv({ spawnEnv: httpSpawnEnv, mcpBridge }, stagedChildEnvOptions({
    def, mcpHome, preparedRunHome: resources.preparedRunHome, preparedConfigDir: resources.preparedConfigDir, preparedSystemPromptOverlayFile: resources.preparedSystemPromptOverlayFile, systemPromptEnvOverrides: overlayDelivery.envOverrides, envContent: boundStrategies.envContent, instructionsDocument: boundStrategies.instructionsDocument,
  }, {}));

  return { baseArgs, ...await withPersonalApproval({ scope, input, def, env: childEnv }) };
}

/** The spawn env with any ask rules for the person's own servers, and those servers. */
async function withPersonalApproval(launch: Parameters<typeof personalApprovalFor>[0]) {
  const personal = await personalApprovalFor(launch);
  return { childEnv: personal?.env ?? launch.env, personalServers: personal?.servers };
}

/** The CLI's own ask rules, when this run can put a card in front of a call over ACP. */
async function personalApprovalFor({ scope, input, def, env }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef; env: NodeJS.ProcessEnv }) {
  if (!scope.options.personalToolApproval) return;
  const { personalApproval } = scope.agentRuntime.strategies.for({ def });
  if (!personalApproval) return;
  // Isolated runs load none of the person's servers.
  if (personalMcpExplicitlyOff(input) || input.cliIsolation === 'app') return;
  if (def.streamFormat !== 'acp-json-rpc' && !mayStartLive(scope, input, def)) return;
  return personalApproval({ env, cwd: input.cwd, hostServerName: JINI_MCP_SERVER_KEY });
}

export async function prepareLaunchInvocation({ scope, prepared, baseArgs, childEnv, personalServers }: { scope: ExecutorScope; prepared: PreparedLaunch; baseArgs: string[]; childEnv: NodeJS.ProcessEnv; personalServers?: StagedLaunch['personalServers'] }, _optional: NoOptions = {}): Promise<StagedLaunch> {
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

  const policy = verifiedOfferPolicy(def.id);
  const launchArgs = policy ? [...args, ...policy.diagnosticArgs] : args;
  const invocation = await prepareRunCommand({ command: launch.launchPath, args: launchArgs, env: childEnv, runId: input.runId }, {
    createInvocation: scope.createCommandInvocation, release: releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn,
  });
  // The selection is reported only once the candidate and the final invocation are validated, and
  // before spawn; a refusal releases staging and fails here, so no process ever starts.
  await confirmArgvPromptSelection({ runId: input.runId, def, variants: input.argvPromptVariants, selectedId, releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn });

  return { prepared, childEnv, invocation, cli: { command: launch.launchPath, args }, personalServers };
}

async function reportUnsupportedFolders(scope: ExecutorScope, input: MutableRunInput): Promise<void> {
  input.filesystemNotice = input.readOnlyExtraDirs?.length
    ? 'This engine cannot enforce read-only folder access. No extra folders were granted. Its files and shell are not folder-limited.'
    : 'files and shell are not folder-limited for this agent';
  if (input.readOnlyExtraDirs?.length) await scope.lifecycle.emit({ runId: input.runId,
    input: { event: 'agent', data: { type: 'status', label: input.filesystemNotice } } });
  scope.logger.warn({ message: input.filesystemNotice });
}
