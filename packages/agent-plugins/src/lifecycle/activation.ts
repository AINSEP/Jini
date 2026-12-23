/**
 * @file Per-workspace Agent Plugin activation, separate from the host-plugin runtime's table.
 * Package presence is consent only for operator installs. The seeder records bundled packages
 * disabled before they may be spent; no-overwrite preserves an operator's decision across boots.
 * No activation entry means active for operator-installed packages so upgrades do not revoke
 * consent already given. Removing a bundled record recreates its disabled seed on the next boot.
 *
 * Discovery may collapse unreadable/malformed records to empty so one corrupt byte cannot hide
 * every installed plugin. Spending a capability (tool invocation or prompt injection) instead uses
 * resolveAgentPluginActivation: no file/missing entry is active, but an unreadable file or malformed
 * target entry is undetermined and denied. The caller records/logs that denial so it is visible.
 * Writers never rewrite what they could not read: read the strict RAW bag, refuse unreadable files
 * and malformed target entries, and preserve every unrelated entry, including malformed ones.
 * Normalizing before a rewrite could erase a disabled/undetermined decision and silently reactivate
 * its plugin. A corrupt activation file makes seeding fail rather than install around the fault.
 *
 * Filesystem state stays under layout.ts's tenant-isolated workspace root. Discovery, registration
 * and injection already receive that layout; adding a database handle would add a repository and
 * cross-process freshness dependency. The other plugin system has a distinct format and lifecycle.
 *
 * Concurrency: serialize workspace writes in-process for FIFO order, then take the shared platform
 * exclusive file lock before the strict read and hold it through publication. Exported functions
 * must not re-enter a chain/lock callback: they would wait on authority they already hold.
 * Private writeActivationDecision permits bundled-record writes without that reentrancy hazard.
 * Unique temp files plus write/rename prevent partial reads; fsync before rename and best-effort
 * directory fsync keep a power loss from publishing an empty activation file.
 *
 * Residual limits: installing before the inactive record is committed leaves a crash window; lock
 * preflight narrows it but cannot remove it. The assertHeld/rename gap is not an atomic ownership
 * check. Network filesystems and copied lock files need host handling; killed writers can leave
 * unswept activations.json.tmp-* files. See the lock adapter below for stale/timeout budgets and
 * authority checks.
 */
/** Effects are supplied per host context.
 * Kernel exclusive create chooses one writer. The shared platform lock binds ownership to
 * a unique token and inode/device, verifies unchanged bytes/mtime before stale removal, and
 * never treats a permission failure as proof of a dead pid. No heartbeat extends the explicit
 * 10-second stale budget; a longer live operation can lose authority and must check assertHeld
 * before publication. The shared fixed polling replaces local jitter; activation keeps its
 * 15-second timeout, timed on the clock port's monotonic reading so a wall-clock jump can neither
 * end nor stretch the wait (stale age stays on wall time, matching lock-file mtimes), and
 * translates shared errors into busy. A stale/dead holder can lose authority; a writer that cannot
 * acquire within 15 seconds or loses the lock before rename reports busy and publishes nothing.
 */
import path from "node:path";
import { errorMessageOf } from "@jini-ai/core/primitives";
import {
  FileLockLostError,
  FileLockTimeoutError,
  type FileLockHolder,
  type HeldFileLock,
} from "@jini-ai/core/contracts/runtime";
import type { AgentPluginLifecyclePorts } from "./ports.js";
import {
  SCOPE_ACTIVATIONS_FILENAME,
  assertPluginScope,
  disabledPluginIds,
  readScopesStrict,
  removePluginFromScopes,
  switchPluginForScope,
  type AgentPluginScopes,
} from "./scope-activation.js";

/**
 * Where a workspace's activation record lives, relative to its own agent-plugin root.
 */
export const ACTIVATIONS_FILENAME = "activations.json";

/**
 * The cross-process lock every writer below takes before touching {@link ACTIVATIONS_FILENAME} —
 *  see this file's header, "Concurrency", ACROSS processes.
 */
export const ACTIVATIONS_LOCK_FILENAME = `${ACTIVATIONS_FILENAME}.lock`;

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

/**
 * A WRITER (or the strict provenance read) found the activations file present but unreadable, and
 *  refused rather than rewrite it — see this file's header, "Writers never rewrite what they could
 *  not read". `message` names the host path: keep it in a server-side log, never in a model- or
 *  user-facing payload.
 */
export class AgentPluginActivationsUnreadableError extends Error {
  readonly filePath: string;
  readonly reason: string;
  constructor({ filePath, reason }: { readonly filePath: string; readonly reason: string }) {
    super(
      `agent-plugin activation: ${reason} (${filePath}). The file was left untouched and nothing was written, so no ` +
        "recorded enable/disable decision was lost. Until it is repaired, this workspace's Agent Plugin tool calls " +
        "and plugin-pinned runs are refused, and no Agent Plugin can be enabled, disabled, seeded or uninstalled. " +
        "To recover, fix the JSON by hand; or stop the host, move the file aside and start the host again — bundled plugins " +
        "are then recorded as disabled again, but every operator-installed plugin you had disabled starts enabled " +
        "and must be disabled again.",
    );
    this.filePath = filePath;
    this.reason = reason;
    this.name = "AgentPluginActivationsUnreadableError";
  }
}

/**
 * A WRITER could not take (or lost) the cross-process write lock in time — see this file's header,
 *  "Concurrency", ACROSS processes, and `packages/platform/src/fs/file-lock.ts`. `lost: true` means the lock WAS
 *  acquired but was judged stale by another process before this writer's own rename; `lost: false`
 *  means the initial acquisition itself timed out. Either way NOTHING was written. `message` names
 *  the host lock path: keep it in a server-side log, never in a model- or user-facing payload.
 */
export class AgentPluginActivationsBusyError extends Error {
  readonly lockPath: string;
  readonly holder: FileLockHolder | undefined;
  readonly lost: boolean;
  constructor({ lockPath, holder, lost }: { readonly lockPath: string; readonly holder: FileLockHolder | undefined; readonly lost: boolean }) {
    const holderNote = holder !== undefined ? ` — held by pid ${holder.pid} on ${holder.hostname} since ${holder.acquiredAt}` : " — holder unknown";
    super(
      (lost
        ? `agent-plugin activation: lost the write lock (${lockPath}) before committing — another process judged it stale`
        : `agent-plugin activation: could not take the write lock (${lockPath}) within 15s` + holderNote) +
        ". Nothing was written, so no recorded enable/disable decision was changed. This clears by itself when the other " +
        "host process (server, agent daemon, or the agent-plugin:activation CLI) finishes; a lock left by a crashed " +
        "process is removed automatically once that process is gone or the lock is older than 10s. If it persists, stop " +
        `every host process for this workspace and delete ${lockPath}.`,
    );
    this.lockPath = lockPath;
    this.holder = holder;
    this.lost = lost;
    this.name = "AgentPluginActivationsBusyError";
  }
}

/**
 * One plugin's activation state, or the explicit third answer the other two readers cannot give:
 *  the operator's decisions could not be established at all.
 */
export type AgentPluginActivationVerdict =
  | { readonly verdict: "active" }
  | { readonly verdict: "inactive" }
  | { readonly verdict: "undetermined"; readonly reason: string };

export interface SetAgentPluginActivationRequired {
  readonly workspaceRoot: string;
  readonly pluginId: string;
  readonly enabled: boolean;

  readonly actor: string;
}

/**
 * Recorded as `updatedBy`. An operator identifier at a real call site.
 */
export interface SetAgentPluginActivationOptional {
  readonly origin?: (AgentPluginOrigin) | undefined;
  readonly now?: ((required: Record<string, never>) => Date) | undefined;
}

/**
 * What {@link enableBundledAgentPluginUnlessOperatorDisabled} found and did.
 */
export type BundledAgentPluginEnableOutcome = "enabled" | "already-enabled" | "left-disabled-by-operator";

export interface DeleteAgentPluginActivationRequired {
  readonly workspaceRoot: string;
  readonly pluginId: string;
}

export interface SetScopeAgentPluginEnabledRequired extends SetAgentPluginActivationRequired {
  /** Opaque host-chosen string; see `scope-activation.ts`. */
  readonly pluginScope: string;
}

type ActivationPorts = Pick<AgentPluginLifecyclePorts, "filesystem" | "fileLock" | "clock" | "ids" | "process" | "onEvent">;
const EMPTY_ACTIVATIONS: AgentPluginActivations = { schemaVersion: 1, plugins: {} };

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
function isAgentPluginActive(activations: AgentPluginActivations, pluginId: string): boolean {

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
function filterActiveAgentPlugins<T>(
  activations: AgentPluginActivations,
  items: readonly T[],
  pluginIdOf: (item: T) => string,
): readonly T[] {
  return items.filter((item) => isAgentPluginActive(activations, pluginIdOf(item)));
}

/**
 * What one workspace's activations file was found to be — the one place the difference between
 * "there is nothing recorded here" and "something is recorded and I cannot read it" survives.
 * {@link readAgentPluginActivations} deliberately discards that difference; the tool gate's
 * {@link resolveAgentPluginActivation} is the reader that needs it.
 */
type ActivationsDocument =
  | { readonly kind: "absent" }
  | { readonly kind: "entries"; readonly entries: Readonly<Record<string, unknown>> }
  | { readonly kind: "unreadable"; readonly reason: string };

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

/**
 * Turns a lock failure from {@link withExclusiveFileLock} into {@link AgentPluginActivationsBusyError};
 *  any other error (including a thrown {@link AgentPluginActivationsUnreadableError} from the read
 *  inside the callback) passes through unchanged. @complexity O(1).
 */
function toActivationsBusyError(lockPath: string, error: unknown): unknown {
  if (error instanceof FileLockTimeoutError) return new AgentPluginActivationsBusyError({ lockPath: lockPath, holder: error.holder, lost: false });
  if (error instanceof FileLockLostError) return new AgentPluginActivationsBusyError({ lockPath: lockPath, holder: undefined, lost: true });
  return error;
}

/**
 * Every `plugins` entry exactly as parsed — malformed ones included — which is what a writer edits
 *  so a malformed sibling entry survives a toggle of a different plugin byte-for-byte.
 */
type RawPluginsBag = Readonly<Record<string, unknown>>;

/**
 * Whether the RAW entry for `pluginId` records `origin: "bundled"` — read raw so a malformed
 *  entry's provenance still survives a toggle. `Object.hasOwn`, not a plain lookup, for the same
 *  `Object.prototype` reason {@link resolveAgentPluginActivation} uses it. @complexity O(1).
 */
function isRecordedAsBundled(bag: RawPluginsBag, pluginId: string): boolean {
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
function extractPluginsBag(value: unknown): Readonly<Record<string, unknown>> | undefined {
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
function normalizeActivationEntry(pluginId: string, entry: unknown): AgentPluginActivationRecord | undefined {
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
function normalizeActivations(value: unknown): AgentPluginActivations {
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
function normalizePluginsBag(plugins: Readonly<Record<string, unknown>>): AgentPluginActivations {
  const normalized: Record<string, AgentPluginActivationRecord> = {};
  for (const [pluginId, entry] of Object.entries(plugins)) {
    const record = normalizeActivationEntry(pluginId, entry);
    if (record !== undefined) normalized[pluginId] = record;
  }

  return { schemaVersion: 1, plugins: normalized };
}

/**
 * Refuse a malformed target entry rather than guessing operator-installed origin. Guessing would
 * defeat bundled uninstall refusal and make seeding confuse a fabricated record with consent.
 * An undetermined entry stays intact. recordBundledAgentPluginIfAbsent reaches this writer only
 * when the target key is genuinely absent, so it does not repair a malformed decision either.
 * @throws {AgentPluginActivationsUnreadableError} The target entry exists but cannot normalize.
 * @complexity O(1).
 */
function assertTargetEntryReadable(workspaceRoot: string, current: RawPluginsBag, pluginId: string): void {
  if (!Object.hasOwn(current, pluginId)) return;
  if (normalizeActivationEntry(pluginId, current[pluginId]) !== undefined) return;
  throw new AgentPluginActivationsUnreadableError({ filePath: path.join(workspaceRoot, ACTIVATIONS_FILENAME), reason: `${ACTIVATIONS_FILENAME} holds an unreadable record for '${pluginId}', so it cannot be safely toggled` });
}

/**
 * `updatedBy` of every record the boot seeder writes.
 */
const SEED_ACTOR = "system:seed";

function isEnabledBundledDefault(entry: AgentPluginActivationRecord | undefined): boolean {
  return entry?.enabled === true && entry.origin === "bundled" && entry.updatedBy === SEED_ACTOR;
}

/**
 * Whether a raw entry is a legacy system-disabled record untouched by an operator.
 * @complexity O(1).
 */
function isLegacySystemDisabled(entry: unknown): boolean {
  return isPlainObject(entry) && entry.enabled === false && (entry.updatedBy === SEED_ACTOR || entry.updatedBy === "system:soon-lock");
}

function assertPluginId(pluginId: string): void {
  if (!SAFE_PLUGIN_ID_PATTERN.test(pluginId) || pluginId.length > 64) {
    throw new Error(`agent-plugin activation: '${pluginId}' is not a valid Agent Plugin id`);
  }
}

/** File-fault messages can name host paths: keep these reasons in server logs,
 * never in model- or user-facing payloads. */
function createActivationsDocumentReader(readFile: ActivationPorts["filesystem"]["readFile"]) {
  /**
   * Reads and shape-checks the activations file once, for both the lenient and strict readers — so the
   * lenient and the strict view can never drift apart on what parses, only on what they do about a
   * fault.
   *
   * @complexity One file read plus one `JSON.parse` in the file's own size.
   *
   * ENOENT — including a workspace root that does not exist yet — is the ordinary never-recorded
   * state, not a fault. Anything else (EACCES, ENOTDIR, EIO, EMFILE, ...) is a real failure to
   * read a file that may well hold a decision.
   */
  return async function readActivationsDocument(workspaceRoot: string): Promise<ActivationsDocument> {
    let raw: string;
    try {
      raw = await readFile(path.join(workspaceRoot, ACTIVATIONS_FILENAME), "utf8");
    } catch (error) {

      if (errorCode(error) === "ENOENT") return { kind: "absent" };
      return { kind: "unreadable", reason: `${ACTIVATIONS_FILENAME} could not be read (${errorMessageOf({ error })})` };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return { kind: "unreadable", reason: `${ACTIVATIONS_FILENAME} is not valid JSON (${errorMessageOf({ error })})` };
    }

    const entries = extractPluginsBag(parsed);
    if (entries === undefined) {
      return { kind: "unreadable", reason: `${ACTIVATIONS_FILENAME} is not a schemaVersion 1 activations document` };
    }
    return { kind: "entries", entries };
  };
}

/**
 * Read phase: the lenient discovery read and the strict reads every writer and the tool gate use,
 * all over one shape-checked document read. No lock is taken here; writers call the strict read
 * only inside their own locked turn.
 */
function createActivationReads(args: { readonly ports: ActivationPorts }, _optional: Record<string, never> = {}) {
  const { ports } = args;
  const readActivationsDocument = createActivationsDocumentReader(ports.filesystem.readFile.bind(ports.filesystem));

  /**
   * Reads one workspace's activation record.
   *
   * @param workspaceRoot - `AgentPluginWorkspaceLayout.root`, never an instance-level path.
   * @returns The parsed record, or an empty one when the file does not exist yet — which is the
   * normal state for a workspace that has never installed or been seeded anything.
   * @throws Nothing for a missing, unreadable, malformed, or wrong-version file: all of those return
   * an empty record. That is fail-OPEN, and it is the correct direction here specifically because this
   * reader is used for DISCOVERY only — nothing that SPENDS a capability or WRITES the file uses it
   * — the per-call tool gate and run-start injection both use the
   * fail-CLOSED {@link resolveAgentPluginActivation}, and every writer below reads the strict raw bag
   * and refuses outright on an unreadable file (see this file's header, "Writers never rewrite what
   * they could not read").
   * @complexity O(p) in the recorded plugin count.
   */
  async function readAgentPluginActivations(workspaceRoot: string): Promise<AgentPluginActivations> {
    /**
     * `Object.hasOwn`, not a plain lookup: the bag comes straight from `JSON.parse`, so it still
     * carries `Object.prototype`, and several ids that pass the name grammar (`constructor`,
     * `toString`, ...) would otherwise resolve to an inherited function rather than a missing entry.
     */
    const document = await readActivationsDocument(workspaceRoot);
    return document.kind === "entries" ? normalizePluginsBag(document.entries) : EMPTY_ACTIVATIONS;
  }

  /**
   * The strict read every writer uses: `absent` (no file yet) is an empty bag, same as
   * {@link readAgentPluginActivations}; a file that exists but cannot be read, parsed, or
   * shape-checked refuses instead of folding to empty.
   *
   * @throws {AgentPluginActivationsUnreadableError} The file exists but cannot be read.
   * @complexity One file read plus one `JSON.parse` in the file's own size.
   */
  async function readPluginsBagStrict(workspaceRoot: string): Promise<RawPluginsBag> {
    const document = await readActivationsDocument(workspaceRoot);
    if (document.kind === "unreadable") {
      throw new AgentPluginActivationsUnreadableError({ filePath: path.join(workspaceRoot, ACTIVATIONS_FILENAME), reason: document.reason });
    }
    return document.kind === "entries" ? document.entries : {};
  }

  /**
   * The fail-CLOSED provenance read `uninstall.ts`'s bundled refusal uses in place of the lenient
   * {@link readAgentPluginActivations} — so a corrupt file refuses an uninstall rather than reading as
   * "no bundled record, therefore removable".
   *
   * @throws {AgentPluginActivationsUnreadableError} The file exists but cannot be read.
   * @complexity Same as {@link readPluginsBagStrict}.
   */
  async function isAgentPluginRecordedAsBundled(workspaceRoot: string, pluginId: string): Promise<boolean> {
    return isRecordedAsBundled(await readPluginsBagStrict(workspaceRoot), pluginId);
  }

  /**
   * The fail-CLOSED read of ONE plugin's activation state — see this file's header for why the
   * per-call tool gate needs a third answer that {@link isAgentPluginActive} cannot express.
   *
   * `active` still covers the "absent means active" rule unchanged: no file at all, or a well-formed
   * file that simply has no entry for this plugin. `undetermined` covers only genuine faults — a file
   * that exists but cannot be read, parsed, or shape-checked, or an entry for THIS plugin that fails
   * normalization (a non-object entry, a non-boolean `enabled`). A malformed entry is deliberately NOT
   * treated the way {@link normalizeActivations} treats it for discovery, where dropping it and
   * falling back to "absent, therefore active" is harmless: here that fallback would read a garbled
   * decision as consent.
   *
   * @param workspaceRoot - `AgentPluginWorkspaceLayout.root`, never an instance-level path.
   * @param pluginId - The plugin's manifest `name`.
   * @returns The verdict, with a log-safe reason on `undetermined`.
   * @throws Nothing — every failure is folded into `undetermined`.
   * @complexity One file read plus O(1) lookup.
   */
  async function resolveWorkspaceActivation(workspaceRoot: string, pluginId: string): Promise<AgentPluginActivationVerdict> {
    return (await resolveAgentPluginActivations(workspaceRoot))(pluginId);
  }

  /** {@link resolveWorkspaceActivation} for many ids from one read of the file. */
  async function resolveAgentPluginActivations(workspaceRoot: string): Promise<(pluginId: string) => AgentPluginActivationVerdict> {
    const document = await readActivationsDocument(workspaceRoot);
    return pluginId => {
      if (document.kind === "unreadable") return { verdict: "undetermined", reason: document.reason };
      if (document.kind === "absent") return { verdict: "active" };

      if (!Object.hasOwn(document.entries, pluginId)) return { verdict: "active" };

      const record = normalizeActivationEntry(pluginId, document.entries[pluginId]);
      if (record === undefined) {
        return { verdict: "undetermined", reason: `${ACTIVATIONS_FILENAME} holds an unreadable record for '${pluginId}'` };
      }
      return record.enabled ? { verdict: "active" } : { verdict: "inactive" };
    };
  }

  const readScopeDocument = (workspaceRoot: string): Promise<AgentPluginScopes> =>
    readScopesStrict({ workspaceRoot, readFile: ports.filesystem.readFile.bind(ports.filesystem) });

  /**
   * The plugins switched off for one scope. Workspace-wide switches are not included.
   *
   * @throws {Error} `pluginScope` is empty.
   * @throws {AgentPluginScopeActivationsUnreadableError} The scope record exists but cannot be read.
   * @complexity One file read plus O(p) in that scope's off entries.
   */
  async function readScopeDisabledPlugins(
    { workspaceRoot, pluginScope }: { readonly workspaceRoot: string; readonly pluginScope: string },
  ): Promise<ReadonlySet<string>> {
    assertPluginScope(pluginScope);
    return disabledPluginIds(await readScopeDocument(workspaceRoot), pluginScope);
  }

  /**
   * The workspace verdict first; a scope can only turn an active plugin off. With no scope the
   * scope record is not read at all.
   *
   * @returns `undetermined` also when a scope is given and its record cannot be read.
   * @throws Nothing — every failure is folded into `undetermined`.
   */
  async function resolveAgentPluginActivation(workspaceRoot: string, pluginId: string, pluginScope?: string): Promise<AgentPluginActivationVerdict> {
    const verdict = await resolveWorkspaceActivation(workspaceRoot, pluginId);
    if (verdict.verdict !== "active" || pluginScope === undefined) return verdict;
    try {
      const off = await readScopeDisabledPlugins({ workspaceRoot, pluginScope });
      return off.has(pluginId) ? { verdict: "inactive" } : verdict;
    } catch (error) {
      return { verdict: "undetermined", reason: errorMessageOf({ error }) };
    }
  }

  /**
   * Whether `pluginId`'s record is an operator's own "off" (any disabled record but the seeder's), the
   *  one a conditional enable leaves as it is. A read, no lock: callers that must not race a toggle
   *  hold the plugin lock every switch takes. @complexity Same as {@link readPluginsBagStrict}.
   */
  async function isAgentPluginDisabledByOperator(workspaceRoot: string, pluginId: string): Promise<boolean> {
    const bag = await readPluginsBagStrict(workspaceRoot);
    return Object.hasOwn(bag, pluginId) && normalizeActivationEntry(pluginId, bag[pluginId])?.enabled === false && !isLegacySystemDisabled(bag[pluginId]);
  }

  return { readActivationsDocument, readAgentPluginActivations, readPluginsBagStrict, isAgentPluginRecordedAsBundled, resolveAgentPluginActivation, resolveAgentPluginActivations, isAgentPluginDisabledByOperator, readScopeDocument, readScopeDisabledPlugins };
}

/**
 * Lock phase: the per-workspace in-process chain composed in front of the cross-process file lock.
 * One instance per module, so every writer of a host context shares the same chain.
 */
function createActivationLock(args: { readonly ports: ActivationPorts }, _optional: Record<string, never> = {}) {
  const { ports } = args;
  const mkdir = ports.filesystem.mkdir.bind(ports.filesystem);

  /**
   * Logs a stale lock's removal — server-side only, since the path and pid are host detail.
   *  @complexity O(1).
   */
  function warnStaleActivationsLockRemoved(lockPath: string, holder: FileLockHolder | undefined): void {
    ports.onEvent?.({ event: "stale-activation-lock-removed", message: (
      holder !== undefined
        ? `[agent-plugins] removed a stale activations.json lock left by pid ${holder.pid} on ${holder.hostname} (acquired ${holder.acquiredAt}): ${lockPath}`
        : `[agent-plugins] removed a stale activations.json lock with an unreadable holder: ${lockPath}`
    ) });
  }

  /**
   * The tail of each workspace's in-flight write chain, keyed by resolved root so two spellings of one
   *  directory share a chain. An entry is dropped once its chain drains.
   */
  const pendingActivationWrites = new Map<string, Promise<void>>();

  /**
   * Runs one read-modify-write of a workspace's activations file only after every earlier one in this
   * process has settled — see this file's header, "Concurrency", for the erased-decision race this
   * closes and the cross-process race it does not.
   *
   * A write that throws does not jam the chain: the tail swallows the outcome, and the caller still
   * receives its own rejection.
   *
   * @complexity O(1) bookkeeping, plus waiting for the writes queued ahead of it.
   */
  async function serializeActivationsWrite<T>(workspaceRoot: string, write: () => Promise<T>): Promise<T> {
    const key = path.resolve(workspaceRoot);
    const result = (pendingActivationWrites.get(key) ?? Promise.resolve()).then(write);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    pendingActivationWrites.set(key, tail);
    try {
      return await result;
    } finally {
      if (pendingActivationWrites.get(key) === tail) pendingActivationWrites.delete(key);
    }
  }

  /**
   * Composes the in-process chain with the cross-process lock, in that order — see this file's
   * header, "Concurrency", ACROSS processes, for why the chain stays in front and why no exported
   * function here may call another one from inside `write`.
   *
   * @throws {AgentPluginActivationsBusyError} The lock could not be taken within 15s, or was lost
   * before `write` finished — either way nothing `write` did was written.
   * @complexity `serializeActivationsWrite`'s queueing cost, plus one lock acquisition/release.
   */
  async function lockedActivationsWrite<T>(workspaceRoot: string, write: (lock: HeldFileLock) => Promise<T>): Promise<T> {
    return serializeActivationsWrite(workspaceRoot, async () => {
      await mkdir(workspaceRoot, { recursive: true, mode: 0o700 });
      const lockPath = path.join(workspaceRoot, ACTIVATIONS_LOCK_FILENAME);
      try {
        return await ports.fileLock.withFileLock({ lockPath, run: write }, {
          timeoutMs: 15_000, staleMs: 10_000, pollMs: 10,
          filesystem: ports.filesystem, clock: ports.clock, monotonicMs: () => ports.clock.monotonicMs(),
          process: ports.process,
          token: () => ports.ids.newId(), hostname: () => ports.process.hostname({}),
          sleep: ({ durationMs }) => ports.clock.sleep({ ms: durationMs }),
          onStaleLockRemoved: ({ holder }) => warnStaleActivationsLockRemoved(lockPath, holder),
        });
      } catch (error) {
        throw toActivationsBusyError(lockPath, error);
      }
    });
  }

  return { lockedActivationsWrite };
}

/**
 * Commits the raw bag with temp-write, fsync, lock re-check, rename, then a best-effort directory
 * fsync. Callers must already hold the activation lock.
 */
function createAtomicActivationWriter(ports: ActivationPorts) {
  const randomUUID = () => ports.ids.newId();
  const open = ports.filesystem.open.bind(ports.filesystem);
  const rename = ports.filesystem.rename.bind(ports.filesystem);
  const rm = ports.filesystem.rm.bind(ports.filesystem);

  /**
   * Best-effort fsync of a directory, so a rename that just landed in it survives a power loss rather
   * than leaving a 0-byte or missing `activations.json` on the next boot (R5). Skipped entirely on
   * win32, where a directory cannot be opened for this. Every failure is swallowed: the rename has
   * already landed by the time this runs, so surfacing a failure here would tell the caller its write
   * did not succeed when it did.
   * @complexity One open, one fsync, one close.
   */
  async function syncDirectoryBestEffort(dir: string): Promise<void> {
    if (ports.process.platform === "win32") return;
    try {
      const handle = await open(dir, "r");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch {

    }
  }

  /**
   * Write-temp-then-`rename`, so a concurrent reader sees either the whole previous file or the whole
   * new one and never a truncated JSON document. Same discipline `install.ts`'s `publish()` uses for
   * a package tree, applied to a single small file.
   *
   * Writes both records; every caller builds its document from a strict read (this file's header,
   * "Writers never rewrite what they could not read").
   *
   * Durability: the temp file is fsync'd before the rename, and the workspace
   * directory is best-effort fsync'd after — see this file's header and `syncDirectoryBestEffort`'s
   * own doc for why a power loss must never leave a 0-byte `activations.json` behind.
   *
   * `lock.assertHeld()` runs immediately before the rename — the fail-closed check that stops a
   * holder who stalled past the stale threshold from committing after another process already judged
   * it stale (this file's header, "failure modes").
   *
   * @throws {FileLockLostError} `lock` no longer owns the cross-process lock; `lockedActivationsWrite`
   * maps this to {@link AgentPluginActivationsBusyError}.
   * @complexity One open, one write, one fsync, one rename, one best-effort directory fsync.
   */
  return async function writeDocumentAtomically(
    { workspaceRoot, filename, document, lock }: { readonly workspaceRoot: string; readonly filename: string; readonly document: unknown; readonly lock: HeldFileLock },
  ): Promise<void> {
    const finalPath = path.join(workspaceRoot, filename);
    const tempPath = `${finalPath}.tmp-${ports.process.pid}-${randomUUID()}`;
    try {
      /**
       * Best-effort only — see this function's own doc.
       */
      const handle = await open(tempPath, "wx", 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(document, null, 2)}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await lock.assertHeld({});
      await rename(tempPath, finalPath);
    } catch (error) {
      await rm(tempPath, { force: true });
      throw error;
    }
    await syncDirectoryBestEffort(workspaceRoot);
  };
}

function createDurableActivationWrites(args: { readonly ports: ActivationPorts }, _optional: Record<string, never> = {}) {
  const { ports } = args;
  const writeDocumentAtomically = createAtomicActivationWriter(ports);
  const writeActivationsAtomically = (workspaceRoot: string, plugins: RawPluginsBag, lock: HeldFileLock): Promise<void> =>
    writeDocumentAtomically({ workspaceRoot, filename: ACTIVATIONS_FILENAME, document: { schemaVersion: 1, plugins }, lock });
  const writeScopesAtomically = (workspaceRoot: string, scopes: AgentPluginScopes, lock: HeldFileLock): Promise<void> =>
    writeDocumentAtomically({ workspaceRoot, filename: SCOPE_ACTIVATIONS_FILENAME, document: { version: 1, scopes }, lock });
  /**
   * The write half of {@link setAgentPluginActivation}, over a bag the caller has ALREADY read strictly
   * inside its own {@link lockedActivationsWrite} turn — so {@link recordBundledAgentPluginIfAbsent} can
   * decide and write within one turn instead of re-entering the chain or the lock, either of which
   * would wait on itself (this file's header, "Concurrency").
   *
   * @complexity O(p) in the recorded plugin count — the whole (small) file is rewritten.
   */
  async function writeActivationDecision(
    current: RawPluginsBag,
    required: SetAgentPluginActivationRequired,
    optional: SetAgentPluginActivationOptional,
    lock: HeldFileLock,
  ): Promise<AgentPluginActivations> {
    const { workspaceRoot, pluginId, enabled, actor } = required;
    assertTargetEntryReadable(workspaceRoot, current, pluginId);
    const plugins: RawPluginsBag = {
      ...current,
      [pluginId]: {
        enabled,

        origin: optional.origin ?? (isRecordedAsBundled(current, pluginId) ? "bundled" : "operator-installed"),
        updatedAt: (optional.now?.({}) ?? new Date(ports.clock.nowMs())).toISOString(),
        updatedBy: actor,
      },
    };

    await writeActivationsAtomically(workspaceRoot, plugins, lock);
    return normalizePluginsBag(plugins);
  }

  return { writeActivationDecision, writeActivationsAtomically, writeScopesAtomically };
}

/** The three phases every writer composes: strict read, lock, durable write. */
interface ActivationWritePhases {
  readonly reads: ReturnType<typeof createActivationReads>;
  readonly lock: ReturnType<typeof createActivationLock>;
  readonly durable: ReturnType<typeof createDurableActivationWrites>;
}

/** Operator writers: explicit decisions, mirror reconcile, record removal, and the writable pre-flight. */
function createOperatorActivationWrites(args: ActivationWritePhases & { readonly ports: ActivationPorts }, _optional: Record<string, never> = {}) {
  const { readPluginsBagStrict, readScopeDocument } = args.reads;
  const { lockedActivationsWrite } = args.lock;
  const { writeActivationDecision, writeActivationsAtomically, writeScopesAtomically } = args.durable;

  /**
   * Pre-flight for a caller about to do work whose record it must then write — the boot seeder calls
   * this BEFORE installing anything, so a bundled package never lands on disk without the activation
   * record that would keep it inactive.
   *
   * Also proves the cross-process write lock can actually be taken right now, and clears a stale one
   * left by a crashed process — the same lock every real writer below takes (this file's header,
   * "Concurrency", ACROSS processes).
   *
   * @throws {AgentPluginActivationsUnreadableError} The file exists but cannot be read.
   * @throws {AgentPluginActivationsBusyError} The lock could not be taken within 15s.
   * @complexity Same as {@link readPluginsBagStrict}, plus one lock acquisition/release.
   */
  async function assertAgentPluginActivationsWritable(workspaceRoot: string): Promise<void> {
    await lockedActivationsWrite(workspaceRoot, () => readPluginsBagStrict(workspaceRoot));
  }

  /**
   * Records an operator's explicit activation decision for one plugin.
   *
   * Reads and writes the RAW `plugins` bag, not the normalized view — see this file's header,
   * "Writers never rewrite what they could not read" — so a malformed sibling entry (or any field a
   * future schema version adds) survives this write byte-for-byte.
   *
   * @throws {Error} If `pluginId` does not match the Agent Plugins name grammar.
   * @throws {AgentPluginActivationsUnreadableError} The file exists but cannot be read.
   * @throws {AgentPluginActivationsBusyError} The cross-process write lock could not be taken or was
   * lost; nothing was written.
   * @returns The record as written, normalized, so a caller does not have to re-read to confirm.
   * @complexity O(p) in the recorded plugin count — the whole (small) file is rewritten.
   */
  async function setAgentPluginActivation(
    required: SetAgentPluginActivationRequired,
    optional: SetAgentPluginActivationOptional = {},
  ): Promise<AgentPluginActivations> {
    assertPluginId(required.pluginId);
    return lockedActivationsWrite(required.workspaceRoot, async (lock) =>
      writeActivationDecision(await readPluginsBagStrict(required.workspaceRoot), required, optional, lock),
    );
  }

  /** Reconcile a mirror from current canonical state inside the activation owner's existing queue
   * and file lock. Resolving before queueing can let an older request overwrite a newer decision.
   * @returns Whether the face changed. @throws The same strict-read/lock errors as a normal write.
   * @complexity One canonical read and O(p) in the workspace's recorded activations.
   */
  async function reconcileAgentPluginActivation(
    required: Omit<SetAgentPluginActivationRequired, "enabled"> & { resolveEnabled: () => Promise<boolean> },
    optional: SetAgentPluginActivationOptional = {},
  ): Promise<boolean> {
    assertPluginId(required.pluginId);
    return lockedActivationsWrite(required.workspaceRoot, async (lock) => {
      const enabled = await required.resolveEnabled();
      const current = await readPluginsBagStrict(required.workspaceRoot);
      assertTargetEntryReadable(required.workspaceRoot, current, required.pluginId);
      const active = normalizeActivationEntry(required.pluginId, current[required.pluginId])?.enabled ?? true;
      if (active === enabled) return false;
      await writeActivationDecision(current, { ...required, enabled }, optional, lock);
      return true;
    });
  }

  /** A failed write here is reported only; see {@link deleteAgentPluginActivation}. */
  async function clearScopeEntries(
    { workspaceRoot, pluginId, scopes, lock }: { workspaceRoot: string; pluginId: string; scopes: AgentPluginScopes; lock: HeldFileLock },
  ): Promise<void> {
    const next = removePluginFromScopes(scopes, pluginId);
    if (next === undefined) return;
    try {
      await writeScopesAtomically(workspaceRoot, next, lock);
    } catch (error) {
      args.ports.onEvent?.({ event: "scope-activation-cleanup-failed", pluginId, message:
        `[agent-plugins] could not remove the per-scope off entries of '${pluginId}'; they stay and keep it off in those scopes: ${errorMessageOf({ error })}` });
    }
  }

  /**
   * Removes a plugin's activation record entirely, rather than leaving a disabled tombstone.
   *
   * Callers: `uninstall.ts`'s `uninstallAgentPlugin()`, on a successful uninstall (see that file's own
   * header for the full decision), and `retire-bundled.ts`, for a retired bundled plugin's leftover
   * record when no package of it is installed.
   * Short version: a tombstone (`enabled: false` left behind after the bytes are gone) would invert
   * this file's own "absent means active, because an operator's own install IS the consent" rule
   * (this file's header, above) the moment the SAME plugin id is ever reinstalled — the fresh install
   * would silently inherit a stale disabled flag about bytes that no longer exist. Deleting the record
   * makes a future reinstall of this id start exactly where any first-ever install starts.
   *
   * The plugin's per-scope off entries go in the same locked turn. Both records are read strictly
   * before either is written, and the activation record is written first: if only the scope write
   * then fails it is reported, not thrown, because a leftover off entry can only keep a plugin off,
   * while a throw would make the uninstall put the files back without their recorded choice.
   *
   * A no-op, not an error, when no record exists — matches `recordBundledAgentPluginIfAbsent`'s own
   * idempotent style; a caller uninstalling a plugin that was never explicitly toggled should not have
   * to special-case "there was nothing to clear".
   *
   * @throws {Error} If `pluginId` does not match the Agent Plugins name grammar.
   * @throws {AgentPluginActivationsUnreadableError} The file exists but cannot be read — an unreadable
   * file might well hold a record for `pluginId`, so treating that as "nothing to delete" could mean
   * silently leaving a decision in place that this call was supposed to remove.
   * @throws {AgentPluginActivationsBusyError} The cross-process write lock could not be taken or was
   * lost; nothing was written.
   * @complexity O(p) in the recorded plugin count — the whole (small) file is rewritten, same as every
   * other write in this file.
   */
  async function deleteAgentPluginActivation(required: DeleteAgentPluginActivationRequired): Promise<void> {
    const { workspaceRoot, pluginId } = required;
    assertPluginId(pluginId);

    await lockedActivationsWrite(workspaceRoot, async (lock) => {
      const current = await readPluginsBagStrict(workspaceRoot);
      const scopes = await readScopeDocument(workspaceRoot);
      if (Object.hasOwn(current, pluginId)) {
        const remaining: Record<string, unknown> = { ...current };
        delete remaining[pluginId];
        await writeActivationsAtomically(workspaceRoot, remaining, lock);
      }
      await clearScopeEntries({ workspaceRoot, pluginId, scopes, lock });
    });
  }

  /**
   * Switches one plugin off (or back on) for one scope. Turning it on only removes the scope's off
   * entry: it never writes an activation record, so a plugin off for the workspace stays off.
   *
   * @throws {Error} The plugin id or the scope is invalid.
   * @throws {AgentPluginScopeActivationsUnreadableError} The scope record cannot be read; it is never replaced.
   * @throws {AgentPluginActivationsBusyError} The shared write lock could not be taken or was lost.
   * @complexity O(s) in the whole (small) scope record, which is rewritten.
   */
  async function setScopeAgentPluginEnabled(
    required: SetScopeAgentPluginEnabledRequired,
    optional: Pick<SetAgentPluginActivationOptional, "now"> = {},
  ): Promise<void> {
    const { workspaceRoot, pluginScope, pluginId, enabled, actor } = required;
    assertPluginId(pluginId);
    assertPluginScope(pluginScope);
    await lockedActivationsWrite(workspaceRoot, async (lock) => {
      const scopes = await readScopeDocument(workspaceRoot);
      const record = enabled ? undefined
        : { updatedBy: actor, updatedAt: (optional.now?.({}) ?? new Date(args.ports.clock.nowMs())).toISOString() };
      const next = switchPluginForScope({ scopes, pluginScope, pluginId, record });
      if (next !== undefined) await writeScopesAtomically(workspaceRoot, next, lock);
    });
  }

  return { assertAgentPluginActivationsWritable, setAgentPluginActivation, reconcileAgentPluginActivation, deleteAgentPluginActivation, setScopeAgentPluginEnabled };
}

function mightBeActivePredecessor(
  current: RawPluginsBag,
  { pluginId, installed }: { readonly pluginId: string; readonly installed: boolean },
): boolean {
  // With no record, an installed predecessor is active. With an unreadable record,
  // leave the shared successor alone because that predecessor's intent is unknown.
  if (!Object.hasOwn(current, pluginId)) return installed;
  return normalizeActivationEntry(pluginId, current[pluginId])?.enabled !== false;
}

/** Bundled writers: the boot seeder's no-overwrite record and the retire path's conditional enable.
 * The seeder is bound here; the conditional retirement writers below share the same phases. */
function createBundledActivationWrites(args: ActivationWritePhases, _optional: Record<string, never> = {}) {
  const { readPluginsBagStrict } = args.reads;
  const { lockedActivationsWrite } = args.lock;
  const { writeActivationDecision } = args.durable;

  /**
   * Writes the initial `{ enabled: false, origin: "bundled" }` record for a plugin the host itself placed
   * on disk — and does nothing at all if any record already exists.
   *
   * The no-overwrite rule is the whole contract: this runs on every boot (see `seed-bundled.ts`), so
   * overwriting would re-disable a plugin the operator had deliberately enabled, every restart.
   *
   * The boot seeder passes `enabled: true` to record the default. It replaces untouched disabled
   * records written by the old seeder or maturity lock. Operator decisions remain authoritative.
   *
   * @returns `{ recorded: true }` when it wrote the initial disabled record, `{ recorded: false }`
   * when a decision already existed and was left alone. A present-but-MALFORMED entry still counts as
   * an existing decision — `Object.hasOwn`, not a shape check — because the gate is already answering
   * `undetermined` (deny) for it; overwriting it with a fresh disabled record would be a write this
   * function has no business making just because the entry it found looked wrong.
   * @throws {Error} If `pluginId` does not match the Agent Plugins name grammar.
   * @throws {AgentPluginActivationsUnreadableError} The file exists but cannot be read.
   * @throws {AgentPluginActivationsBusyError} The cross-process write lock could not be taken or was
   * lost; nothing was written.
   * @complexity O(p) in the recorded plugin count.
   */
  async function recordBundledAgentPluginIfAbsent(
    required: { readonly workspaceRoot: string; readonly pluginId: string },
    optional: { readonly now?: ((required: Record<string, never>) => Date) | undefined; readonly enabled?: boolean } = {},
  ): Promise<{ readonly recorded: boolean }> {
    assertPluginId(required.pluginId);
    const enabled = optional.enabled === true;

    return lockedActivationsWrite(required.workspaceRoot, async (lock) => {
      /**
       * Recorded as `updatedBy` when this call writes.
       */
      const current = await readPluginsBagStrict(required.workspaceRoot);
      if (Object.hasOwn(current, required.pluginId) && !(enabled && isLegacySystemDisabled(current[required.pluginId]))) {
        return { recorded: false };
      }

      await writeActivationDecision(
        current,
        { workspaceRoot: required.workspaceRoot, pluginId: required.pluginId, enabled, actor: SEED_ACTOR },
        { origin: "bundled", ...(optional.now !== undefined ? { now: optional.now } : {}) },
        lock,
      );
      return { recorded: true };
    });
  }

  return { recordBundledAgentPluginIfAbsent };
}

function createRetirementActivationWrites(args: ActivationWritePhases) {
  const { readPluginsBagStrict } = args.reads;
  const { lockedActivationsWrite } = args.lock;
  const { writeActivationDecision } = args.durable;

  /**
   * Switches a bundled plugin ON unless an operator has explicitly turned it off — for
   * `retire-bundled.ts`, which moves a retired plugin's users onto its successor.
   *
   * Enables when there is no record, or the record is the seeder's own untouched disabled one (the
   * same exception {@link recordBundledAgentPluginIfAbsent} makes). A disabled record anyone else wrote
   * is an operator decision and is left exactly as it is; the caller reports it rather than
   * overriding it. An enabled default shared across retirements is marked as used before the active
   * predecessor is removed. Decided and written inside one locked turn, so a toggle racing the boot cannot be
   * overwritten by a decision made on a stale read.
   *
   * @throws {Error} If `pluginId` does not match the Agent Plugins name grammar.
   * @throws {AgentPluginActivationsUnreadableError} The file, or `pluginId`'s own entry, cannot be read.
   * @throws {AgentPluginActivationsBusyError} The cross-process write lock could not be taken or was
   * lost; nothing was written.
   * @complexity O(p) in the recorded plugin count.
   */
  async function enableBundledAgentPluginUnlessOperatorDisabled(required: {
    readonly workspaceRoot: string;
    readonly pluginId: string;

    readonly actor: string;
    readonly preserveSharedDefault?: boolean | undefined;
    readonly now?: ((required: Record<string, never>) => Date) | undefined;
  }): Promise<BundledAgentPluginEnableOutcome> {
    assertPluginId(required.pluginId);
    const { workspaceRoot, pluginId, actor } = required;

    return lockedActivationsWrite(workspaceRoot, async (lock) => {
      const current = await readPluginsBagStrict(workspaceRoot);
      assertTargetEntryReadable(workspaceRoot, current, pluginId);
      const entry = normalizeActivationEntry(pluginId, current[pluginId]);
      if (entry?.enabled === false && !isLegacySystemDisabled(entry)) return "left-disabled-by-operator";
      const wasEnabled = entry?.enabled === true;
      // Mark a shared default before removing the active predecessor. Another retirement
      // may run after that predecessor's package and record are gone, including on a retry.
      if (wasEnabled && !(required.preserveSharedDefault && isEnabledBundledDefault(entry))) {
        return "already-enabled";
      }

      await writeActivationDecision(
        current,
        { workspaceRoot, pluginId, enabled: true, actor },
        { origin: "bundled", ...(required.now !== undefined ? { now: required.now } : {}) },
        lock,
      );
      return wasEnabled ? "already-enabled" : "enabled";
    });
  }

  return { enableBundledAgentPluginUnlessOperatorDisabled };
}

function createRetirementDisableWrite({ reads, lock, durable }: ActivationWritePhases) {
  /** Carry an operator's off decision only onto an untouched enabled bundled default. */
  return async function disableBundledAgentPluginOnRetirement(required: {
    readonly workspaceRoot: string;
    readonly pluginId: string;
    readonly actor: string;
    readonly sharedPredecessors: readonly { readonly pluginId: string; readonly installed: boolean }[];
    readonly now?: ((required: Record<string, never>) => Date) | undefined;
  }): Promise<"disabled-by-retirement" | "not-needed"> {
    const { workspaceRoot, pluginId, actor, sharedPredecessors } = required;
    assertPluginId(pluginId);
    return lock.lockedActivationsWrite(workspaceRoot, async (heldLock) => {
      const current = await reads.readPluginsBagStrict(workspaceRoot);
      assertTargetEntryReadable(workspaceRoot, current, pluginId);
      if (!isEnabledBundledDefault(normalizeActivationEntry(pluginId, current[pluginId]))) return "not-needed";
      // An active predecessor may still be waiting to retire. Retain the default in its favor.
      if (sharedPredecessors.some((peer) => mightBeActivePredecessor(current, peer))) return "not-needed";

      await durable.writeActivationDecision(current, { workspaceRoot, pluginId, enabled: false, actor },
        { origin: "bundled", now: required.now }, heldLock);
      return "disabled-by-retirement";
    });
  };
}

function buildModule(ports: ActivationPorts) {
  const reads = createActivationReads({ ports });
  const phases: ActivationWritePhases = { reads, lock: createActivationLock({ ports }), durable: createDurableActivationWrites({ ports }) };
  const { readAgentPluginActivations, isAgentPluginRecordedAsBundled, isAgentPluginDisabledByOperator, resolveAgentPluginActivation, resolveAgentPluginActivations, readScopeDisabledPlugins } = reads;
  const { assertAgentPluginActivationsWritable, setAgentPluginActivation, reconcileAgentPluginActivation, deleteAgentPluginActivation, setScopeAgentPluginEnabled } = createOperatorActivationWrites({ ...phases, ports });
  const bundled = createBundledActivationWrites(phases);
  const retirement = createRetirementActivationWrites(phases);
  const disableBundledAgentPluginOnRetirement = createRetirementDisableWrite(phases);
  return { reconcileAgentPluginActivation, isAgentPluginActive, filterActiveAgentPlugins, readAgentPluginActivations, assertAgentPluginActivationsWritable, isAgentPluginRecordedAsBundled, isAgentPluginDisabledByOperator, resolveAgentPluginActivation, resolveAgentPluginActivations, normalizeActivations, setAgentPluginActivation, ...bundled, ...retirement, disableBundledAgentPluginOnRetirement, deleteAgentPluginActivation, readScopeDisabledPlugins, setScopeAgentPluginEnabled };
}

const instances = new WeakMap<ActivationPorts, ReturnType<typeof buildModule>>();
/** Internal composition; one state/queue instance per injected host context. */
export function createActivationModule(ports: ActivationPorts, _optional: Record<string, never> = {}) {
  let instance = instances.get(ports);
  if (!instance) { instance = buildModule(ports); instances.set(ports, instance); }
  return instance;
}

/** Bind activation effects once per host process. Required effects stay stable so every caller
 * shares the same per-workspace write queue; discovery stays lenient, capability checks and writes
 * refuse unreadable decisions. No network, package-layout or provisioning port is needed here.
 * @complexity O(1) composition; reads/writes are O(p) in recorded plugins.
 */
export function createAgentPluginActivations(
  required: Omit<ActivationPorts, "onEvent">,
  optional: Pick<ActivationPorts, "onEvent"> = {},
) {
  const activation = createActivationModule(Object.keys(optional).length ? { ...required, ...optional } : required);
  return {
    reconcileAgentPluginActivation: activation.reconcileAgentPluginActivation,
    setAgentPluginActivation: activation.setAgentPluginActivation,
    recordBundledAgentPluginIfAbsent: activation.recordBundledAgentPluginIfAbsent,
    enableBundledAgentPluginUnlessOperatorDisabled: activation.enableBundledAgentPluginUnlessOperatorDisabled,
    deleteAgentPluginActivation: activation.deleteAgentPluginActivation,
    readScopeDisabledPlugins: activation.readScopeDisabledPlugins,
    setScopeAgentPluginEnabled: activation.setScopeAgentPluginEnabled,
    isAgentPluginActive: (input: { readonly activations: AgentPluginActivations; readonly pluginId: string }, _optional: Record<string, never> = {}) => activation.isAgentPluginActive(input.activations, input.pluginId),
    filterActiveAgentPlugins: <T>(input: { readonly activations: AgentPluginActivations; readonly items: readonly T[]; readonly pluginIdOf: (required: { readonly item: T }) => string }, _optional: Record<string, never> = {}) => activation.filterActiveAgentPlugins(input.activations, input.items, item => input.pluginIdOf({ item })),
    readAgentPluginActivations: (input: { readonly workspaceRoot: string }, _optional: Record<string, never> = {}) => activation.readAgentPluginActivations(input.workspaceRoot),
    assertAgentPluginActivationsWritable: (input: { readonly workspaceRoot: string }, _optional: Record<string, never> = {}) => activation.assertAgentPluginActivationsWritable(input.workspaceRoot),
    isAgentPluginRecordedAsBundled: (input: { readonly workspaceRoot: string; readonly pluginId: string }, _optional: Record<string, never> = {}) => activation.isAgentPluginRecordedAsBundled(input.workspaceRoot, input.pluginId),
    resolveAgentPluginActivation: (input: { readonly workspaceRoot: string; readonly pluginId: string; readonly pluginScope?: string | undefined }, _optional: Record<string, never> = {}) => activation.resolveAgentPluginActivation(input.workspaceRoot, input.pluginId, input.pluginScope),
    normalizeActivations: (input: { readonly value: unknown }, _optional: Record<string, never> = {}) => activation.normalizeActivations(input.value),
  };
}
