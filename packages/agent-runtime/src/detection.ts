import { createHash } from 'node:crypto';
import { userToolchainBinDirs } from './executables.js';
import { defaultRuntimeState, type AgentRuntimeState } from './runtime-state.js';
import { getRuntimeModelDiscoveryDeps } from './model-discovery-adapters.js';
/**
 * @module detection
 *
 * Probes each registered agent def's version/auth/model availability and
 * builds a `DetectedAgent`. Ported from OD's
 * `apps/daemon/src/runtimes/detection/detection.ts` with one change: the
 * origin's `import { resolveAmrProfile } from '../../integrations/vela.js'`
 * — an OD-specific AMR/vela provider adapter — becomes an injected
 * `AmrProfileResolver` port (see `amr-profile-resolver.ts`), defaulting to
 * a no-op. `detectAgents`/`detectAgentsStream` take it as an optional last
 * parameter; every other agent's detection path is unaffected. See
 * `archived provenance ledger`.
 */
import { execAgentFile } from './invocation.js';
import { offlineSnapshot, modelDiscoveryForDef } from './model-discovery-native.js';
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
import { rememberLiveModels } from './models.js';
import { installMetaForAgent } from './metadata.js';
import { AGENT_DEFS } from './registry.js';
import { applyAgentLaunchEnv, resolveAgentLaunch } from './launch.js';
import { spawnEnvForAgent } from './env.js';
import { probeAgentAuthStatus, type AgentAuthProbeResult } from './auth.js';
import { noopAmrProfileResolver, type AmrProfileResolver } from './amr-profile-resolver.js';
import { buildAuthDiagnostic, buildExecutableDiagnostic, buildNotInvocableDiagnostic, type NotInvocableCause } from './diagnostics.js';
import type {
  DetectedAgent,
} from './types.js';
import type { AgentDiagnostic } from '@jini-ai/protocol';
import { omitKeys } from '@jini-ai/core/records';

type FetchedRuntimeModels = {
  models: RuntimeModelOption[];
  source: RuntimeModelSource;
  catalog: ModelCatalogSnapshot;
  defaultModelResolution: DefaultModelResolution;
};

/** Options every internal detection step receives: `detectAgents` always resolves state, env and deps. */
type DetectionOptions = AgentDetectionModelOptions & { state: AgentRuntimeState; env: NodeJS.ProcessEnv; deps: ModelDiscoveryDeps };

async function fetchModels(
  { def, resolvedBin, env, deps }: { def: RuntimeAgentDef; resolvedBin: string; env: NodeJS.ProcessEnv; deps: ModelDiscoveryDeps },
  { context, version, force }: { context?: ModelDiscoveryContext | undefined; version?: string | null | undefined; force?: boolean | undefined } = {},
): Promise<FetchedRuntimeModels> {
  const scope = context ?? { executable: resolvedBin, env, cwd: process.cwd(), ...(version !== undefined ? { version } : {}) };
  const options = { deps, ...(force ? { force: true } : {}) };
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

function unavailableAgent(def: RuntimeAgentDef, diagnostics: AgentDiagnostic[] = []): DetectedAgent {
  const fallback = unavailableModels(def);
  return {
    ...stripFns(def),
    models: fallback.models,
    modelCatalog: fallback.catalog,
    defaultModelResolution: fallback.defaultModelResolution,
    modelsSource: 'fallback',
    available: false,
    ...(diagnostics.length > 0 ? { diagnostics } : {}),
    ...installMetaForAgent({ agentId: def.id }),
  };
}

// Probe the agent's `--help` once and record which advertised flags the
// installed CLI supports, so buildArgs can consult the cache. Extracted
// from the main probe so it can run before model discovery. It shares the existing
// capability cache with real launches (`ensureAgentCapabilities` only calls this
// when the def declares help/capability metadata).
async function probeCapabilitiesOrDenied(
  { helpArgs, capabilityFlags, launchPath, env }: { helpArgs: readonly string[]; capabilityFlags: Readonly<Record<string, string>>; launchPath: string; env: NodeJS.ProcessEnv },
): Promise<RuntimeCapabilityMap> {
  try {
    return await readCapabilities(helpArgs, capabilityFlags, launchPath, env);
  } catch {
    // Preserve failed-probe evidence so overlay delivery selects its prompt fallback.
    return deniedCapabilities(capabilityFlags);
  }
}

/** Failed probes disable declared flags, including gates whose unknown value allows native delivery. */
function deniedCapabilities(flags: Readonly<Record<string, string>>): RuntimeCapabilityMap {
  return Object.fromEntries(Object.values(flags).map(key => [key, false]));
}

/** Runs the def's `--help` probe and maps each advertised flag to its capability key; throws on a failed probe. */
async function readCapabilities(
  helpArgs: readonly string[],
  capabilityFlags: Readonly<Record<string, string>>,
  launchPath: string,
  env: NodeJS.ProcessEnv,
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
  { state = defaultRuntimeState, probe = ({ helpArgs, capabilityFlags, launchPath, env }) => readCapabilities(helpArgs, capabilityFlags, launchPath, env) }: {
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
 * resolves the launch path, builds the same probe env, runs the def's `fetchModels`/`listModels`,
 * and refreshes the live-model validation cache exactly like `detectAgents` does.
 *
 * For hosts that do their own cheaper availability check but still want the live model catalog —
 * without this, such a host can only ever show `fallbackModels`.
 *
 * @returns `source: 'live'` when the CLI supplied a list; otherwise the def's `fallbackModels` with
 * `source: 'fallback'` (including when the binary is not found). Never rejects.
 * @complexity At most one model-listing spawn, bounded by the def's own timeout.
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
    // The old remembered AMR list had no age/launch fingerprint. Scoped snapshots now own
    // last-good recovery; never present unscoped remembered rows as live.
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
  const { state, env } = options;
  const launch = resolveAgentLaunch({ def: def }, { configuredEnv: configuredEnv, state, env });
  if (!launch.selectedPath || !launch.launchPath) {
    return unavailableAgent(def, [buildExecutableDiagnostic({ def: def }, { configuredEnv: configuredEnv, state, env })]);
  }
  const probeEnv = probeEnvForLaunch({ def, configuredEnv, launch, state, env });
  const outcome = await probeVersionAtPath(def, launch.launchPath, probeEnv);
  if (outcome.kind === 'not-invocable') {
    return unavailableAgent(def, [buildNotInvocableDiagnostic({ def: def, launch: launch, cause: outcome.cause })]);
  }
  return probeInvocableAgent({ def, launchPath: launch.launchPath, selectedPath: launch.selectedPath, probeEnv, version: outcome.version }, options);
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
  await ensureAgentCapabilities({ def, launchPath, env: probeEnv }, { state, probe: probeCapabilitiesOrDenied });
  return state.capabilities.get(def.id);
}

async function probeInvocableAgent(
  { def, launchPath, selectedPath, probeEnv, version }: { def: RuntimeAgentDef; launchPath: string; selectedPath: string; probeEnv: NodeJS.ProcessEnv; version: string | null },
  options: DetectionOptions,
): Promise<DetectedAgent> {
  // The version probe must finish first (it gates availability). Cheap help/auth checks
  // precede model discovery; the shared process scheduler prevents concurrent CLI startups.
  // Capability evidence belongs to the existing ensureAgentCapabilities cache, also used by runs.
  const caps = await refreshCapabilities({ def, launchPath, probeEnv, state: options.state }, { force: options.force === true });
  const auth = await probeAgentAuthStatus({ def, resolvedBin: launchPath, env: probeEnv });
  const fetched = await fetchModels({ def, resolvedBin: launchPath, env: probeEnv, deps: options.deps }, { version, context: options.context, force: options.force });
  if (caps) {
    options.state.capabilities.set(def.id, caps);
  }
  return availableAgent({ def, selectedPath, version, fetched, auth });
}

function authFields(auth: AgentAuthProbeResult | null): Pick<DetectedAgent, 'authStatus' | 'authMessage'> {
  if (!auth) return {};
  return { authStatus: auth.status, ...(auth.message ? { authMessage: auth.message } : {}) };
}

function availableAgent(
  { def, selectedPath, version, fetched, auth }: { def: RuntimeAgentDef; selectedPath: string; version: string | null; fetched: FetchedRuntimeModels; auth: AgentAuthProbeResult | null },
): DetectedAgent {
  const authDiagnostic = auth ? buildAuthDiagnostic({ def: def, auth: auth }) : null;
  return {
    ...stripFns(def),
    ...derivedReasoningOverride(def, fetched.models),
    models: fetched.models,
    modelsSource: fetched.source,
    modelCatalog: fetched.catalog,
    defaultModelResolution: fetched.defaultModelResolution,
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
  // `stdoutPolicy` / `runtimeLock` are stripped for the same reason: they
  // instruct whoever spawns the CLI, not whoever lists agents. The latter two
  // matter extra because they carry closures — `JSON.stringify` would drop
  // the functions but keep their enclosing objects, publishing a misleading
  // `{"buffering":"until-close"}` / `{}` instead of omitting them.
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
    'runtimeLock',
  ] });
}

/** Cache executable/version/help/auth per host and effective launch; only expired catalogs refresh.
 * Explicit force queues after the current scan, so a rescan cannot overlap its predecessor.
 * Hash credentials rather than retaining them in keys. @complexity O(e) launch-env hashing. */
function safeProbe(def: RuntimeAgentDef, configuredEnv: Record<string, string>, amrProfileResolver: AmrProfileResolver, options: DetectionOptions): Promise<DetectedAgent> {
  const { state } = options;
  let key: string;
  try { key = detectionCacheKey({ def, configuredEnv, options }); }
  catch { return Promise.resolve(unavailableAgent(def)); }
  const previous = state.detections.get(key);
  const pending = previous && !options.force
    ? previous.then(agent => refreshExpiredCatalog({ def, agent, configuredEnv, amrProfileResolver }, options))
    : (previous ?? Promise.resolve()).then(() => executeSafeProbe(def, configuredEnv, amrProfileResolver, options));
  state.detections.set(key, pending);
  return pending;
}

/** A cached detection, with its model catalog re-probed once that catalog has expired. */
async function refreshExpiredCatalog(
  { def, agent, configuredEnv, amrProfileResolver }: { def: RuntimeAgentDef; agent: DetectedAgent; configuredEnv: Record<string, string>; amrProfileResolver: AmrProfileResolver },
  options: DetectionOptions,
): Promise<DetectedAgent> {
  const now = options.deps.clock.now();
  if (!agent.available || !agent.modelCatalog || Date.parse(agent.modelCatalog.expiresAt) > now) return agent;
  // Reuse the model-only probe with the detected version so the launch fingerprint stays stable.
  const result = await probeModels({ def, configuredEnv, amrProfileResolver, state: options.state, env: options.env },
    { context: options.context, version: agent.version, deps: options.deps, force: options.force });
  return { ...agent, ...derivedReasoningOverride(def, result.models), models: result.models, modelsSource: result.source,
    modelCatalog: result.catalog, defaultModelResolution: result.defaultModelResolution };
}

/** Effective launch material is hashed, so cache keys never expose credentials.
 * Legacy remembered-model profile resolution must not gate executable availability. */
function detectionCacheKey({ def, configuredEnv, options }: {
  def: RuntimeAgentDef; configuredEnv: Record<string, string>; options: DetectionOptions;
}, _options: Record<string, never> = {}): string {
  const launch = resolveAgentLaunch({ def }, { configuredEnv, state: options.state, env: options.env });
  return createHash('sha256').update(JSON.stringify({ id: def.id, path: launch.launchPath,
    env: Object.entries(options.env).sort(([a], [b]) => a.localeCompare(b)), configuredEnv,
    context: options.context })).digest('hex');
}

async function executeSafeProbe(
  def: RuntimeAgentDef,
  configuredEnv: Record<string, string>,
  amrProfileResolver: AmrProfileResolver,
  options: DetectionOptions,
): Promise<DetectedAgent> {
  try {
    if (options.probeAgent) return await options.probeAgent({ def, configuredEnv, amrProfileResolver }, options);
    return await probe(def, configuredEnv, options);
  } catch {
    // Fault isolation: one adapter's probe blowing up — e.g. a
    // synchronous filesystem throw during PATH walking on a packaged
    // Windows host, or an async rejection from one of the post-launch
    // probes — must not collapse the whole agent picker.
    return unavailableAgent(def);
  }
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

export interface AgentDetectionModelOptions { context?: ModelDiscoveryContext; deps?: ModelDiscoveryDeps; force?: boolean; state?: AgentRuntimeState; env?: NodeJS.ProcessEnv;
  probeAgent?: (input: { def: RuntimeAgentDef; configuredEnv: Record<string, string>; amrProfileResolver: AmrProfileResolver }, options: AgentDetectionModelOptions) => Promise<DetectedAgent>;
}

type DetectAgentsSettings = {
  configuredEnvByAgent: Record<string, Record<string, string>>;
  amrProfileResolver: AmrProfileResolver;
  modelContextByAgent: Record<string, ModelDiscoveryContext>;
  base: DetectionOptions;
};

/** Options accepted by {@link detectAgents} and {@link detectAgentsStream}. */
type DetectAgentsOptions = { signal?: AbortSignal; state?: AgentRuntimeState; env?: NodeJS.ProcessEnv; configuredEnvByAgent?: Record<string, Record<string, string>>; amrProfileResolver?: AmrProfileResolver; modelContextByAgent?: Record<string, ModelDiscoveryContext>; modelDiscoveryDeps?: ModelDiscoveryDeps; force?: boolean; probeAgent?: AgentDetectionModelOptions['probeAgent'] };

function detectionSettings(
  { configuredEnvByAgent = {}, amrProfileResolver = noopAmrProfileResolver, modelContextByAgent = {}, modelDiscoveryDeps, force = false, state = defaultRuntimeState, env = process.env, probeAgent }: DetectAgentsOptions,
): DetectAgentsSettings {
  return { configuredEnvByAgent, amrProfileResolver, modelContextByAgent,
    base: { deps: modelDiscoveryDeps ?? getRuntimeModelDiscoveryDeps({ state }), force, state, env, ...(probeAgent ? { probeAgent } : {}) } };
}

/** Probe one def with the shared settings, refreshing the model-validation cache from the result. */
async function detectOne(def: RuntimeAgentDef, { configuredEnvByAgent, amrProfileResolver, modelContextByAgent, base }: DetectAgentsSettings): Promise<DetectedAgent> {
  const configuredEnv = configuredEnvByAgent[def.id] ?? {};
  const context = modelContextByAgent[def.id];
  const agent = await safeProbe(def, configuredEnv, amrProfileResolver, { ...(context ? { context } : {}), ...base });
  // Refresh the validation cache from whatever we just surfaced to the UI
  // so a chat endpoint can accept any model the user could have just
  // picked, including ones that only showed up after a CLI re-auth.
  rememberDetectedModelList({ def, configuredEnv, models: agent.models, amrProfileResolver }, { state: base.state, env: base.env });
  return agent;
}

/** Select existing registry entries; an empty or unknown-only list does no work. */
function selectedDefs(agentIds?: readonly string[]): RuntimeAgentDef[] {
  if (!agentIds) return AGENT_DEFS;
  const selected = new Set(agentIds);
  return AGENT_DEFS.filter(def => selected.has(def.id));
}

/** Cancellation detaches this observer; a coalesced probe still serves other callers and the cache. */
async function observeDetection<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  signal.throwIfAborted();
  let abort!: () => void;
  const stopped = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([pending, stopped]); }
  finally { signal.removeEventListener('abort', abort); }
}

/** Probe the selected inventory (all agents when omitted), reusing the existing host cache.
 * Cancellation stops waiting, without cancelling a probe another caller may share.
 * @complexity O(registered agents + selected probes); no additional cache or polling.
 */
export async function detectAgents({ agentIds }: { agentIds?: readonly string[] }, optional: DetectAgentsOptions = {}
) {
  optional.signal?.throwIfAborted();
  const settings = detectionSettings(optional);
  return observeDetection(Promise.all(selectedDefs(agentIds).map(def => detectOne(def, settings))), optional.signal);
}

// Streaming variant: yields each agent the moment its probe settles, in
// completion order rather than registry order, so the UI can paint a card
// as soon as it resolves instead of waiting for the slowest CLI. The model
// validation cache is refreshed per-agent (same effect as the batch path,
// just incrementally). `detectAgents` keeps the array contract for callers
// that don't care about incremental delivery.
export async function* detectAgentsStream({ agentIds }: { agentIds?: readonly string[] }, optional: DetectAgentsOptions = {}
): AsyncGenerator<DetectedAgent> {
  const settings = detectionSettings(optional);
  optional.signal?.throwIfAborted();
  const tagged = selectedDefs(agentIds).map((def, index) => detectOne(def, settings).then((agent) => ({ index, agent })));
  const pending = new Set(tagged.keys());
  while (pending.size > 0) {
    const { index, agent } = await observeDetection(Promise.race(tagged.filter((_, i) => pending.has(i))), optional.signal);
    pending.delete(index);
    yield agent;
  }
}
