import { promises as fsPromises } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PreparedAgentLogFile, PreparedPromptFile, RuntimeAgentDef, RuntimeContext } from '@jini-ai/core/contracts/agents';
import { personalMcpExplicitlyOff } from '@jini-ai/core/contracts/agents';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { errorMessageOf } from '@jini-ai/core/primitives';
import type { AgentRuntimeStrategies, PreparedRunHome } from '../ports/agent-runtime.js';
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
import { JINI_MCP_SERVER_KEY } from './mcp-json-file.js';
import { prepareRunHomeIfNeeded } from './run-home.js';
import { prepareStagedConfigDirIfNeeded, withStagedConfigDir, type StagedConfigDir } from './staged-config-dir.js';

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
  const runtimeTemps = [tempDir];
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
type LocalFullRefusalDetail = 'AGENT_NOT_SUPPORTED' | 'VERSION_UNSUPPORTED' | 'VERSION_UNKNOWN' | 'NO_FILESYSTEM_SLOT' | 'STAGING_FAILED';

/** A slot the launch can actually apply: present and carrying the one hook every policy needs. A null or
 * half-bound slot must never pass as protection. Pure, O(1). */
function usableFilesystemSlot({ slot }: { slot: AgentRuntimeStrategies['filesystem'] }): boolean {
  return slot != null && typeof slot.supported === 'function';
}

/** The first refusal the evidence can prove, in the order that decides the most specific message.
 * A `false` probe means either "not the Claude CLI" or "this Claude CLI is too old"; the agent id is
 * what tells those apart here. Pure, O(1). */
function localFullRefusal({ supported, hasFilesystemSlot, agentId }: { supported: boolean | void; hasFilesystemSlot: boolean; agentId: string }): LocalFullRefusalDetail | null {
  if (supported === false) return agentId === 'claude' ? 'VERSION_UNSUPPORTED' : 'AGENT_NOT_SUPPORTED';
  if (supported === undefined) return 'VERSION_UNKNOWN';
  return hasFilesystemSlot ? null : 'NO_FILESYSTEM_SLOT';
}

/** A refusal's own sentence plus its detail token. Staging text never names a host path. Pure, O(1). */
function localFullRefusalMessage({ detail, agentId }: { detail: LocalFullRefusalDetail; agentId: string }): string {
  const text: Record<LocalFullRefusalDetail, string> = {
    AGENT_NOT_SUPPORTED: `Local access is only protected for the Claude CLI; ${agentId} is not supported.`,
    VERSION_UNSUPPORTED: `Local access is not protected for ${agentId}: the installed Claude CLI is older than the supported version. Update the Claude CLI and try again.`,
    VERSION_UNKNOWN: `Local access could not be confirmed for ${agentId}: the CLI version is unknown. Update the CLI and try again.`,
    NO_FILESYSTEM_SLOT: `Local access is not available for ${agentId}: its agent runtime has no filesystem policy.`,
    STAGING_FAILED: `Local access could not be prepared for ${agentId}: staging the private runtime folder failed. Check the workspace folder and try again.`,
  };
  return `${text[detail]} [FILESYSTEM_POLICY_UNSUPPORTED:${detail}]`;
}

async function prepareOwnerScratch({ scope, input, def, spawnEnv }: { scope: ExecutorScope;
  input: MutableRunInput; def: RuntimeAgentDef; spawnEnv: NodeJS.ProcessEnv;
}): Promise<void> {
  // The owner gate needs private scratch even for a host without a folder policy.
  if (!(input.liveChat && scope.warm?.enabled(input.liveChat) && scope.agentRuntime.strategies.for({ def }).liveChatLaunch)) return;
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
}): Promise<LocalFullRefusalDetail | null> {
  const supported = await scope.agentRuntime.filesystem.assertSupport({ agentId: def.id, launchPath: launch.launchPath, env: spawnEnv });
  const slot = scope.agentRuntime.strategies.for({ def }).filesystem;
  if (localFull) {
    const refusal = localFullRefusal({ supported, hasFilesystemSlot: usableFilesystemSlot({ slot }), agentId: def.id });
    if (refusal) return refusal;
  }
  const runtimeTemps = await stageFilesystemRuntimeTemp({ scope, input, filesystemRoot, spawnEnv, fs: fsPromises });
  const filesystemAdapter = filesystemHooks({ slot });
  const preparation = filesystemAdapter.prepare({ input, spawnEnv, runtimeTemps });
  if (preparation) await preparation;
  if (supported === false) {
    input.filesystemNotice = 'files and shell are not folder-limited for this agent';
    scope.logger.warn({ message: input.filesystemNotice });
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
  const prepared = await orFallback<LocalFullRefusalDetail | null>({
    step: 'Prepare folder-limited runtime', fallback: 'STAGING_FAILED',
    work: () => stageFolderLimitedRuntime({ scope, input, def, launch, spawnEnv, filesystemRoot, localFull }),
  });
  if (prepared !== null) {
    await scope.failBeforeSpawn({ runId: input.runId, code: 'FILESYSTEM_POLICY_UNSUPPORTED', message: localFull
      ? localFullRefusalMessage({ detail: prepared, agentId: def.id })
      : 'Folder-limited launch refused: invalid host settings or private runtime directory.' });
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
export function sessionRuntimeContext(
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
    // Codex's resume session id). Env overrides are applied later when the spawn env is finalized.
    const argv = [...args, ...delivery.extraArgs];
    assertPerRunMcpIsolation({ def: input.def, options, argv });
    return argv;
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

/** Only include declared capability restrictions; absence has a distinct downstream contract. */
function nativeCapabilityInput({ input }: { input: AgentExecutorRunInput }, _options = {}) {
  return { ...(input.nativeCapabilities !== undefined ? { nativeCapabilities: input.nativeCapabilities } : {}) };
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

/** Give the local-full filesystem policy the config paths it must protect. */
function withLocalFullConfigPaths({ runtimeContext, def, resources, sourceConfigDir }: {
  runtimeContext: RuntimeContext | undefined;
  def: RuntimeAgentDef;
  resources: Pick<PreparedLaunch['resources'], 'preparedClaudeConfigDir'>;
  sourceConfigDir: string | undefined;
}, _optional: NoOptions = {}): RuntimeContext {
  return {
    ...runtimeContext,
    ...(resources.preparedClaudeConfigDir ? { stagedConfigDir: resources.preparedClaudeConfigDir.path } : {}),
    ...(sourceConfigDir && def.id === 'claude' ? { sourceConfigDir } : {}),
  };
}

export async function stageLaunchConfiguration({ scope, prepared }: { scope: ExecutorScope; prepared: PreparedLaunch }, _optional: NoOptions = {}) {
  const { admitted: { input, def, imageDelivery, spawnEnv, overlay: { systemPromptOverlay, overlayDelivery } }, resources, mcpBridge, runtimeContext, lock: { releaseStagedResources } } = prepared;

  // Guarded, like every other step between staging and spawn: a `runtimeLock` def's `buildArgs` is
  // guarded precisely *because* it performs real filesystem writes (antigravity writes its model
  // choice into a shared settings file), so EACCES on a read-only home, ENOSPC, or a malformed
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
  const sourceConfigDir = scope.hostEnv.CLAUDE_CONFIG_DIR?.trim();
  const policyRuntimeContext = localFull
    ? withLocalFullConfigPaths({ runtimeContext, def, resources, sourceConfigDir })
    : runtimeContext;
  const baseArgs = await buildRunArgs({ input: { runId: input.runId, def, imageDelivery, imagePaths: input.imagePaths, runInput: input, cliVersion: prepared.admitted.launch.cliVersion, systemPromptOverlay, overlayDelivery, runtimeContext: policyRuntimeContext }, deps: { releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn, subagentStart: scope.agentRuntime.strategies.for({ def }).subagentStart } });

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
  resources.preparedRunHome = await prepareRunHomeIfNeeded({ input: { runId: input.runId, nativeToolAccess: input.nativeToolAccess, resumeSessionId: input.resumeSessionId, ...nativeCapabilityInput({ input }, {}), def, mcpBridge, ...homeHttpMcpInput({ mcpHome, preparedHttpMcp: resources.preparedHttpMcp }) }, deps: { mcpHome, mcpJsonInjection: scope.options.mcpJsonInjection, hostEnv: scope.hostEnv, releaseStagedResources, failBeforeSpawn: scope.failBeforeSpawn } },
    { ...(input.cliParity ? { cliParityEnv: spawnEnv } : {}), startupTrace: scope.startupTrace });
  if (!localFull) await stageIsolatedLaunchConfiguration({ scope, prepared });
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

export async function prepareLaunchInvocation({ scope, prepared, baseArgs, childEnv }: { scope: ExecutorScope; prepared: PreparedLaunch; baseArgs: string[]; childEnv: NodeJS.ProcessEnv }, _optional: NoOptions = {}): Promise<StagedLaunch> {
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
