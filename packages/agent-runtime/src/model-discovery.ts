import { isOpenCodeAgent, OPENCODE_NO_FREE_MODEL } from '@jini-ai/core/contracts/agents';
import { currentOffers, openCodePin } from './defs/opencode/model-policy.js';
import { recordFallback } from '@jini-ai/core/errors/idioms';
import { createHash } from 'node:crypto';
import { timeStartupWork, type StartupTrace } from '@jini-ai/core/contracts/runtime/startup-timing';
import type {
  RuntimeModelOption,
  RuntimeReasoningOption,
  RuntimeAgentDef,
  AgentModelDiscoveryPort,
  DefaultModelResolution,
  DiscoveredModel,
  ModelCacheEntry,
  ModelCatalogSnapshot,
  ModelDiscoveryContext,
  ModelDiscoveryDeps,
  ModelProbeResult,
} from '@jini-ai/core/contracts/agents';
import type { AgentDiscoveryConfiguration, ModelDiscoveryProbes, VerifiedModelSettings } from './model-discovery-types.js';
import { RuntimeSelectionError } from '@jini-ai/core/contracts/agents';
import { readModelConfiguration } from './model-discovery-config.js';
import { ModelProbeError, ProbeTimeout, validateRuntimeModelSelection, modelIdentityKind, modelReasoningOptions, normalizeReasoningSelection, normalizeDiscoveredModels } from './core/model-discovery-shared.js';
import { inDiscoveryTurn, withAgentTurn } from './agent-turns.js';
import { withCatalogPlace } from './catalog-place.js';
import { withModelProbeTimeout } from './probe-clock.js';
export { ModelProbeError, modelIdentityKind, normalizeDiscoveredModels } from './core/model-discovery-shared.js';
export { withModelProbeTimeout };
export type * from './model-discovery-types.js';
export const MODEL_CATALOG_TTL_MS = 15 * 60_000;
export const MODEL_NEGATIVE_TTL_MS = 30_000;
const MAX_CATALOG_SCOPES = 128;
/** CLIs that keep their own on-disk model catalog a fresh host can read before probing. */
const DISK_CATALOG_AGENTS = ['codex', 'opencode', 'claude', 'codebuddy'];
/** Agents whose config-file selection outranks native rpc default metadata. */
const CONFIG_FIRST_AGENTS = ['claude', 'codebuddy'];
const NO_CONCRETE_EVIDENCE = 'The configured selection has no concrete model evidence.';
const RESUMED_MODEL_REQUIRED: DefaultModelResolution = { status: 'unresolved', reason: 'Resumed session model metadata is required.' };

type Diagnostic = ModelCatalogSnapshot['diagnostics'][number];
type ScopedConfiguration = Awaited<ReturnType<typeof readModelConfiguration>>;

function recentModel(config: ScopedConfiguration): Pick<ModelCatalogSnapshot, 'recentModel'> {
  return config.history ? { recentModel: { id: config.history, source: 'history' } } : {};
}

function configuredOrRecent(config: ScopedConfiguration): string | undefined {
  return config.selection || config.history;
}

function selectionSource(catalog: ModelCatalogSnapshot, config: ScopedConfiguration, selection: string, resumedModelId: string | undefined) {
  // Explicit settings win even when they happen to name the same model as history.
  if (config.selection === selection) return 'config-file';
  // An authoritative resumed model can share the same ID without coming from history.
  return selection !== resumedModelId && config.history === selection && !config.selection ? 'history' : catalog.source;
}

/** Hash all launch-affecting state, including env credentials; none of the raw material escapes. */
export function modelLaunchFingerprint({ context }: { context: ModelDiscoveryContext }, { configMaterial = '' }: { configMaterial?: string | undefined } = {}): string {
  return createHash('sha256').update(JSON.stringify({ ...context, env: Object.entries(context.env).sort(([a], [b]) => a.localeCompare(b)), configMaterial })).digest('hex');
}
const DIAGNOSTIC_MESSAGES: Record<Diagnostic['code'], string> = {
  timeout: 'Model discovery timed out or was cancelled.',
  'auth-missing': 'CLI credentials are unavailable.',
  'unsupported-version': 'Native metadata discovery is unavailable for this version.',
  'malformed-response': 'Native metadata contained no usable catalog.',
  offline: 'Model discovery could not reach its source.',
};
function probeErrorCode(error: unknown) {
  return error instanceof ModelProbeError ? error.code : 'offline';
}
function diagnostic(error: unknown): Diagnostic {
  // Never stringify vendor errors: stderr/HTTP bodies may include credentials or OAuth URLs.
  const code = error instanceof ProbeTimeout ? 'timeout' : probeErrorCode(error);
  return { code, message: DIAGNOSTIC_MESSAGES[code] };
}
function isUnexpired(snapshot: ModelCatalogSnapshot, now: number): boolean {
  return Date.parse(snapshot.expiresAt) > now;
}
/** What a stale-while-revalidate caller may see: a recorded failure, else the last good catalog aged to `stale` once expired. */
function lastGoodSnapshot(cached: ModelCacheEntry, now: number): ModelCatalogSnapshot | undefined {
  if (cached.failed) return cached.failed;
  if (!cached.good) return undefined;
  return { ...cached.good, freshness: isUnexpired(cached.good, now) ? cached.good.freshness : 'stale' };
}
/** A cached catalog that needs no refresh: the cooling-down failure, else an unexpired good catalog. */
function settledAnswer(cached: ModelCacheEntry, now: number, { staleWhileRevalidate }: { staleWhileRevalidate: boolean }): ModelCatalogSnapshot | undefined {
  if (cached.retryAt && cached.retryAt > now && cached.failed) return cached.failed;
  if (staleWhileRevalidate || cached.failed || !cached.good) return undefined;
  return isUnexpired(cached.good, now) ? cached.good : undefined;
}
/** Answer from the scope's cache entry, or undefined when a refresh must start. */
function cachedAnswer(
  { cached, now }: { cached: ModelCacheEntry; now: number },
  { force, staleWhileRevalidate }: { force: boolean; staleWhileRevalidate: boolean },
): ModelCatalogSnapshot | Promise<ModelCatalogSnapshot> | undefined {
  if (cached.pending) return (staleWhileRevalidate && lastGoodSnapshot(cached, now)) || cached.pending;
  return force ? undefined : settledAnswer(cached, now, { staleWhileRevalidate });
}
/** Native default metadata outranks a config guess (Grok can route despite its TOML). */
function pickSelection({ agentId, context, configSelection, result }: { agentId: string; context: ModelDiscoveryContext; configSelection: string | undefined; result: ModelProbeResult }): string | undefined {
  if (context.model) return context.model;
  const nativeWins = result.source === 'rpc' && !CONFIG_FIRST_AGENTS.includes(agentId) || agentId === 'grok-build';
  return nativeWins ? result.defaultSelectionId || configSelection : configSelection || result.defaultSelectionId;
}
function liveSnapshot({ models, result, fingerprint, selection, fetched }: { models: DiscoveredModel[]; result: ModelProbeResult; fingerprint: string; selection: string | undefined; fetched: number }): ModelCatalogSnapshot {
  // Disk fallbacks must let inventory readers retry live discovery after the failure cooldown.
  const fromDisk = result.source === 'cli-cache';
  const ttl = fromDisk ? MODEL_NEGATIVE_TTL_MS : MODEL_CATALOG_TTL_MS;
  return { models, source: result.source, coverage: result.coverage,
    fetchedAt: new Date(fetched).toISOString(), expiresAt: new Date(fetched + ttl).toISOString(),
    freshness: fromDisk ? 'stale' : 'fresh', launchFingerprint: fingerprint, diagnostics: [],
    ...(selection ? { defaultSelectionId: selection } : {}) };
}
/** Evict settled scopes first; coalesced callers must retain their in-flight entry. */
function evictSettledScopes(cache: ModelDiscoveryDeps['cache']): void {
  for (const [oldKey, entry] of cache) {
    if (cache.size <= MAX_CATALOG_SCOPES) break;
    if (!entry.pending) cache.delete(oldKey);
  }
}
function missingResumedModel(context: ModelDiscoveryContext): boolean {
  return Boolean(context.resumeSessionId && !context.resumedModelId && !context.model);
}
function findRow(models: readonly DiscoveredModel[], selection: string): DiscoveredModel | undefined {
  return models.find((model) => model.id === selection || model.label === selection);
}
/** The launch ID a catalog row vouches for: its resolved ID, or its own ID when concrete. */
function rowEvidence(row: DiscoveredModel | undefined): string | undefined {
  return row?.resolvedId || (row?.identityKind === 'concrete' ? row.id : undefined);
}
function isConcreteId(id: string | undefined): id is string {
  return Boolean(id) && modelIdentityKind({ id: id as string }) === 'concrete';
}
/** Offline hints carry no alias metadata, so only an exact ID match is trustworthy. */
function isOfflineLabelMatch({ catalog, row, selection }: { catalog: ModelCatalogSnapshot; row: DiscoveredModel | undefined; selection: string }): boolean {
  return catalog.freshness === 'offline-fallback' && row !== undefined && row.id !== selection;
}
function firstLaunchModel({ context, catalog }: { context: ModelDiscoveryContext; catalog: ModelCatalogSnapshot }): string | undefined {
  // Packaged hints do not establish that an unpinned model is admitted by the selected CLI configuration.
  if (context.launchPolicy !== 'preserve-or-first-concrete' || catalog.freshness === 'offline-fallback') return undefined;
  return catalog.models.find(row => row.identityKind === 'concrete')?.id;
}

/** Resolve a scoped catalog's selection to concrete launch evidence. Pure. */
function resolveFromCatalog(
  { context, catalog, config, fingerprint, resolvedAt }: { context: ModelDiscoveryContext; catalog: ModelCatalogSnapshot; config: ScopedConfiguration; fingerprint: string; resolvedAt: string },
): DefaultModelResolution {
  if (missingResumedModel(context)) return RESUMED_MODEL_REQUIRED;
  const requested = context.model || context.resumedModelId;
  const selection = requested || catalog.defaultSelectionId || configuredOrRecent(config)
    || firstLaunchModel({ context, catalog });
  if (!selection) return { status: 'unresolved', reason: 'Native metadata did not resolve a default; pick a concrete model.' };
  const row = findRow(catalog.models, selection);
  if (isOfflineLabelMatch({ catalog, row, selection })) return { status: 'unresolved', selectionId: selection, reason: 'Offline hints cannot resolve a display name or alias.' };
  const id = rowEvidence(row);
  if (!isConcreteId(id)) return { status: 'unresolved', selectionId: selection, reason: NO_CONCRETE_EVIDENCE };
  return { status: 'resolved', id, selectionId: selection, source: selectionSource(catalog, config, selection, context.resumedModelId), resolvedAt, launchFingerprint: fingerprint };
}
/** The agent-scoped ports every discovery step reads; bound once by `createAgentModelDiscovery`. */
interface DiscoveryEnv {
  agentId: string;
  configuration: AgentDiscoveryConfiguration;
  probes: ModelDiscoveryProbes;
}

type Scope = { context: ModelDiscoveryContext; deps: ModelDiscoveryDeps; signal: AbortSignal | undefined; key: string; fingerprint: string; config: ScopedConfiguration; cached: ModelCacheEntry; now: number; trace: StartupTrace | undefined };

async function scoped(env: DiscoveryEnv, { context, deps, signal }: { context: ModelDiscoveryContext; deps: ModelDiscoveryDeps; signal?: AbortSignal | undefined }) {
  const { agentId } = env;
  const config = await withModelProbeTimeout({ work: (active) => readModelConfiguration({ agentId, context, deps, signal: active }), timeoutMs: 1000 }, { parent: signal });
  const key = `${agentId}:${modelLaunchFingerprint({ context }, { configMaterial: config.fingerprintMaterial })}`;
  return { config, key, fingerprint: key.slice(agentId.length + 1) };
}

function withSelection(selection: string | undefined): Pick<ModelCatalogSnapshot, 'defaultSelectionId'> {
  return selection ? { defaultSelectionId: selection } : {};
}

async function readDiskCatalog(env: DiscoveryEnv, { context, deps, signal, fingerprint, config, now }: Scope): Promise<ModelCatalogSnapshot | undefined> {
  try {
    const disk = await withModelProbeTimeout({ work: active => env.probes.cliCache({ agentId: env.agentId, context, deps, signal: active }), timeoutMs: 1000 }, { parent: signal });
    const models = normalizeDiscoveredModels({ models: disk.models });
    if (!models.length) return undefined;
    return { models, source: 'cli-cache', coverage: disk.coverage,
      freshness: 'stale', fetchedAt: new Date(now).toISOString(), expiresAt: new Date(now).toISOString(),
      launchFingerprint: fingerprint, diagnostics: [],
      ...recentModel(config),
      ...withSelection(configuredOrRecent(config)) };
  } catch { /* No usable disk cache: keep the bounded cold-probe path below. */ return undefined; }
}

/** A fresh host process may still have a CLI-owned disk catalog. Use its observed rows
 * immediately; keep stale provenance and refresh without holding the first user prompt.
 * Returns a concurrent caller's answer when one started refreshing during the read, or finished
 * during it, and undefined when the caller must start the refresh itself. */
async function primeFromDisk(env: DiscoveryEnv, scope: Scope) {
  const disk = await timeStartupWork({ name: 'model.disk-cache', trace: scope.trace, work: () => readDiskCatalog(env, scope) });
  // Another caller may have started the refresh while disk metadata was read.
  // It may also have finished it.
  const current = scope.deps.cache.get(scope.key);
  const now = scope.deps.clock.now();
  const settled = current && !current.pending ? lastGoodSnapshot(current, now) : undefined;
  if (settled) return observeCachedAnswer({ answer: settled, trace: scope.trace });
  // Live evidence always wins: the disk rows only fill an entry that has none.
  if (disk && !scope.cached.good && !scope.cached.failed) scope.cached.good = disk;
  if (!current?.pending) return undefined;
  return observeCachedAnswer({ answer: lastGoodSnapshot(current, now) || current.pending, trace: scope.trace });
}

function failureSnapshot(env: DiscoveryEnv, { cached, deps, fingerprint }: Scope, error: unknown): ModelCatalogSnapshot {
  recordFallback({ port: deps.observability, wanted: 'model-list', used: cached.good ? 'cache' : 'offline',
    reasonCode: 'CATALOG_UNAVAILABLE', error });
  const retryAt = cached.retryAt as number;
  // Outer inventory caches must retry failed refreshes on the negative lifetime too.
  if (cached.good) return { ...cached.good, freshness: 'stale', expiresAt: new Date(retryAt).toISOString(), diagnostics: [diagnostic(error)] };
  return offlineSnapshot({ fingerprint, now: deps.clock.now(), fallback: env.configuration.fallbackModels() }, { issue: diagnostic(error) });
}

async function probeSnapshot(env: DiscoveryEnv, scope: Scope): Promise<ModelCatalogSnapshot> {
  const { agentId, configuration, probes } = env;
  const { context, deps, signal } = scope;
  const work = () => withModelProbeTimeout({ work: (active) => probes.catalog({ agentId, context, configuration, deps, signal: active }), timeoutMs: probes.timeoutMs({ agentId }) }, { parent: signal });
  const result: ModelProbeResult = await withCatalogPlace({ key: deps, work }, { signal, trace: scope.trace });
  const models = normalizeDiscoveredModels({ models: result.models });
  if (models.length === 0) throw new ModelProbeError('malformed-response');
  const selection = pickSelection({ agentId, context, configSelection: configuredOrRecent(scope.config), result });
  return liveSnapshot({ models, result, fingerprint: scope.fingerprint, selection, fetched: deps.clock.now() });
}

async function configuredSettings({ configuration }: DiscoveryEnv, { context, deps, signal }: Scope) {
  const { configuredSettings: probe, configuredProviders } = configuration;
  // Keep the existing provider-only adapter contract for callers outside the built-in definitions.
  if (!probe && !configuredProviders) return undefined;
  // Older CLIs can lack the command. Preserve discovery and omit unverified evidence.
  try {
    return await withModelProbeTimeout({
      work: async active => {
        const input = { context, deps, signal: active };
        if (probe) return probe(input);
        const providers = await configuredProviders?.(input);
        return providers === undefined ? undefined : { configuredProviders: providers };
      },
      timeoutMs: 2_000,
    }, { parent: signal });
  } catch { return undefined; }
}

/** A provider set up outside the settings files (an environment variable, a CLI login) shows only in
 * the model list. Only a fresh CLI listing is evidence; a disk cache or a stale copy is not. */
function withListedProviders({ configuration }: DiscoveryEnv, listing: ModelCatalogSnapshot, verified: VerifiedModelSettings): VerifiedModelSettings {
  const declared = verified.configuredProviders;
  const live = listing.source === 'cli' && listing.freshness === 'fresh';
  if (!configuration.listingNamesProviders || !declared || !live) return verified;
  const known = new Set(declared.map(({ id }) => id));
  const listed = listing.models.flatMap(({ id }) => id.includes('/') ? [id.slice(0, id.indexOf('/'))] : []);
  const added = [...new Set(listed)].filter(id => !known.has(id)).map(id => ({ id, source: 'cli' as const }));
  return { ...verified, configuredProviders: [...declared, ...added].sort((a, b) => a.id.localeCompare(b.id)) };
}

/** Earlier evidence carried past a failed settings probe. Listing-derived IDs are dropped unless this
 * snapshot is a fresh one, since a failed listing says nothing about which providers exist. */
function carriedSettings({ configuredProviders, configuredDefaultModel, freshness }: ModelCatalogSnapshot): VerifiedModelSettings {
  return {
    ...(configuredProviders === undefined ? {} : {
      configuredProviders: configuredProviders.filter(({ source }) => freshness === 'fresh' || source === 'config-file'),
    }),
    ...(configuredDefaultModel === undefined ? {} : { configuredDefaultModel }),
  };
}

async function catalogSnapshot(env: DiscoveryEnv, scope: Scope): Promise<ModelCatalogSnapshot> {
  const { deps, cached } = scope;
  try {
    const snapshot = await probeSnapshot(env, scope);
    delete cached.retryAt;
    delete cached.failed;
    return snapshot;
  } catch (error) {
    cached.retryAt = deps.clock.now() + MODEL_NEGATIVE_TTL_MS;
    return failureSnapshot(env, scope, error);
  }
}

async function refresh(env: DiscoveryEnv, scope: Scope): Promise<ModelCatalogSnapshot> {
  const { cached, config } = scope;
  try {
    // Coalesce both probes under the same refresh so warm requests launch neither CLI command.
    const [verified, snapshot] = await Promise.all([configuredSettings(env, scope), catalogSnapshot(env, scope)]);
    // The stale fallback may carry earlier evidence. Prefer this refresh's verified IDs.
    // Use the current settings evidence as a unit, including when a previous default was removed.
    const { configuredProviders: _providers, configuredDefaultModel: _defaultModel, ...catalog } = snapshot;
    const settings = verified ? withListedProviders(env, catalog, verified) : carriedSettings(snapshot);
    const result = { ...catalog, ...recentModel(config), ...settings };
    if (cached.retryAt) cached.failed = result;
    else cached.good = result;
    return result;
  } finally { delete cached.pending; }
}

function observeCachedAnswer({ answer, trace }: { answer: ModelCatalogSnapshot | Promise<ModelCatalogSnapshot>; trace: StartupTrace | undefined },
  _optional: Record<string, never> = {},
): Promise<ModelCatalogSnapshot> | ModelCatalogSnapshot {
  if (answer instanceof Promise) return timeStartupWork({ name: 'model.cache-join', trace, work: () => answer });
  trace?.({ name: 'model.cache-hit', phase: 'point' });
  return answer;
}

/** With nothing cached, a caller that accepts a stale list reads the CLI's own copy before it waits for a pending refresh. */
function readsDiskFirst({ agentId }: DiscoveryEnv, { cached }: Scope): boolean {
  return !cached.good && !cached.failed && DISK_CATALOG_AGENTS.includes(agentId);
}

async function discover({ env, context, deps, signal, force, staleWhileRevalidate, trace }: {
  env: DiscoveryEnv;
  context: ModelDiscoveryContext;
  deps: ModelDiscoveryDeps;
  signal: AbortSignal | undefined;
  force: boolean;
  staleWhileRevalidate: boolean;
  trace: StartupTrace | undefined;
}): Promise<ModelCatalogSnapshot> {
  let state: Awaited<ReturnType<typeof scoped>>;
  try { state = await scoped(env, { context, deps, signal }); }
  catch (error) {
    recordFallback({ port: deps.observability, wanted: 'model-list', used: 'offline', reasonCode: 'CONFIG_UNAVAILABLE', error });
    return offlineSnapshot({ fingerprint: modelLaunchFingerprint({ context }), now: deps.clock.now(), fallback: env.configuration.fallbackModels() }, { issue: diagnostic(error) });
  }
  const now = deps.clock.now();
  const scope: Scope = { context, deps, signal, ...state, cached: deps.cache.get(state.key) || {}, now, trace };
  // A probe already in flight predates the local rejection.
  if (context.rejectedOpenCodeModel && scope.cached.pending) await scope.cached.pending;
  const hit = cachedAnswer({ cached: scope.cached, now }, { force, staleWhileRevalidate });
  const readsDisk = staleWhileRevalidate && readsDiskFirst(env, scope);
  if (hit && !readsDisk) return observeCachedAnswer({ answer: hit, trace });
  // Only await on the disk path: any other await here would let a concurrent caller start a second probe.
  const joined = readsDisk ? await primeFromDisk(env, scope) : undefined;
  if (joined) return joined;
  const pending = refresh(env, scope);
  scope.cached.pending = pending; deps.cache.set(scope.key, scope.cached);
  evictSettledScopes(deps.cache);
  // Explicit rescan still waits for live evidence. Launches retain the scoped last-good
  // catalog while this coalesced, timeout-bounded refresh updates the cache in the background.
  return (staleWhileRevalidate && lastGoodSnapshot(scope.cached, now)) || pending;
}

async function resolveDefault(
  env: DiscoveryEnv,
  { context, catalog, deps, signal }: { context: ModelDiscoveryContext; catalog: ModelCatalogSnapshot; deps: ModelDiscoveryDeps; signal: AbortSignal | undefined },
): Promise<DefaultModelResolution> {
  let state: Awaited<ReturnType<typeof scoped>>;
  try { state = await scoped(env, { context, deps, signal }); } catch { return { status: 'unresolved', reason: 'Launch configuration could not be read.' }; }
  if (state.fingerprint !== catalog.launchFingerprint) return { status: 'unresolved', reason: 'Launch configuration changed; refresh the catalog.' };
  return resolveFromCatalog({ context, catalog, config: state.config, fingerprint: state.fingerprint, resolvedAt: new Date(deps.clock.now()).toISOString() });
}

/** Bind supplied effect ports and probes without loading their native implementations. */
export function createAgentModelDiscovery(
  { agentId, configuration, deps: suppliedDeps, probes }: { agentId: string; configuration: AgentDiscoveryConfiguration; deps: ModelDiscoveryDeps; probes: ModelDiscoveryProbes },
  _optional: Record<string, never> = {},
): AgentModelDiscoveryPort {
  const env: DiscoveryEnv = { agentId, configuration, probes };
  const port: AgentModelDiscoveryPort = {
    async discoverModels({ context }, optional = {}) {
      return inDiscoveryTurn({ agentId, work: () => discover({
        env,
        context,
        deps: optional.deps ?? suppliedDeps,
        signal: optional.signal,
        force: optional.force === true,
        staleWhileRevalidate: optional.staleWhileRevalidate === true,
        trace: optional.startupTrace,
      }) });
    },
    async resolveDefaultModel({ context, catalog }, { signal, deps = suppliedDeps } = {}): Promise<DefaultModelResolution> {
      return inDiscoveryTurn({ agentId, work: () => resolveDefault(env, { context, catalog, deps, signal }) });
    },
  };
  return port;
}
export function offlineSnapshot({ fingerprint, now, fallback }: { fingerprint: string; now: number; fallback: readonly RuntimeModelOption[] }, { issue }: { issue?: ModelCatalogSnapshot['diagnostics'][number] | undefined } = {}): ModelCatalogSnapshot {
  return { models: normalizeDiscoveredModels({ models: fallback }), source: 'offline-fallback', freshness: 'offline-fallback', fetchedAt: new Date(now).toISOString(), expiresAt: new Date(now + MODEL_NEGATIVE_TTL_MS).toISOString(), coverage: 'configured', launchFingerprint: fingerprint, diagnostics: issue ? [issue] : [] };
}
/** Hosts may supply either discovery port independently; static definitions need no probes. */
export type ModelDiscoveryDefinition = Partial<AgentModelDiscoveryPort> & {
  id?: string;
  fallbackModels?: readonly RuntimeModelOption[];
  defaultModelEnvVar?: string;
  supportsCustomModel?: boolean;
  keepsSavedModel?: boolean;
  validateLaunchModel?: NonNullable<RuntimeAgentDef['validateLaunchModel']>;
  supportsConcreteModelSelection?: boolean;
  reasoningOptions?: RuntimeReasoningOption[];
  defaultReasoning?: string;
  reasoningInModelId?: NonNullable<RuntimeAgentDef['reasoningInModelId']>;
};
/** The definition's declared env default, trimmed; undefined when unset or blank. */
function configuredDefault(def: ModelDiscoveryDefinition, context: ModelDiscoveryContext): string | undefined {
  return (def.defaultModelEnvVar && context.env[def.defaultModelEnvVar]?.trim()) || undefined;
}
async function staticDiscover({ def, context, deps }: { def: ModelDiscoveryDefinition; context: ModelDiscoveryContext; deps: ModelDiscoveryDeps }): Promise<ModelCatalogSnapshot> {
  const catalog = offlineSnapshot({ fingerprint: modelLaunchFingerprint({ context }), now: deps.clock.now(), fallback: def.fallbackModels || [] });
  // Static hosts used their first concrete fallback before discovery existed. Preserve
  // that contract while letting a declared env default or explicit selection take precedence.
  const selection = context.model || context.resumedModelId || configuredDefault(def, context) || catalog.models.find(row => row.identityKind === 'concrete')?.id;
  return { ...catalog, ...(selection ? { defaultSelectionId: selection } : {}) };
}
async function staticResolve({ def, context, catalog, deps }: { def: ModelDiscoveryDefinition; context: ModelDiscoveryContext; catalog: ModelCatalogSnapshot; deps: ModelDiscoveryDeps }): Promise<DefaultModelResolution> {
  if (missingResumedModel(context)) return RESUMED_MODEL_REQUIRED;
  const configured = configuredDefault(def, context);
  const selection = context.model || context.resumedModelId || configured || catalog.defaultSelectionId;
  if (!selection) return { status: 'unresolved', reason: NO_CONCRETE_EVIDENCE };
  // A host's declared env default is authoritative even when its static hints lag behind.
  const id = rowEvidence(findRow(catalog.models, selection)) || (configured === selection ? configured : undefined);
  if (!isConcreteId(id)) return { status: 'unresolved', selectionId: selection, reason: NO_CONCRETE_EVIDENCE };
  return { status: 'resolved', id, selectionId: selection, source: configured === selection ? 'config-file' : catalog.source,
    resolvedAt: new Date(deps.clock.now()).toISOString(), launchFingerprint: catalog.launchFingerprint };
}
export function modelDiscoveryForDef(
  { def, deps: suppliedDeps }: { def: ModelDiscoveryDefinition; deps: ModelDiscoveryDeps },
  _optional: Record<string, never> = {},
): AgentModelDiscoveryPort {
  return {
    discoverModels: def.discoverModels?.bind(def) || (async ({ context }, { deps = suppliedDeps } = {}) => staticDiscover({ def, context, deps })),
    resolveDefaultModel: def.resolveDefaultModel?.bind(def) || (async ({ context, catalog }, { deps = suppliedDeps } = {}) => staticResolve({ def, context, catalog, deps })),
  };
}
export type CatalogLaunchSelection = 'prefer-listed' | 'require-listed';
export interface ModelLaunchOptions {
  /** A fresh CLI launch may leave an unresolved default to the executable. */
  allowCliDefault?: boolean;
  signal?: AbortSignal;
  startupTrace?: StartupTrace | undefined;
  /** Match an explicit model ID exactly, optionally falling back to the first concrete row. */
  catalogSelection?: CatalogLaunchSelection;
}

export class CatalogModelUnavailableError extends Error {
  readonly code = 'AGENT_MODEL_UNRESOLVED';
  constructor(readonly model: string) {
    super(`The catalog does not list model "${model}".`);
  }
}

/** Select from rows a caller already discovered, preserving a listed alias as the launch ID. */
export function selectCatalogLaunchModel(
  { preferred, models }: { preferred: string; models: readonly { id: string; identityKind?: string }[] },
  { catalogSelection = 'prefer-listed' }: { catalogSelection?: CatalogLaunchSelection } = {},
): string {
  // Match IDs byte for byte. Labels, aliases' resolved IDs and casing do not establish a catalog match.
  if (models.some(row => row.id === preferred)) return preferred;
  if (catalogSelection === 'require-listed') throw new CatalogModelUnavailableError(preferred);
  return models.find(row => row.identityKind === 'concrete')?.id ?? preferred;
}

function launchResolution({ def, context, catalog, deps, discovery }: {
  def: ModelDiscoveryDefinition; context: ModelDiscoveryContext; catalog: ModelCatalogSnapshot;
  deps: ModelDiscoveryDeps; discovery: AgentModelDiscoveryPort;
}, { catalogSelection, ...optional }: ModelLaunchOptions): Promise<DefaultModelResolution> {
  const preferred = context.model;
  // The configured selection policy applies to explicit pins only. Resumption and defaults use their usual resolution.
  if (preferred && catalogSelection && !(isOpenCodeAgent(def.id) && catalogSelection === 'prefer-listed')) {
    const id = selectCatalogLaunchModel({ preferred, models: catalog.models }, { catalogSelection });
    return Promise.resolve(launchEvidence({ id, preferred, catalog, deps, source: catalogEvidenceSource(catalog, id) }));
  }
  // Custom input is allowed unless the definition explicitly disables it: an unlisted user ID is already
  // the intended launch value. Never substitute a catalog default or reinterpret its spelling.
  if (preferred && takesUnlistedId(def) && !catalog.models.some(row => row.id === preferred)) {
    return Promise.resolve(launchEvidence({ id: preferred, preferred, catalog, deps, source: 'config-file' }));
  }
  return discovery.resolveDefaultModel({ context, catalog }, { ...optional, deps });
}

function catalogEvidenceSource(catalog: ModelCatalogSnapshot, id: string) {
  return catalog.models.some(row => row.id === id) ? catalog.source : 'config-file';
}

function launchEvidence({ id, preferred, catalog, deps, source }: {
  id: string; preferred: string; catalog: ModelCatalogSnapshot; deps: ModelDiscoveryDeps;
  source: Extract<DefaultModelResolution, { status: 'resolved' }>['source'];
}): DefaultModelResolution {
  return { status: 'resolved', id, selectionId: preferred, source,
    resolvedAt: new Date(deps.clock.now()).toISOString(), launchFingerprint: catalog.launchFingerprint };
}

/** The catalog a launch is checked against. A definition that validates model membership reads the
 * last-good list first, so an expired cache does not delay the launch; a list that refuses the model is
 * checked once against a current one before the launch is refused. */
async function launchCatalog({ def, context, deps, discovery, probeOptions }: {
  def: ModelDiscoveryDefinition; context: ModelDiscoveryContext; deps: ModelDiscoveryDeps;
  discovery: AgentModelDiscoveryPort; probeOptions: Omit<ModelLaunchOptions, 'catalogSelection'>;
}, { catalogSelection }: Pick<ModelLaunchOptions, 'catalogSelection'>): Promise<ModelCatalogSnapshot> {
  if (isOpenCodeAgent(def.id) && !openCodePin(context)) {
    try {
      const listing = await discovery.discoverModels({ context }, { ...probeOptions, deps, force: true, staleWhileRevalidate: false });
      return currentOffers(listing, context, deps);
    } catch {
      probeOptions.signal?.throwIfAborted();
      throw new RuntimeSelectionError(OPENCODE_NO_FREE_MODEL);
    }
  }
  const read = (staleWhileRevalidate: boolean) => discovery.discoverModels({ context }, { ...probeOptions, deps, staleWhileRevalidate });
  // Exact matching, or a definition that validates explicit model membership and refused the last-good
  // list, needs the current scoped catalog.
  if (catalogSelection === 'require-listed') return read(false);
  const lastGood = await read(true);
  const refused = context.model && def.validateLaunchModel?.({ model: context.model, catalog: lastGood });
  return refused ? read(false) : lastGood;
}

type LaunchModelRequest = { def: ModelDiscoveryDefinition; context: ModelDiscoveryContext; deps: ModelDiscoveryDeps; effort?: string | undefined };
type LaunchModel = { model: string; catalog: ModelCatalogSnapshot; resolution: DefaultModelResolution; effort?: string };

/** Resolve against the actual launch scope, pinning the same ID shown by the picker. A run is waiting on
 * the answer, so its agent's probes go ahead of every other agent's until it has one. */
export function resolveModelForLaunch(required: LaunchModelRequest, optional: ModelLaunchOptions = {}): Promise<LaunchModel> {
  const { id: agentId } = required.def;
  const work = () => {
    if (!isOpenCodeAgent(agentId)) return resolveLaunchModel(required, optional);
    const { model, ...rest } = required.context;
    const context = model && model !== 'default' ? required.context : rest;
    return resolveLaunchModel({ ...required, context }, optional);
  };
  return agentId === undefined ? work() : withAgentTurn({ agentId, work }, { signal: optional.signal });
}

function unresolvedLaunch({ def, context, effort }: LaunchModelRequest, catalog: ModelCatalogSnapshot,
  resolution: Extract<DefaultModelResolution, { status: 'unresolved' }>, options: ModelLaunchOptions): LaunchModel {
  if (isOpenCodeAgent(def.id)) throw new RuntimeSelectionError(OPENCODE_NO_FREE_MODEL);
  const requested = context.model || context.resumeSessionId || context.resumedModelId;
  if (!(options.allowCliDefault ?? Boolean(effort)) || requested || options.catalogSelection) {
    throw new Error(resolution.reason);
  }
  const agent = { ...def, models: catalog.models, defaultModelResolution: resolution };
  const refusal = validateRuntimeModelSelection({ agent, agentId: def.id ?? 'runtime', effort }, { allowCliDefault: true });
  if (refusal) throw new RuntimeSelectionError(refusal);
  return { model: 'default', catalog, resolution, ...(effort ? { effort } : {}) };
}

async function resolveLaunchModel({ def, context, deps, effort }: LaunchModelRequest, optional: ModelLaunchOptions): Promise<LaunchModel> {
  if (def.supportsConcreteModelSelection === false) throw new Error('This CLI cannot pin a concrete starting model.');
  const discovery = modelDiscoveryForDef({ def, deps });
  const { catalogSelection, ...probeOptions } = optional;
  const catalog = await launchCatalog({ def, context, deps, discovery, probeOptions }, catalogSelection ? { catalogSelection } : {});
  checkLaunchModel({ def, model: context.model, catalog });
  const pinned = unverifiedPin({ def, model: context.model, catalog }, optional);
  if (pinned) return unverifiedLaunch({ def, pinned, catalog, deps, effort });
  const resolution = await launchResolution({ def, context, catalog, deps, discovery }, optional);
  if (resolution.status !== 'resolved') return unresolvedLaunch({ def, context, deps, effort }, catalog, resolution, optional);
  const launchEffort = launchEffortFor({ def, catalog, resolution, effort }, { selectedFromCatalog: Boolean(catalogSelection && context.model) });
  const model = launchModelId({ context, catalog, resolution });
  return { model, catalog, resolution, ...(launchEffort ? { effort: launchEffort } : {}) };
}
/** Free text is offered, or the definition keeps saved ids without offering it. */
function takesUnlistedId(def: ModelDiscoveryDefinition): boolean {
  return def.supportsCustomModel !== false || def.keepsSavedModel === true;
}

function checkLaunchModel({ def, model, catalog }: { def: ModelDiscoveryDefinition; model: string | undefined; catalog: ModelCatalogSnapshot }): void {
  // Definitions can preserve generic custom IDs while requiring evidence for their native identifiers.
  if (model === undefined) return;
  const refusal = def.validateLaunchModel?.({ model, catalog });
  if (refusal) throw new RuntimeSelectionError(refusal);
}

/** A failed probe leaves only packaged hints, which can neither confirm nor rule out a pin, so the CLI
 * gets it unchanged and refuses it itself. Definitions that disable custom input, and callers that require
 * a listed model, still reject unlisted IDs. */
function unverifiedPin({ def, model, catalog }: { def: ModelDiscoveryDefinition; model: string | undefined; catalog: ModelCatalogSnapshot },
  { catalogSelection }: Pick<ModelLaunchOptions, 'catalogSelection'>,
): string | undefined {
  // Without a diagnostic no probe failed: a static definition's declared list is its whole catalog.
  if (catalog.freshness !== 'offline-fallback' || catalog.diagnostics.length === 0) return undefined;
  const takesUnlisted = takesUnlistedId(def) && catalogSelection !== 'require-listed';
  const accepted = takesUnlisted || catalog.models.some(row => row.id === model);
  return accepted ? model : undefined;
}

function unverifiedLaunch({ def, pinned, catalog, deps, effort }: {
  def: ModelDiscoveryDefinition; pinned: string; catalog: ModelCatalogSnapshot; deps: ModelDiscoveryDeps; effort: string | undefined;
}) {
  const resolution = launchEvidence({ id: pinned, preferred: pinned, catalog, deps, source: catalog.source });
  // Hints cannot refute an explicit effort either; only an empty or legacy one gets the default level.
  const launchEffort = normalizeReasoningSelection({ agent: def, model: catalog.models.find(row => row.id === pinned), effort });
  return { model: pinned, catalog, resolution, ...(launchEffort ? { effort: launchEffort } : {}) };
}

function launchModelId({ context, catalog, resolution }: {
  context: ModelDiscoveryContext; catalog: ModelCatalogSnapshot; resolution: Extract<DefaultModelResolution, { status: 'resolved' }>;
}): string {
  // The launch may preserve the alias while resolution retains concrete evidence for effort validation.
  if (context.launchPolicy !== 'preserve-or-first-concrete' || !resolution.selectionId) return resolution.id;
  const selected = findRow(catalog.models, resolution.selectionId);
  return selected?.identityKind === 'alias' ? selected.id : resolution.id;
}
/** The effort level a launch runs at, or a refusal when the caller named a level the model does not offer. */
function launchEffortFor({ def, catalog, resolution, effort }: { def: ModelDiscoveryDefinition; catalog: ModelCatalogSnapshot; resolution: Extract<DefaultModelResolution, { status: 'resolved' }>; effort: string | undefined },
  { selectedFromCatalog }: { selectedFromCatalog: boolean },
): string | undefined {
  // A missing or legacy effort ('default', 'max', ...) launches at the model's own default level,
  // named explicitly, so the argv always says which level the run gets.
  const agent = { ...def, models: catalog.models, defaultModelResolution: resolution };
  const model = catalog.models.find(row => row.id === resolution.id);
  const launchEffort = normalizeReasoningSelection({ agent, model, effort });
  // Only a caller's own explicit level is validated: a derived default is an offered level by
  // construction, and a custom model outside the catalog still launches at the agent's default.
  if (launchEffort && launchEffort === effort?.trim()) {
    const agentId = def.id ?? 'runtime';
    // A listed alias has already passed ID validation and can advertise its own reasoning levels.
    const refusal = selectedFromCatalog && model
      ? catalogEffortRefusal({ agent, model, agentId, effort: launchEffort })
      : validateRuntimeModelSelection({ agent, agentId, modelId: resolution.id, effort: launchEffort });
    if (refusal) throw new RuntimeSelectionError(refusal);
  }
  return launchEffort;
}


function catalogEffortRefusal({ agent, model, agentId, effort }: Parameters<typeof modelReasoningOptions>[0]
  & { agentId: string; effort: string }): string | null {
  const levels = modelReasoningOptions({ agent, model });
  // Preserve the exact model ID while rejecting effort values outside its advertised levels.
  if (levels.some(level => level.id === effort)) return null;
  return `Unknown effort '${effort}' for '${agentId}'. Available effort levels: ${levels.map(level => level.id).join(', ')}.`;
}
