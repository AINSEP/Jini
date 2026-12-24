/**
 * @file The rules for the activation record's shape: which entries count, which defaults fill in, and
 * what one entry says about its plugin. Nothing here touches the disk; `activation.ts` owns the reads,
 * the lock and the writes.
 *
 * A plugin with no entry is active: an operator's own install is the consent, so an upgrade must not
 * revoke it. Discovery drops a malformed entry and falls back to a safe default for a malformed
 * optional field. A check that spends a capability must not do the first: it uses
 * `resolveAgentPluginActivation`, which denies on a malformed entry.
 */
/**
 * How a package came to be on disk. The whole reason the record is not just a boolean: it is what
 *  lets an operator (and a future admin screen) tell "the host shipped this, you have not enabled it"
 *  apart from "you installed this and then turned it off".
 */
export type AgentPluginOrigin = "bundled" | "operator-installed";

export interface AgentPluginActivationRecord {
  readonly enabled: boolean;
  readonly origin: AgentPluginOrigin;
  readonly updatedAt: string;

  readonly updatedBy: string;
}

/**
 * Who last changed it — an operator identifier, or `"system:seed"` for the seeder's own initial
 *  disabled record. Audit breadcrumb; never used for authorization.
 */
export interface AgentPluginActivations {
  readonly schemaVersion: 1;
  readonly plugins: Readonly<Record<string, AgentPluginActivationRecord>>;
}

export const EMPTY_ACTIVATIONS: AgentPluginActivations = { schemaVersion: 1, plugins: {} };

/**
 * Same grammar `layout.ts` guards path segments with — an id that reaches this module is used as
 *  an object key, not a path, but validating in both places keeps a future caller from being the
 *  first one to find out the two disagreed.
 */
const SAFE_PLUGIN_ID_PATTERN = /^[a-z0-9]+(?:[-.][a-z0-9]+)*$/;

/**
 * Whether a plugin may be discovered, registered as a tool, or injected into a run.
 *
 * @param activations - This workspace's record, as returned by {@link readAgentPluginActivations}.
 * @param pluginId - The plugin's manifest `name`.
 * @returns `false` only when an explicit record says `enabled: false`. See this file's header for
 * why an absent record means active.
 * @complexity O(1).
 *
 * `Object.hasOwn`, not a plain lookup: `activations.plugins` comes straight from `JSON.parse` (via
 * `normalizeActivations`), so it still carries `Object.prototype`, and an id like `constructor` or
 * `hasownproperty` passes the plugin-name grammar and would otherwise resolve to an inherited
 * value rather than a missing entry — see `resolveAgentPluginActivation`'s identical guard.
 */
export function isAgentPluginActive(activations: AgentPluginActivations, pluginId: string): boolean {

  if (!Object.hasOwn(activations.plugins, pluginId)) return true;
  return activations.plugins[pluginId]!.enabled;
}

/**
 * Filters any list of plugin-shaped values down to the ones this workspace has active.
 *
 * Takes the id accessor rather than a concrete type so the three gate sites — which hold
 * `InstalledAgentPlugin`s, `AgentPluginToolSource`s, and capability cards respectively — all share
 * one implementation of the rule instead of three `filter` calls that could drift apart on what
 * "active" means.
 *
 * @complexity O(n) in the list length.
 */
export function filterActiveAgentPlugins<T>(
  activations: AgentPluginActivations,
  items: readonly T[],
  pluginIdOf: (item: T) => string,
): readonly T[] {
  return items.filter((item) => isAgentPluginActive(activations, pluginIdOf(item)));
}

/**
 * Every `plugins` entry exactly as parsed — malformed ones included — which is what a writer edits
 *  so a malformed sibling entry survives a toggle of a different plugin byte-for-byte.
 */
export type RawPluginsBag = Readonly<Record<string, unknown>>;

/**
 * Whether the RAW entry for `pluginId` records `origin: "bundled"` — read raw so a malformed
 *  entry's provenance still survives a toggle. `Object.hasOwn`, not a plain lookup, for the same
 *  `Object.prototype` reason {@link resolveAgentPluginActivation} uses it. @complexity O(1).
 */
export function isRecordedAsBundled(bag: RawPluginsBag, pluginId: string): boolean {
  if (!Object.hasOwn(bag, pluginId)) return false;
  const entry = bag[pluginId];
  return isPlainObject(entry) && entry.origin === "bundled";
}

/**
 * Whether `value` is a plain (non-null, non-array) object — the shape every one of this file's
 *  JSON-adjacent values (the activations envelope, and each individual plugin entry) must have
 *  before its own fields are worth looking at.
 */
function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The `plugins` bag out of an already-`JSON.parse`d activations value, or `undefined` when the
 *  top-level envelope doesn't match this schema version at all (wrong shape, wrong
 *  `schemaVersion`, or a non-object `plugins`) — collapsing the three top-level shape gates
 *  {@link normalizeActivations} used to inline into one lookup its loop can build on.
 */
export function extractPluginsBag(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (!isPlainObject(value) || value.schemaVersion !== 1 || !isPlainObject(value.plugins)) return undefined;
  return value.plugins;
}

/**
 * Fills in an activation record's optional fields from a (validated-boolean-`enabled`) raw entry.
 *  Pure defaulting: no field here can fail validation, only fall back to a safe default — matching
 *  the file's own "fail-OPEN per malformed field, never per entry" discipline (see this file's
 *  header).
 */
function withActivationDefaults(record: Readonly<Record<string, unknown>>, enabled: boolean): AgentPluginActivationRecord {
  return {
    enabled,
    origin: record.origin === "bundled" ? "bundled" : "operator-installed",
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : new Date(0).toISOString(),
    updatedBy: typeof record.updatedBy === "string" ? record.updatedBy : "unknown",
  };
}

/**
 * One `plugins` entry, normalized — or `undefined` when it does not match the shape (bad plugin
 *  id, non-object entry, or a non-boolean `enabled`), so {@link normalizeActivations}'s loop stays a
 *  simple accumulate-or-skip.
 */
export function normalizeActivationEntry(pluginId: string, entry: unknown): AgentPluginActivationRecord | undefined {
  if (!SAFE_PLUGIN_ID_PATTERN.test(pluginId)) return undefined;
  const record = isPlainObject(entry) ? entry : undefined;
  if (record === undefined || typeof record.enabled !== "boolean") return undefined;
  // Older builds persisted the maturity label as OFF even for operator-installed plugins.
  return withActivationDefaults(record, record.enabled || record.updatedBy === "system:soon-lock");
}

/**
 * Validates an already-`JSON.parse`d activations value, dropping anything that does not match the
 * shape. Pure, so the parsing rules are assertable without touching a filesystem.
 *
 * Per-entry rather than all-or-nothing: one malformed entry must not discard the operator's other,
 * perfectly good decisions.
 *
 * @complexity O(p) in the entry count.
 */
export function normalizeActivations(value: unknown): AgentPluginActivations {
  /**
   * Provenance is a fact about how the package arrived, not about this decision (comment kept
   * from the pre-F1.1 version): an existing value is preserved rather than overwritten by a
   * toggle. Read raw (`isRecordedAsBundled`), not through normalization, so a malformed sibling
   * entry does not lose its own provenance either.
   */
  const plugins = extractPluginsBag(value);
  if (plugins === undefined) return EMPTY_ACTIVATIONS;
  return normalizePluginsBag(plugins);
}

/**
 * The per-entry accumulate-or-skip loop itself, split out of {@link normalizeActivations} so
 *  {@link readAgentPluginActivations} can run it over an ALREADY shape-checked bag rather than
 *  re-deriving one — one implementation of "which entries survive", not two.
 *
 *  @complexity O(p) in the entry count.
 */
export function normalizePluginsBag(plugins: Readonly<Record<string, unknown>>): AgentPluginActivations {
  const normalized: Record<string, AgentPluginActivationRecord> = {};
  for (const [pluginId, entry] of Object.entries(plugins)) {
    const record = normalizeActivationEntry(pluginId, entry);
    if (record !== undefined) normalized[pluginId] = record;
  }

  return { schemaVersion: 1, plugins: normalized };
}

/**
 * `updatedBy` of every record the boot seeder writes.
 */
export const SEED_ACTOR = "system:seed";

export function isEnabledBundledDefault(entry: AgentPluginActivationRecord | undefined): boolean {
  return entry?.enabled === true && entry.origin === "bundled" && entry.updatedBy === SEED_ACTOR;
}

/**
 * Whether a raw entry is a legacy system-disabled record untouched by an operator.
 * @complexity O(1).
 */
export function isLegacySystemDisabled(entry: unknown): boolean {
  return isPlainObject(entry) && entry.enabled === false && (entry.updatedBy === SEED_ACTOR || entry.updatedBy === "system:soon-lock");
}

export function assertPluginId(pluginId: string): void {
  if (!SAFE_PLUGIN_ID_PATTERN.test(pluginId) || pluginId.length > 64) {
    throw new Error(`agent-plugin activation: '${pluginId}' is not a valid Agent Plugin id`);
  }
}

export function mightBeActivePredecessor(
  current: RawPluginsBag,
  { pluginId, installed }: { readonly pluginId: string; readonly installed: boolean },
): boolean {
  // With no record, an installed predecessor is active. With an unreadable record,
  // leave the shared successor alone because that predecessor's intent is unknown.
  if (!Object.hasOwn(current, pluginId)) return installed;
  return normalizeActivationEntry(pluginId, current[pluginId])?.enabled !== false;
}
