import { inventoryAgent } from './detection-inventory.js';
import { rememberLiveModels } from './models.js';
import { noopAmrProfileResolver, type AmrProfileResolver } from './amr-profile-resolver.js';
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { statSync } from 'node:fs';
import { isAgentExecutableFile, userToolchainBinDirs } from './executables.js';
import { createAgentRuntimeState, defaultRuntimeState, policyDetectionStates, type AgentRuntimeState } from './runtime-state.js';
import { getRuntimeModelDiscoveryDeps } from './model-discovery-adapters.js';
/** Probe registered agents and publish availability plus scoped model catalogs. */
import { execAgentFile } from './invocation.js';
import { modelDiscoveryForDef } from './model-discovery-native.js';
import { offlineSnapshot } from './model-discovery.js';
import type {
  ModelDiscoveryContext,
  ModelDiscoveryDeps,
  ModelCatalogSnapshot,
  DefaultModelResolution,
  RuntimeAgentDef,
  RuntimeCapabilityMap,
  RuntimeModelSource,
  RuntimeModelOption,
  RuntimeReasoningOption,
} from '@jini-ai/core/contracts/agents';
import { installMetaForAgent } from './metadata.js';
import { AGENT_DEFS } from './registry.js';
import { applyAgentLaunchEnv, resolveAgentLaunch } from './launch.js';
import { spawnEnvForAgent } from './env.js';
import { probeAgentAuthStatus, type AgentAuthProbeResult, type AuthOnlyDiscoveryOptions } from './auth.js';
import { buildAuthDiagnostic, buildExecutableDiagnostic, buildNotInvocableDiagnostic, type NotInvocableCause } from './diagnostics.js';
import type {
  DetectedAgent,
} from './types.js';
import type { AgentDiagnostic } from '@jini-ai/protocol';
import { omitKeys } from '@jini-ai/core/records';
import { completedDetections, DiscoveryProbeDenied, observeDetection, runDiscoveryStage, type DiscoveryStage, type NativeDiscoveryPolicy } from './discovery-policy.js';
export type { AuthOnlyDiscoveryOptions } from './auth.js';
export type { DiscoveryProcessEvent, DiscoveryStage, NativeDiscoveryPolicy } from './discovery-policy.js';

type FetchedRuntimeModels = {
  models: RuntimeModelOption[];
  source: RuntimeModelSource;
  catalog: ModelCatalogSnapshot;
  defaultModelResolution: DefaultModelResolution;
};

/** Options every internal detection step receives: `detectAgents` always resolves state, env and deps. */
type DetectionOptions = AgentDetectionModelOptions & { signal?: AbortSignal | undefined; state: AgentRuntimeState; env: NodeJS.ProcessEnv; deps: ModelDiscoveryDeps };

async function fetchModels(
  { def, resolvedBin, env, deps }: { def: RuntimeAgentDef; resolvedBin: string; env: NodeJS.ProcessEnv; deps: ModelDiscoveryDeps },
  { context, version, force, signal }: { context?: ModelDiscoveryContext | undefined; version?: string | null | undefined; force?: boolean | undefined; signal?: AbortSignal | undefined } = {},
): Promise<FetchedRuntimeModels> {
  const scope = context ?? { executable: resolvedBin, env, cwd: process.cwd(), ...(version !== undefined ? { version } : {}) };
  const options = { deps, ...(force ? { force: true } : {}), ...(signal && { signal }) };
  const discovery = modelDiscoveryForDef(def);
  const catalog = await discovery.discoverModels({ context: scope }, options);
  const defaultModelResolution = await discovery.resolveDefaultModel({ context: scope, catalog }, options);
  // Models lists can exceed 1MB (e.g. opencode's OpenRouter catalog); the shared process port
  // retains the existing 8MB bound. Empty/unusable metadata falls back with explicit provenance,
  // so a failed CLI never silently empties the picker or labels packaged hints as live.
  return { models: catalog.models, source: catalog.freshness === 'fresh' ? 'live' : 'fallback', catalog, defaultModelResolution };
}

type VersionProbeOutcome = { kind: 'not-invocable'; cause: NotInvocableCause } | { kind: 'spawned'; version: string | null };

/**
 * Run the agent's `--version` probe and classify the result. The probe
 * has two distinct failure modes the catch arm has to discriminate:
 *
 *   - **Not invocable.** The OS rejected the spawn outright, OR the
 *     wrapper script spawned but its underlying interpreter / target
 *     failed. We split permission failures (EACCES / exit 126) from
 *     missing-target failures (ENOENT / ENOTDIR / exit 127) so a settings
 *     UI can offer permission-specific copy instead of treating every
 *     failure as a broken shim. We still mark the agent unavailable so
 *     the UI does not advertise a ghost entry.
 *
 *   - **Spawned but `--version` was unhappy.** The binary itself ran
 *     (any other rejection: timeout, generic non-zero exit, stderr
 *     noise) so the CLI is invocable; we just can't read a version
 *     string. Adapters whose `--version` flag is unsupported land
 *     here and must keep working with `version: null`.
 *
 * `child_process.execFile` reports OS-level rejections with a string
 * `err.code` (`'ENOENT'`, `'EACCES'`, `'ENOTDIR'`) and non-zero exit codes
 * with a *numeric* `err.code` equal to the exit status, so the two arms
 * below are unambiguous.
 */
async function probeVersionAtPath(def: RuntimeAgentDef, resolved: string, env: NodeJS.ProcessEnv): Promise<VersionProbeOutcome> {
  try {
    const { stdout } = await execAgentFile({ command: resolved, args: def.versionArgs }, { options: {
      env,
      timeout: def.versionProbeTimeoutMs ?? 3000,
    } });
    // `String.split()` on a non-empty string always returns at least one
    // element, so `[0]` is never `undefined` here — the assertion just
    // satisfies `noUncheckedIndexedAccess`.
    const version = String(stdout).trim().split('\n')[0]!;
    return { kind: 'spawned', version };
  } catch (err) {
    if (err instanceof DiscoveryProbeDenied) throw err;
    const cause = notInvocableCause((err as NodeJS.ErrnoException)?.code);
    return cause ? { kind: 'not-invocable', cause } : { kind: 'spawned', version: null };
  }
}

/** Classify a spawn rejection's `code`: OS-level string codes and wrapper exit statuses 126/127 mean not invocable. */
function notInvocableCause(code: unknown): NotInvocableCause | undefined {
  switch (code) {
    case 'EACCES':
    case 126:
      return 'not-executable';
    case 'ENOENT':
    case 'ENOTDIR':
    case 127:
      return 'missing-target';
    default:
      return undefined;
  }
}

function unavailableModels(def: RuntimeAgentDef): FetchedRuntimeModels {
  // `fallbackModels` is a required field on `RuntimeAgentDef`, never
  // `undefined` for a well-typed def.
  const catalog = offlineSnapshot({ fingerprint: '', now: Date.now(), fallback: def.fallbackModels });
  return { models: catalog.models, source: 'fallback', catalog, defaultModelResolution: { status: 'unresolved', reason: 'Agent executable is unavailable.' } };
}

function unavailableAgent({ def, diagnostic }: { def: RuntimeAgentDef; diagnostic?: AgentDiagnostic }): DetectedAgent {
  const fallback = unavailableModels(def);
  return {
    ...stripFns(def),
    models: fallback.models,
    modelCatalog: fallback.catalog,
    defaultModelResolution: fallback.defaultModelResolution,
    modelsSource: 'fallback',
    available: false,
    ...(diagnostic ? { diagnostics: [diagnostic] } : {}),
    ...installMetaForAgent({ agentId: def.id }),
  };
}

/** Failed probes disable declared flags, including gates whose unknown value allows native delivery. */
function deniedCapabilities(flags: Readonly<Record<string, string>>): RuntimeCapabilityMap {
  return Object.fromEntries(Object.values(flags).map(key => [key, false]));
}

/** Runs the def's `--help` probe and maps each advertised flag to its capability key; throws on a failed probe. */
async function readCapabilities(
  { helpArgs, capabilityFlags, launchPath, env }: { helpArgs: readonly string[]; capabilityFlags: Readonly<Record<string, string>>; launchPath: string; env: NodeJS.ProcessEnv },
  _optional: Record<string, never> = {},
): Promise<RuntimeCapabilityMap> {
  const { stdout } = await execAgentFile({ command: launchPath, args: [...helpArgs] }, { options: { env, timeout: 5000, maxBuffer: 4 * 1024 * 1024 } });
  const caps: RuntimeCapabilityMap = {};
  for (const [flag, key] of Object.entries(capabilityFlags)) {
    caps[key] = String(stdout).includes(flag);
  }
  return caps;
}

/**
 * Makes sure `agentCapabilities` holds this def's `--help`-probed flags before its `buildArgs` runs.
 *
 * Why this exists: `agentCapabilities` used to be filled ONLY by {@link detectAgents}. A host whose
 * run process never calls `detectAgents` (it lists agents with its own lighter probe, or not at
 * all) left the map empty for every run, so every probe-gated flag stayed off for good — for
 * `claude` that meant no `--include-partial-messages` (no streamed text) and no `--effort`, even on
 * a CLI that supports both. The run path calls this with the exact launch path and env it is about
 * to spawn, so the gate reflects the binary that actually runs.
 *
 * A no-op when the def declares no probe or the map already has an entry (a `detectAgents` result
 * wins). Probes once per def id + launch path for the life of the process. A failed probe records
 * declared flags as false so the overlay can fall back, and is not retried on every run.
 *
 * @param def - The def about to be spawned.
 * @param launchPath - The resolved executable the run will spawn.
 * @param env - The env the run will spawn with.
 * @complexity O(1) after the first call per def + path; the first call costs one `--help` spawn (5 s cap).
 */
export function ensureAgentCapabilities(
  { def, launchPath, env }: { def: RuntimeAgentDef; launchPath: string; env: NodeJS.ProcessEnv },
  { state = defaultRuntimeState, probe = readCapabilities }: {
    state?: AgentRuntimeState;
    probe?: (required: { helpArgs: readonly string[]; capabilityFlags: Readonly<Record<string, string>>; launchPath: string; env: NodeJS.ProcessEnv }, optional: Record<string, never>) => Promise<RuntimeCapabilityMap>;
  } = {},
): Promise<void> {
  const agentCapabilities = state.capabilities;
  const capabilityProbes = state.capabilityProbes;
  const { helpArgs, capabilityFlags } = def;
  if (!helpArgs || !capabilityFlags || agentCapabilities.has(def.id)) return Promise.resolve();
  const key = `${def.id}\u0000${launchPath}`;
  const existing = capabilityProbes.get(key);
  if (existing) return existing;
  const pending = probe({ helpArgs, capabilityFlags, launchPath, env }, {}).then(
    (caps) => {
      if (!agentCapabilities.has(def.id)) agentCapabilities.set(def.id, caps);
    },
    () => {
      if (!agentCapabilities.has(def.id)) agentCapabilities.set(def.id, deniedCapabilities(capabilityFlags));
    },
  );
  capabilityProbes.set(key, pending);
  return pending;
}

/**
 * The effort-level override a live model catalog earns, if any.
 *
 * `stripFns` already carries the def's static `reasoningOptions` through, so this returns a spread
 * fragment that REPLACES it only when the def declares `deriveReasoningOptions` AND that hook found
 * real per-model levels in the fetched list. Every other case — no hook, an older CLI whose catalog
 * carries no levels, a fallback list — returns `{}` and leaves the static declaration untouched, so
 * this can only add accuracy and never empties a picker's effort choices.
 *
 * @param models - The models `fetchModels` actually surfaced (live or fallback).
 * @complexity O(1) here; the hook's own cost is documented on `deriveReasoningOptions`.
 */
function derivedReasoningOverride(
  def: RuntimeAgentDef,
  models: RuntimeModelOption[],
): { reasoningOptions?: RuntimeReasoningOption[] } {
  const derived = def.deriveReasoningOptions?.({ models: models });
  return derived && derived.length > 0 ? { reasoningOptions: derived } : {};
}

/** The env every probe of one def spawns with — the same env a real run would see. */
function probeEnvForLaunch(
  { def, configuredEnv, launch, state, env }: { def: RuntimeAgentDef; configuredEnv: Record<string, string>; launch: ReturnType<typeof resolveAgentLaunch>; state: AgentRuntimeState; env: NodeJS.ProcessEnv },
): NodeJS.ProcessEnv {
  return applyAgentLaunchEnv({ env: spawnEnvForAgent({ agentId: def.id, baseEnv: { ...env, ...(def.env || {}) } }, { configuredEnv: configuredEnv, hooks: {} }), launch: launch }, { appendPathDirs: userToolchainBinDirs({}, { state, env }) }
  );
}

/** Result of {@link probeAgentModels}: the models to surface and where they came from. */
export type ProbedAgentModels = {
  models: RuntimeModelOption[];
  source: RuntimeModelSource;
  catalog?: ModelCatalogSnapshot;
  defaultModelResolution?: DefaultModelResolution;
};

/**
 * The model half of {@link detectAgents} for ONE def, without the `--version`/`--help`/auth probes:
 * resolves the launch path, builds the same probe env, and queries model discovery
 * and returns the scoped catalog used by `detectAgents`.
 *
 * For hosts that do their own cheaper availability check but still want the live model catalog —
 * without this, such a host can only ever show `fallbackModels`.
 *
 * @returns `source: 'live'` when the CLI supplied a list; otherwise the def's `fallbackModels` with
 * `source: 'fallback'` (including when the binary is not found). Never rejects.
 * @complexity One bounded catalog listing, with an optional bounded probe for effective provider configuration.
 */
export async function probeAgentModels({ def }: { def: RuntimeAgentDef }, { configuredEnv = {}, amrProfileResolver = noopAmrProfileResolver, context, version, deps, force = false, state = defaultRuntimeState, env = process.env }: { state?: AgentRuntimeState; env?: NodeJS.ProcessEnv; configuredEnv?: Record<string, string>; amrProfileResolver?: AmrProfileResolver; context?: ModelDiscoveryContext; version?: string | null; deps?: ModelDiscoveryDeps; force?: boolean } = {}
): Promise<ProbedAgentModels> {
  return probeModels({ def, configuredEnv, amrProfileResolver, state, env }, { context, version, deps, force });
}

async function probeModels(
  { def, configuredEnv, amrProfileResolver, state, env }: { def: RuntimeAgentDef; configuredEnv: Record<string, string>; amrProfileResolver: AmrProfileResolver; state: AgentRuntimeState; env: NodeJS.ProcessEnv },
  { context, version, deps, force }: { context?: ModelDiscoveryContext | undefined; version?: string | null | undefined; deps?: ModelDiscoveryDeps | undefined; force?: boolean | undefined },
): Promise<FetchedRuntimeModels> {
  try {
    const launch = resolveAgentLaunch({ def: def }, { configuredEnv: configuredEnv, state, env });
    if (!launch.launchPath) return unavailableModels(def);
    const probeEnv = probeEnvForLaunch({ def, configuredEnv, launch, state, env });
    const fetched = await fetchModels({ def, resolvedBin: launch.launchPath, env: probeEnv, deps: deps ?? getRuntimeModelDiscoveryDeps({ state }) }, { context, version, force });
    rememberDetectedModelList({ def, configuredEnv, models: fetched.models, amrProfileResolver }, { state, env });
    return fetched;
  } catch {
    return unavailableModels(def);
  }
}

async function probe(
  def: RuntimeAgentDef,
  configuredEnv: Record<string, string>,
  options: DetectionOptions,
): Promise<DetectedAgent> {
  // Detection must probe the exact path the runtime will spawn, not just
  // the PATH-visible shim. This is load-bearing under nvm/fnm/mise: the
  // discovered entry is often a `#!/usr/bin/env node` wrapper that is not
  // invocable from a GUI-launched app's stripped PATH, while the launch
  // resolver can still upgrade it to a packaged native binary. If
  // detection probes the shim but chat/run spawns the native binary, the
  // UI incorrectly reports "not installed" until the user pins the bin
  // override by hand even though the real launch path is healthy.
  const { state, env, context, discoveryPolicy } = options;
  // An explicitly scoped scan uses the host's exact executable, environment and cwd at every stage.
  if (discoveryPolicy && context) return probeScopedLaunch(def, context, options);
  const launch = resolveAgentLaunch({ def }, { configuredEnv, state, env });
  if (!launch.selectedPath || !launch.launchPath) {
    return unavailableAgent({ def, diagnostic: buildExecutableDiagnostic({ def }, { configuredEnv, state, env }) });
  }
  const probeEnv = probeEnvForLaunch({ def, configuredEnv, launch, state, env });
  const { launchPath, selectedPath } = launch;
  return probeResolved({ def, launchPath, selectedPath, probeEnv,
    notInvocable: cause => buildNotInvocableDiagnostic({ def, launch, cause }) }, options);
}

function probeScopedLaunch(def: RuntimeAgentDef, context: ModelDiscoveryContext, options: DetectionOptions) {
  // Relative paths would reintroduce host defaults and PATH search into an explicitly scoped scan.
  if (!isAbsolute(context.executable) || !isAbsolute(context.cwd)) return unavailableAgent({ def });
  // Explicit paths normally get an OS check at version spawn. Auth-only may never spawn.
  if (options.authOnly && !isAgentExecutableFile(context.executable, { env: context.env })) return unavailableAgent({ def });
  return probeResolved({ def, launchPath: context.executable, selectedPath: context.executable, probeEnv: context.env,
    notInvocable: () => undefined }, options);
}

async function probeResolved({ def, launchPath, selectedPath, probeEnv, notInvocable }: {
  def: RuntimeAgentDef; launchPath: string; selectedPath: string; probeEnv: NodeJS.ProcessEnv;
  notInvocable(cause: NotInvocableCause): AgentDiagnostic | undefined;
}, options: DetectionOptions): Promise<DetectedAgent> {
  // Auth-only inventory derives availability from the resolved executable.
  if (options.authOnly) return probeAuthOnly({ def, launchPath, selectedPath, probeEnv }, options);
  const outcome = await runDiscoveryStage('version', def, options, () => probeVersionAtPath(def, launchPath, probeEnv));
  // A denied version stage has no invocability evidence.
  if (!outcome) return unavailableAgent({ def });
  recordVersion({ def, launchPath, outcome }, options.state);
  if (outcome.kind === 'not-invocable') {
    const diagnostic = notInvocable(outcome.cause);
    return unavailableAgent({ def, ...(diagnostic && { diagnostic }) });
  }
  const version = scopedVersion(def, outcome.version, options.discoveryPolicy);
  if (version === undefined) return unavailableAgent({ def });
  return probeInvocableAgent({ def, launchPath, selectedPath, probeEnv, version }, options);
}

async function probeAuthOnly(
  { def, launchPath, selectedPath, probeEnv }: { def: RuntimeAgentDef; launchPath: string; selectedPath: string; probeEnv: NodeJS.ProcessEnv },
  options: DetectionOptions,
): Promise<DetectedAgent> {
  const { argsByAgent, ...authOptions } = options.authOnly ?? {};
  const auth = await runDiscoveryStage('auth', def, options, () => probeAgentAuthStatus(
    { def, resolvedBin: launchPath, env: probeEnv },
    { ...authOptions, args: argsByAgent?.[def.id], signal: options.signal },
  )).catch(error => {
    options.signal?.throwIfAborted();
    // A classifier failure must not change the executable-presence result.
    if (error instanceof DiscoveryProbeDenied) return null;
    return { status: 'unknown' as const, message: `${def.name} authentication classification failed.` };
  });
  return availableAgent({ def, selectedPath, version: null, fetched: undefined, auth: auth ?? null });
}

function recordVersion({ def, launchPath, outcome }: { def: RuntimeAgentDef; launchPath: string; outcome: VersionProbeOutcome }, state: AgentRuntimeState) {
  // Clear stale evidence on a failed refresh. A launch without detection uses the safe fallback.
  const versionKey = `${def.id}\u0000${launchPath}`;
  if (outcome.kind === 'spawned' && outcome.version) state.cliVersions.set(versionKey, outcome.version);
  else state.cliVersions.delete(versionKey);
}

function scopedVersion(def: RuntimeAgentDef, version: string | null, policy?: NativeDiscoveryPolicy): string | null | undefined {
  if (!policy || version) return version;
  return policy.missingVersion({ def }) === 'allow-invocable' ? null : undefined;
}

/** Drop stale capability evidence (always on force) and re-probe through the shared cache. */
async function refreshCapabilities(
  { def, launchPath, probeEnv, state }: { def: RuntimeAgentDef; launchPath: string; probeEnv: NodeJS.ProcessEnv; state: AgentRuntimeState },
  { force }: { force: boolean },
): Promise<RuntimeCapabilityMap | undefined> {
  const capabilityKey = `${def.id}\u0000${launchPath}`;
  if (force || !state.capabilityProbes.has(capabilityKey)) {
    state.capabilities.delete(def.id);
    if (force) state.capabilityProbes.delete(capabilityKey);
  }
  await ensureAgentCapabilities({ def, launchPath, env: probeEnv }, { state });
  return state.capabilities.get(def.id);
}

async function probeInvocableAgent(
  { def, launchPath, selectedPath, probeEnv, version }: { def: RuntimeAgentDef; launchPath: string; selectedPath: string; probeEnv: NodeJS.ProcessEnv; version: string | null },
  options: DetectionOptions,
): Promise<DetectedAgent> {
  // The version probe must finish first (it gates availability). Cheap help/auth checks
  // precede model discovery; the shared process scheduler prevents concurrent CLI startups.
  // Capability evidence belongs to the existing ensureAgentCapabilities cache, also used by runs.
  const caps = await runDiscoveryStage('help', def, options, () =>
    refreshCapabilities({ def, launchPath, probeEnv, state: options.state }, { force: options.force === true }));
  const auth = await runDiscoveryStage('auth', def, options, () => probeAgentAuthStatus({ def, resolvedBin: launchPath, env: probeEnv }));
  const fetched = await runDiscoveryStage('models', def, options, () =>
    fetchModels({ def, resolvedBin: launchPath, env: probeEnv, deps: options.deps },
      { version, context: options.context, force: options.force, signal: options.signal }));
  if (caps) {
    options.state.capabilities.set(def.id, caps);
  }
  return availableAgent({ def, selectedPath, version, fetched, auth: auth ?? null });
}

function authFields(auth: AgentAuthProbeResult | null): Pick<DetectedAgent, 'authStatus' | 'authMessage'> {
  if (!auth) return {};
  return { authStatus: auth.status, ...(auth.message ? { authMessage: auth.message } : {}) };
}

function availableAgent(
  { def, selectedPath, version, fetched, auth }: { def: RuntimeAgentDef; selectedPath: string; version: string | null; fetched: FetchedRuntimeModels | undefined; auth: AgentAuthProbeResult | null },
): DetectedAgent {
  const authDiagnostic = auth ? buildAuthDiagnostic({ def: def, auth: auth }) : null;
  return {
    ...stripFns(def),
    ...(fetched ? {
      ...derivedReasoningOverride(def, fetched.models),
      models: fetched.models,
      modelsSource: fetched.source,
      modelCatalog: fetched.catalog,
      defaultModelResolution: fetched.defaultModelResolution,
    } : { models: [], modelsSource: 'fallback' }),
    available: true,
    path: selectedPath,
    version,
    ...authFields(auth),
    ...(authDiagnostic ? { diagnostics: [authDiagnostic] } : {}),
    ...installMetaForAgent({ agentId: def.id }),
  };
}

function stripFns(def: RuntimeAgentDef): Omit<DetectedAgent, 'models' | 'modelsSource' | 'available' | 'path' | 'version'> {
  // `deriveReasoningOptions` is dropped with the other closures, and for the same reason
  // `buildArgs` is: a registry consumer has no model list to feed it and `JSON.stringify`
  // would publish nothing where the function was. Its RESULT already shipped — `probe`
  // applies it to `reasoningOptions` before this projection runs.
  // Drop the buildArgs / listModels closures but keep declarative metadata
  // (reasoningOptions, streamFormat, name, bin, etc.). `models` is
  // populated separately by `fetchModels`, so we strip the static
  // `fallbackModels` slot here too. `helpArgs` / `capabilityFlags` /
  // `fallbackBins` / `maxPromptArgBytes` / `env` are probe-or-spawn-only
  // metadata and shouldn't bleed into an API response either.
  // `inactivityTimeoutMs` is a spawn-time hint for a chat-run watchdog and
  // is not part of a public AgentInfo contract — strip it here so the
  // runtime registry stays the only consumer. `needsAgentLogFile` /
  // `stdoutPolicy` are stripped for the same reason: they instruct whoever
  // spawns the CLI, not whoever lists agents. The stdout policy can carry a
  // closure: JSON.stringify would drop it but keep its enclosing object.
  return omitKeys({ source: def, keys: [
    'discoverModels',
    'resolveDefaultModel',
    'buildArgs',
    'listModels',
    'fetchModels',
    'deriveReasoningOptions',
    'fallbackModels',
    'fallbackModelsAssertedAt',
    'helpArgs',
    'capabilityFlags',
    'fallbackBins',
    'versionProbeTimeoutMs',
    'maxPromptArgBytes',
    'env',
    'inactivityTimeoutMs',
    'authProbe',
    'needsAgentLogFile',
    'stdoutPolicy',
  ] });
}

/** Cache executable/version/help/auth per host and effective launch; only expired catalogs refresh.
 * Explicit force queues after the current scan, so a rescan cannot overlap its predecessor.
 * Hash credentials rather than retaining them in keys. @complexity O(e) launch-env hashing. */
function safeProbe({ def, configuredEnv }: { def: RuntimeAgentDef; configuredEnv: Record<string, string> }, options: DetectionOptions): Promise<DetectedAgent> {
  // Auth-only observations depend on caller callbacks and must never populate the full inventory cache.
  const work = () => options.authOnly ? executeSafeProbe({ def, configuredEnv }, options) : cachedDetection({ def, configuredEnv }, options);
  // Wrap outside the cache so host decorations never enter the built-in inventory.
  return options.wrapProbeAgent ? runProbeWrapper({ def, run: work }, options.wrapProbeAgent) : work();
}

async function runProbeWrapper(input: Parameters<WrapProbeAgent>[0], wrap: WrapProbeAgent): Promise<DetectedAgent> {
  let pending: Promise<DetectedAgent> | undefined;
  const run = () => pending ??= input.run();
  try {
    return await wrap({ ...input, run });
  } catch {
    // A diagnostics hook failure must not erase the built-in detection result.
    return run();
  }
}

function cachedDetection({ def, configuredEnv }: { def: RuntimeAgentDef; configuredEnv: Record<string, string> }, options: DetectionOptions): Promise<DetectedAgent> {
  // Policy scans isolate every mutable cache from discovery used for launches.
  // The policy scope already keys the state by admission, stages and launch inputs.
  if (options.discoveryPolicy) return cachedPolicyProbe({ def, configuredEnv }, options);
  const { state } = options;
  let key: string;
  try { key = detectionCacheKey({ def, configuredEnv, options }); }
  catch { return Promise.resolve(unavailableAgent({ def })); }
  const previous = state.detections.get(key);
  const pending = previous && !options.force
    ? previous.then(agent => refreshExpiredCatalog({ def, agent, configuredEnv }, options))
    : (previous ?? Promise.resolve()).then(() => executeSafeProbe({ def, configuredEnv }, options));
  state.detections.set(key, pending);
  return pending;
}

function cachedPolicyProbe(input: { def: RuntimeAgentDef; configuredEnv: Record<string, string> }, options: DetectionOptions) {
  const { detections } = options.state;
  const key = input.def.id;
  const previous = detections.get(key);
  const fresh = async () => {
    options.signal?.throwIfAborted();
    const row = await executeSafeProbe(input, options);
    options.signal?.throwIfAborted();
    return row;
  };
  // A cancelled probe must not poison the next observer, including a queued force.
  const pending = previous?.then(options.force ? fresh : row => row, fresh) ?? fresh();
  detections.set(key, pending);
  void pending.catch(() => {
    // A newer observer may already have queued fresh work behind this one.
    if (detections.get(key) === pending) detections.delete(key);
  });
  return pending;
}

/** A cached detection, with its model catalog re-probed once that catalog has expired. */
async function refreshExpiredCatalog(
  { def, agent, configuredEnv }: { def: RuntimeAgentDef; agent: DetectedAgent; configuredEnv: Record<string, string> },
  options: DetectionOptions,
): Promise<DetectedAgent> {
  const now = options.deps.clock.now();
  if (!agent.available || !agent.modelCatalog || Date.parse(agent.modelCatalog.expiresAt) > now) return agent;
  // Reuse the model-only probe with the detected version so the launch fingerprint stays stable.
  const result = await probeModels({ def, configuredEnv, amrProfileResolver: options.amrProfileResolver ?? noopAmrProfileResolver, state: options.state, env: options.env },
    { context: options.context, version: agent.version, deps: options.deps, force: options.force });
  return { ...agent, ...derivedReasoningOverride(def, result.models), models: result.models, modelsSource: result.source,
    modelCatalog: result.catalog, defaultModelResolution: result.defaultModelResolution };
}

/** Effective launch material is hashed, so cache keys never expose credentials.
 * Launch scope includes the effective executable, environment and model context. */
function detectionCacheKey({ def, configuredEnv, options }: {
  def: RuntimeAgentDef; configuredEnv: Record<string, string>; options: DetectionOptions;
}, _options: Record<string, never> = {}): string {
  const launch = resolveAgentLaunch({ def }, { configuredEnv, state: options.state, env: options.env });
  return createHash('sha256').update(JSON.stringify({ id: def.id, selectedPath: launch.selectedPath,
    executable: detectionExecutableIdentity(launch.launchPath),
    env: Object.entries(options.env).sort(([a], [b]) => a.localeCompare(b)), configuredEnv,
    context: options.context })).digest('hex');
}

/** Distinguish absent files and replacements at the same launch path, including changed symlink targets. */
function detectionExecutableIdentity(path: string | null) {
  // Missing resolution has its own cache identity until an executable appears on disk.
  if (path === null) return null;
  try {
    const { dev, ino, size, mode, mtimeMs, ctimeMs } = statSync(path);
    return { path, dev, ino, size, mode, mtimeMs, ctimeMs };
  } catch {
    // The file can disappear between resolution and stat. Keep the path but record no file evidence.
    return { path };
  }
}

function policyExecutableIdentity(def: RuntimeAgentDef, configuredEnv: Record<string, string>, options: DetectionOptions) {
  // Explicit contexts probe their supplied path, without searching the ambient PATH.
  if (options.context) return detectionExecutableIdentity(options.context.executable);
  try {
    const launch = resolveAgentLaunch({ def }, { configuredEnv, state: options.state, env: options.env });
    return { selectedPath: launch.selectedPath, executable: detectionExecutableIdentity(launch.launchPath) };
  } catch {
    // Let the normal probe isolate resolution errors per agent rather than failing the whole scan.
    return null;
  }
}

async function executeSafeProbe(
  { def, configuredEnv }: { def: RuntimeAgentDef; configuredEnv: Record<string, string> },
  options: DetectionOptions,
): Promise<DetectedAgent> {
  try {
    // A replacement full probe can run version and models, which auth-only excludes.
    if (!options.authOnly && options.probeAgent) return await executeInjectedProbe({ def, configuredEnv }, options, options.probeAgent);
    return await probe(def, configuredEnv, options);
  } catch {
    options.signal?.throwIfAborted();
    // Fault isolation: one adapter's probe blowing up — e.g. a
    // synchronous filesystem throw during PATH walking on a packaged
    // Windows host, or an async rejection from one of the post-launch
    // probes — must not collapse the whole agent picker.
    return unavailableAgent({ def });
  }
}

function executeInjectedProbe(
  { def, configuredEnv }: { def: RuntimeAgentDef; configuredEnv: Record<string, string> },
  options: DetectionOptions, probeAgent: NonNullable<AgentDetectionModelOptions['probeAgent']>,
) {
  const input = { def, configuredEnv, amrProfileResolver: options.amrProfileResolver ?? noopAmrProfileResolver };
  // A replacement probe starts at version. Host adapters can explicitly enter
  // later stages through the supplied runner before performing those effects.
  const runStage: NonNullable<AgentDetectionModelOptions['runDiscoveryStage']> = (stage, work) =>
    runDiscoveryStage(stage, def, options, work);
  return runStage('version', () => probeAgent(input, { ...options, runDiscoveryStage: runStage }))
    .then(row => row ?? unavailableAgent({ def }));
}

function rememberDetectedModelList(
  { def, configuredEnv, models, amrProfileResolver }: { def: RuntimeAgentDef; configuredEnv: Record<string, string>; models: RuntimeModelOption[]; amrProfileResolver: AmrProfileResolver },
  { state, env }: { state: AgentRuntimeState; env: NodeJS.ProcessEnv },
): void {
  if (def.id === 'amr' && models.length === 0) return;
  const scope =
    def.id === 'amr'
      ? amrProfileResolver.resolveProfile({ env: { ...env, ...(def.env || {}), ...configuredEnv } })
      : null;
  rememberLiveModels({ agentId: def.id, models: models.filter((row) => row.identityKind !== 'routing-mode') }, { scope: scope, state });
}

export type WrapProbeAgent = (input: { def: RuntimeAgentDef; run(): Promise<DetectedAgent> }) => Promise<DetectedAgent>;

export interface AgentDetectionModelOptions { authOnly?: AuthOnlyDiscoveryOptions; discoveryPolicy?: NativeDiscoveryPolicy; amrProfileResolver?: AmrProfileResolver; context?: ModelDiscoveryContext | undefined; deps?: ModelDiscoveryDeps; force?: boolean; state?: AgentRuntimeState; env?: NodeJS.ProcessEnv;
  /** Replacement probes must enter later discovery stages through this runner before performing their effects. */
  runDiscoveryStage?: <T>(stage: DiscoveryStage, work: () => Promise<T>) => Promise<T | undefined>;
  signal?: AbortSignal | undefined;
  /** Wrap the selected probe, including its existing stage policy and caches. */
  wrapProbeAgent?: WrapProbeAgent;
  probeAgent?: (input: { def: RuntimeAgentDef; configuredEnv: Record<string, string>; amrProfileResolver: AmrProfileResolver }, options: AgentDetectionModelOptions) => Promise<DetectedAgent>;
}

/** Options accepted by {@link detectAgents}. */
type DetectAgentsOptions = { authOnly?: AuthOnlyDiscoveryOptions; discoveryPolicy?: NativeDiscoveryPolicy; signal?: AbortSignal; state?: AgentRuntimeState; env?: NodeJS.ProcessEnv; configuredEnvByAgent?: Record<string, Record<string, string>>; amrProfileResolver?: AmrProfileResolver; modelContextByAgent?: Record<string, ModelDiscoveryContext>; modelDiscoveryDeps?: ModelDiscoveryDeps; force?: boolean; probeAgent?: AgentDetectionModelOptions['probeAgent']; wrapProbeAgent?: WrapProbeAgent };

/** Select existing registry entries; an empty or unknown-only list does no work. */
function selectedDefs(agentIds?: readonly string[]): RuntimeAgentDef[] {
  if (!agentIds) return AGENT_DEFS;
  const selected = new Set(agentIds);
  return AGENT_DEFS.filter(def => selected.has(def.id));
}

/** Probe the selected inventory (all agents when omitted), reusing the existing host cache.
 * Cancellation stops waiting, without cancelling a probe another caller may share.
 * @complexity O(registered agents + selected probes); no additional cache or polling.
 */
function detectionJobs({ agentIds }: { agentIds?: readonly string[] }, optional: DetectAgentsOptions = {}): Promise<DetectedAgent>[] {
  const defs = selectedDefs(agentIds);
  const base = detectionOptions(optional);
  const { discoveryPolicy, signal } = optional;
  return discoveryPolicy ? policyJobs(defs, optional, base, discoveryPolicy, signal) : legacyJobs(defs, optional, base);
}

function detectionOptions({ state = defaultRuntimeState, env = process.env, force = false,
  modelDiscoveryDeps, probeAgent, wrapProbeAgent, authOnly, signal, amrProfileResolver = noopAmrProfileResolver }: DetectAgentsOptions): DetectionOptions {
  return { deps: modelDiscoveryDeps ?? getRuntimeModelDiscoveryDeps({ state }), force, state, env, amrProfileResolver,
    ...(authOnly ? { authOnly, signal } : {}), ...(probeAgent ? { probeAgent } : {}), ...(wrapProbeAgent ? { wrapProbeAgent } : {}) };
}

function legacyJobs(defs: RuntimeAgentDef[], { configuredEnvByAgent = {}, modelContextByAgent = {} }: DetectAgentsOptions, base: DetectionOptions) {
  return defs.map(async def => {
    const configuredEnv = configuredEnvByAgent[def.id] ?? {};
    const context = modelContextByAgent[def.id];
    const agent = await safeProbe({ def, configuredEnv }, { ...base, context });
    // Auth-only scans report no model evidence and must not erase remembered picker models.
    if (base.authOnly) return agent;
    // Publish exactly the list shown to the picker so later selection validation sees it.
    rememberDetectedModelList({ def, configuredEnv, models: agent.models, amrProfileResolver: base.amrProfileResolver ?? noopAmrProfileResolver }, base);
    return inventoryAgent(agent);
  });
}

const discoveryStages = ['version', 'help', 'auth', 'models'] as const;

function policyJobs(defs: RuntimeAgentDef[], options: DetectAgentsOptions, base: DetectionOptions, policy: NativeDiscoveryPolicy, signal?: AbortSignal) {
  const admitted = defs.filter(def => {
    signal?.throwIfAborted();
    return policy.admitAgent({ def });
  });
  signal?.throwIfAborted();
  // Snapshot all host policy decisions before starting work, so a callback
  // failure cannot leave a probe running without an observer.
  const scoped = admitted.map(def => {
    signal?.throwIfAborted();
    const configuredEnv = options.configuredEnvByAgent?.[def.id] ?? {};
    const context = options.modelContextByAgent?.[def.id];
    const scope = policyProbeOptions({ def, configuredEnv, options: { ...base, context, signal } }, policy);
    return { def, configuredEnv, scope };
  });
  signal?.throwIfAborted();
  return scoped.map(({ def, configuredEnv, scope }) => safeProbe({ def, configuredEnv }, scope));
}

function sortedEnv(env: NodeJS.ProcessEnv) {
  return Object.entries(env).sort(([a], [b]) => a.localeCompare(b));
}

function policyProbeOptions({ def, configuredEnv, options }: {
  def: RuntimeAgentDef; configuredEnv: Record<string, string>; options: DetectionOptions;
}, policy: NativeDiscoveryPolicy): DetectionOptions {
  const allowed = discoveryStages.filter(stage => policy.allowProbe({ def, stage }));
  const missingVersion = policy.missingVersion({ def });
  const { context, env, state: host } = options;
  const key = createHash('sha256').update(JSON.stringify({
    id: def.id, allowed, missingVersion, executable: policyExecutableIdentity(def, configuredEnv, options),
    env: sortedEnv(env), configuredEnv: sortedEnv(configuredEnv),
    context: context && Object.entries({ ...context, env: sortedEnv(context.env) }).sort(([a], [b]) => a.localeCompare(b)),
    cwd: process.cwd(), envNames: host.executable.envNames, customProbe: Boolean(options.probeAgent),
  })).digest('hex');
  const scopes = policyDetectionStates.get(host) ?? new Map<string, AgentRuntimeState>();
  policyDetectionStates.set(host, scopes);
  // Host effect ports still apply, but their detection caches cannot be safely shared across policies.
  const state = scopes.get(key) ?? createAgentRuntimeState({});
  scopes.set(key, state);
  Object.assign(state.executable.envNames, host.executable.envNames);
  return {
    ...options, state, deps: { ...options.deps, cache: state.modelCatalog },
    discoveryPolicy: { admitAgent: () => true, allowProbe: ({ stage }) => allowed.includes(stage), missingVersion: () => missingVersion,
      ...(policy.observeProcess ? { observeProcess: policy.observeProcess.bind(policy) } : {}) },
  };
}

export async function detectAgents(required: { agentIds?: readonly string[] }, optional: DetectAgentsOptions = {}) {
  optional.signal?.throwIfAborted();
  return observeDetection(Promise.all(detectionJobs(required, optional)), optional.signal);
}

// Yield in completion order so a fast agent need not wait for the slowest CLI.
export async function* detectAgentsStream(required: { agentIds?: readonly string[] }, optional: DetectAgentsOptions = {}): AsyncGenerator<DetectedAgent> {
  optional.signal?.throwIfAborted();
  // Auth-only probes are also private to this stream and can be cancelled on early return.
  const scan = optional.discoveryPolicy || optional.authOnly ? new AbortController() : undefined;
  const signals = [scan?.signal, optional.signal].filter(signal => signal !== undefined);
  const signal = signals.length ? AbortSignal.any(signals) : undefined;
  try {
    yield* completedDetections(detectionJobs(required, { ...optional, ...(signal && { signal }) }), signal);
  } finally {
    scan?.abort();
  }
}
