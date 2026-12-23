import { PluginDiscoveryFault } from "../boot-failure.js";
import { readPluginIdentity } from "@jini-ai/core/plugin-directory";
import { readDeclaredPublisher, readPublisherChange } from "./publisher-change.js";
/** Site tier admission belongs to tierPolicy.siteErrors; static validation uses host-supplied
 * catalogs and declaration grammar. */
/**
 * @file `discoverPlugins()` — enumerate built-in + site plugins with status.
 *
 * Purpose:
 * Read-only enumeration. Scans the install-dir's `plugins/<id>/<version>/` tree (REQ-02) plus the
 * compiled-in built-in registry, performs BR-02 step (1)'s package-level checks (size, disallowed
 * files, `server/index.mjs` presence — see `manifest.ts`'s header for why those checks live here
 * rather than in `validateManifest()`), delegates manifest/identity/capability/hook/field checks to
 * `validateManifest()`, and returns one `PluginDiscoveryRecord` per discovered id with every
 * applicable error recorded — never throws for an individual plugin's own validation failure
 * (errors are data, not control flow; REQ-10/`PLUGINS_LIST` lists every discovered plugin, valid or
 * not).
 *
 * Never `import()`s plugin code — that is `loader.ts`'s job, gated by integrity/`sdkRange` first
 * Discovery only reads bytes to hash/measure/list them.
 *
 * Architectural role:
 * TDD-certified implementation (implementation outline C-007). Signature and JSDoc are
 * design-frozen; `discoverPlugins()` validates built-ins, selects the latest installed site
 * version per id, records candidate-local errors without aborting discovery, marks duplicate ids,
 * and returns deterministic TB-01 ordering.
 */
import { constants } from "node:fs";
import { open, readdir, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { readAtMost, readNoFollowFlags } from "./open-flags.js";
import { PLUGIN_MANIFEST_FILENAME, pluginManifestFilenames, type PluginManifestReadOptions } from "../plugin-format.js";

import * as semver from "semver";

import { validateManifest, type PluginManifest, type PluginTier, type PluginValidationError } from "../manifest.js";

import type { BuiltInPluginSource, PluginDiscoveryRecord } from "../discovery-types.js";
import type { ManifestHostPorts, PluginTierPolicy } from "../ports.js";
export type { BuiltInPluginSource, PluginDiscoveryRecord } from "../discovery-types.js";
export interface DiscoverPluginsRequired extends ManifestHostPorts {
  readonly builtIns: readonly BuiltInPluginSource[];
  readonly installDir?: string;
  readonly tierPolicy: PluginTierPolicy;
}
/** Activation/boot may pin an enabled revision while newer packages remain installed for review.
 * Admin discovery defaults to the latest version; a missing pinned version never falls forward. */
export interface DiscoverPluginsOptional { readonly versions?: ReadonlyMap<string, string> }
export class PluginDiscoveryVersionError extends PluginDiscoveryFault {
  constructor(message: string, pluginId?: string) {
    super({ phase: 'Resolve plugin activation version', message, ...(pluginId === undefined ? {} : { pluginId }) }); this.name = 'PluginDiscoveryVersionError'; }
}

/**
 * Enumerates every built-in and (when `installDir` is present) site-installed plugin, in TB-01
 * order (built-ins first by id ascending, then site plugins by id ascending). When two installed
 * versions of one site plugin id exist, only the latest-by-semver is included in the result (the
 * other stays dormant on disk, EC-08/AC-09) — the loader (not discovery) is what actually imports
 * the winning version later.
 *
 * @throws Never for an individual plugin's own validation/package failure — that plugin's record
 * simply carries a non-empty `errors[]` and a non-`valid` `status`. May reject for a genuine
 * infrastructure failure (e.g. `installDir` exists but is unreadable due to a permissions error)
 * that is not itself one specific plugin's fault.
 * @complexity O(n) over installed-plugin count, bounded I/O per candidate (one directory listing
 * + manifest read + per-file size stat).
 */
const VALID_TIERS: ReadonlySet<PluginTier> = new Set<PluginTier>(["tier-1", "tier-2", "tier-3"]);
/** Last-resort display tier when a malformed manifest has no validated tier. Every discovery
 * record needs a renderable tier (REQ-18/AC-26); this fallback does not grant executable admission. */
const FALLBACK_TIER: PluginTier = "tier-3";

/** Safely reads a JSON value's string property, or `undefined` when absent/wrong-typed. */
function readStringField(value: unknown, key: string): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = (value as Record<string, unknown>)[key];
  return typeof raw === "string" ? raw : undefined;
}

function readTierField(value: unknown): PluginTier {
  const raw = readStringField(value, "tier");
  return raw !== undefined && VALID_TIERS.has(raw as PluginTier) ? (raw as PluginTier) : FALLBACK_TIER;
}

/** Parses one `jini.plugin.json` file's bytes; unparseable JSON becomes `null` — `validateManifest`
 * already reports a `MANIFEST_MALFORMED` entry for any non-object value (its own top-level guard),
 * so a parse failure and a wrong-shape object are handled through the exact same code path. */
function parseManifestJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function toDiscoveryRecord(params: {
  id: string;
  name: string;
  version: string;
  source: "built-in" | "site";
  manifestValue: unknown;
  errors: readonly PluginValidationError[];
}): PluginDiscoveryRecord {
  const isValid = params.errors.length === 0;
  return {
    id: params.id,
    name: params.name,
    version: params.version,
    source: params.source,
    tier: readTierField(params.manifestValue),
    status: isValid ? "valid" : "invalid",
    errors: params.errors,
    // Safe only because `isValid` means `validateManifest()` already reported zero errors against
    // this exact value — an invalid candidate's `manifestValue` is never cast (see the field's own
    // doc on `PluginDiscoveryRecord`).
    manifest: isValid ? (params.manifestValue as PluginManifest) : undefined,
  };
}

/**
 * The absolute entry-file path for a discovered SITE plugin (REQ-02's fixed `server/index.mjs`
 * package layout) — the exact path `loadPlugin()`'s `entryPath` param expects, and the
 * same join `discoverOneSiteCandidate()` below already performs internally for its manifest read.
 * Exported so a composition root resolving a dynamic site-sourced load target (`plugin-runtime.ts`)
 * does not re-derive this convention independently and risk it drifting from discovery's own.
 *
 * @complexity O(1) — pure path join, no I/O.
 */
export function siteEntryPath(
  { installDir, id, version }: { installDir: string; id: string; version: string },
  _optional: Record<string, never> = {},
): string {
  return path.join(sitePluginRoot({ installDir, id, version }), "server", "index.mjs");
}

/** A site plugin version's own folder, `<installDir>/<id>/<version>/` (REQ-02) — the one join
 * discovery, the entry path and the package listing share. @complexity O(1). */
export function sitePluginRoot(
  { installDir, id, version }: { installDir: string; id: string; version: string },
  _optional: Record<string, never> = {},
): string {
  return path.join(installDir, id, version);
}

/** One directory entry directly under `installDir` — a candidate plugin "id slot" that may contain
 * one or more version subdirectories (REQ-02's `plugins/<id>/<version>/` layout). */
async function listInstalledPluginIdFolders(installDir: string): Promise<string[]> {
  try {
    const entries = await readdir(installDir, { withFileTypes: true });
    // Hidden working/staging areas (notably .drafts) are never install candidates. Valid manifest
    // ids cannot start with a dot, so no valid installed package loses discovery reachability.
    return entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => entry.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw error;
  }
}

/** Picks the latest-by-semver version subdirectory under one id folder (AC-09/EC-08) — the other
 * installed versions stay dormant on disk, never surfaced as a second row. Non-semver directory
 * names sort last (defensive; every certified fixture uses valid semver directory names). */
async function pickLatestVersionFolder(idFolderPath: string): Promise<string | null> {
  const entries = await readdir(idFolderPath, { withFileTypes: true });
  const versionNames = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  if (versionNames.length === 0) return null;

  const sorted = [...versionNames].sort((a, b) => {
    const aValid = semver.valid(a);
    const bValid = semver.valid(b);
    if (aValid && bValid) return semver.rcompare(aValid, bValid);
    if (aValid) return -1;
    if (bValid) return 1;
    return b.localeCompare(a);
  });
  return sorted[0]!;
}

/** Activation pins must be exact, path-safe semver; a malformed pin is the caller's fault, not a plugin's. */
function assertSafeRequestedVersion(requestedVersion: string | undefined, pluginId: string): void {
  if (requestedVersion !== undefined && (!semver.valid(requestedVersion) || !/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(requestedVersion))) {
    throw new PluginDiscoveryVersionError('The requested plugin activation version is not a safe semantic version.', pluginId);
  }
}

/** A manifest is a small JSON document; a larger file is refused before any of it is read. */
const MAX_SITE_MANIFEST_BYTES = 256 * 1024;
/** Read-only and never through a final-component symlink. Non-blocking, so a FIFO planted where a
 * manifest goes opens at once (and is then refused) instead of waiting forever for a writer. */
const MANIFEST_OPEN_FLAGS = readNoFollowFlags({ constants }) | (constants.O_NONBLOCK ?? 0);

type SiteManifestRead = { missing: boolean; manifestValue: unknown; unreadable?: string };

/** `null` when absent; a reason string when the path exists but is not a regular file. */
async function openManifest(file: string): Promise<FileHandle | string | null> {
  try {
    return await open(file, MANIFEST_OPEN_FLAGS);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return null;
    if (code === "ELOOP" || code === "EMLINK") return "is a symbolic link";
    throw error;
  }
}

/** Reads an open manifest only when it is a regular file within {@link MAX_SITE_MANIFEST_BYTES}. */
async function readOpenManifest(handle: FileHandle): Promise<SiteManifestRead> {
  const refused = (unreadable: string): SiteManifestRead => ({ missing: false, manifestValue: null, unreadable });
  if (!(await handle.stat()).isFile()) return refused("is not a regular file");
  // `+ 1` catches a file that grew past the cap after `stat`.
  const bytes = await readAtMost({ handle, maxBytes: MAX_SITE_MANIFEST_BYTES + 1 });
  if (bytes.length > MAX_SITE_MANIFEST_BYTES) return refused(`is larger than ${MAX_SITE_MANIFEST_BYTES} bytes`);
  return { missing: false, manifestValue: parseManifestJson(bytes.toString("utf8")) };
}

/** The first manifest present (current name, then the legacy alias); `missing` when neither exists.
 * A present manifest that is not a small regular file is `unreadable`: that plugin is invalid, and
 * discovery (which boot runs) never hangs on a FIFO, follows a link or buffers a huge file. */
async function readSiteManifest(versionDir: string, optional: PluginManifestReadOptions = {}): Promise<SiteManifestRead> {
  for (const filename of pluginManifestFilenames({}, optional)) { // legacy alias
    const handle = await openManifest(path.join(versionDir, filename));
    if (handle === null) continue;
    if (typeof handle === "string") return { missing: false, manifestValue: null, unreadable: handle };
    try {
      return await readOpenManifest(handle);
    } finally {
      await handle.close();
    }
  }
  return { missing: true, manifestValue: null };
}

function manifestReadErrors(
  { read, idFolderName, builtInIds, host }: { read: SiteManifestRead; idFolderName: string; builtInIds: readonly string[]; host: DiscoverPluginsRequired },
  _optional: Record<string, never> = {},
): PluginValidationError[] {
  if (read.missing) return [{ code: "MANIFEST_MISSING", file: PLUGIN_MANIFEST_FILENAME, message: `${PLUGIN_MANIFEST_FILENAME} was not found` }];
  if (read.unreadable !== undefined) return [{ code: "MANIFEST_UNREADABLE", file: PLUGIN_MANIFEST_FILENAME, message: `${PLUGIN_MANIFEST_FILENAME} ${read.unreadable}` }];
  const { manifestValue } = read;
  return [...validateManifest({ ...host, manifest: manifestValue, folderName: idFolderName, builtInIds }).errors, ...host.tierPolicy.siteErrors({ manifestValue })];
}

/**
 * The installer refuses a sideloaded tier-2 package (`install.ts`'s `checkTierAndCode`): a package
 * cannot grant itself the verified-publisher tier, and a tier-2 worker is not a security sandbox
 * (it can still import `node:fs`). A package placed straight into `installDir` skips the installer,
 * so discovery applies the same rule — enable and boot load only `valid` records, so neither ever
 * runs one.
 *
 * @complexity O(1).
 */
async function discoverOneSiteCandidate(
  { installDir, idFolderName, builtInIds, host }: {
    installDir: string; idFolderName: string; builtInIds: readonly string[]; host: DiscoverPluginsRequired;
  },
  options: DiscoverPluginsOptional = {},
): Promise<PluginDiscoveryRecord | null> {
  const idFolderPath = path.join(installDir, idFolderName);
  const requestedVersion = options.versions?.get(idFolderName);
  assertSafeRequestedVersion(requestedVersion, idFolderName);
  const versionFolderName = requestedVersion ?? await pickLatestVersionFolder(idFolderPath).catch((error: unknown) => {
    throw new PluginDiscoveryFault({ code: (error as NodeJS.ErrnoException)?.code, phase: "List installed plugin versions", pluginId: idFolderName, message: "Could not read the installed plugin versions." });
  });
  if (versionFolderName === null) return null;

  const read = await readSiteManifest(path.join(idFolderPath, versionFolderName), host).catch((error: unknown) => {
    throw new PluginDiscoveryFault({ code: (error as NodeJS.ErrnoException)?.code, phase: "Read installed plugin manifest", pluginId: idFolderName, message: "Could not read the installed plugin manifest." });
  });
  const { manifestValue } = read;
  const errors = manifestReadErrors({ read, idFolderName, builtInIds, host });

  const manifestVersion = readStringField(manifestValue, "version");
  if (manifestVersion !== undefined && manifestVersion !== versionFolderName) {
    errors.push({ code: "VERSION_FOLDER_MISMATCH", file: PLUGIN_MANIFEST_FILENAME,
      message: `manifest version '${manifestVersion}' does not match its install version folder '${versionFolderName}'` });
  }
  // A valid manifest id already matches its folder; invalid manifests cannot claim another slot.
  const id = idFolderName;
  const name = readStringField(manifestValue, "name") ?? idFolderName;

  const record = toDiscoveryRecord({ id, name, version: versionFolderName, source: "site", manifestValue, errors });
  return withPublisherChange(record, idFolderPath, host);
}

async function withPublisherChange(record: PluginDiscoveryRecord, slot: string, host: ManifestHostPorts): Promise<PluginDiscoveryRecord> {
  if (!record.manifest) return record;
  const identity = readPluginIdentity({ manifest: { ...record.manifest }, name: record.id, namespace: host.identityNamespace, legacyNamespace: host.legacyIdentityNamespace });
  const publisher = readDeclaredPublisher({ manifest: record.manifest, qualifiedId: identity.id });
  const publisherChange = await readPublisherChange({ slot, version: record.version, publisher });
  return publisherChange === undefined ? record : { ...record, publisherChange };
}

/** DUP-01 (`ID_DUPLICATE` half — `SHADOWS_BUILT_IN` is already handled per-record inside
 * `validateManifest`, which only ever sees one candidate at a time): a case-insensitive id
 * collision between two SITE plugins can only be detected once every candidate is known, so this
 * runs as a whole-set post-pass over the already-built site records. */
function markCaseInsensitiveDuplicates(
  { records }: { records: readonly PluginDiscoveryRecord[] },
  _optional: Record<string, never> = {},
): PluginDiscoveryRecord[] {
  const countByLowerId = new Map<string, number>();
  for (const record of records) {
    const key = record.id.toLowerCase();
    countByLowerId.set(key, (countByLowerId.get(key) ?? 0) + 1);
  }

  return records.map((record) => {
    const isDuplicate = countByLowerId.get(record.id.toLowerCase())! > 1;
    if (!isDuplicate) return record;

    const errors = [
      ...record.errors,
      { code: "ID_DUPLICATE", file: null, message: `id '${record.id}' collides case-insensitively with another installed site plugin` },
    ];
    return { ...record, errors, status: "invalid" as const, manifest: undefined };
  });
}

/** TB-01: built-ins first (id ascending), then site plugins (id ascending) — the same ordering
 * `hook-registry.ts`'s composition uses, so `PLUGINS_LIST` and hook-composition order never
 * diverge. */
function orderTb01(records: readonly PluginDiscoveryRecord[]): PluginDiscoveryRecord[] {
  const rank = (source: "built-in" | "site") => (source === "built-in" ? 0 : 1);
  return [...records].sort((a, b) => rank(a.source) - rank(b.source) || a.id.localeCompare(b.id));
}

export async function discoverPlugins(
  required: DiscoverPluginsRequired,
  optional: DiscoverPluginsOptional = {}
): Promise<readonly PluginDiscoveryRecord[]> {
  const { builtIns, installDir } = required;
  const builtInIds = builtIns.map((b) => b.manifest.id);

  const builtInRecords = builtIns.map((builtIn) => {
    const errors = validateManifest({ ...required, manifest: builtIn.manifest, folderName: builtIn.manifest.id, builtInIds: [] }).errors;
    return toDiscoveryRecord({
      id: builtIn.manifest.id,
      name: builtIn.manifest.name,
      version: builtIn.manifest.version,
      source: "built-in",
      manifestValue: builtIn.manifest,
      errors,
    });
  });

  let siteRecords: PluginDiscoveryRecord[] = [];
  if (installDir !== undefined) {
    const idFolders = await listInstalledPluginIdFolders(installDir).catch((error: unknown) => {
      throw new PluginDiscoveryFault({ code: (error as NodeJS.ErrnoException)?.code, phase: "List installed plugin packages", message: "Could not read the installed plugin directory." });
    });
    const candidates = await Promise.all(
      idFolders.map((idFolderName) => discoverOneSiteCandidate({ installDir, idFolderName, builtInIds, host: required }, optional))
    );
    siteRecords = markCaseInsensitiveDuplicates({ records: candidates.filter((r): r is PluginDiscoveryRecord => r !== null) });
  }

  const records = orderTb01([...builtInRecords, ...siteRecords]);
  const qualifiedIds = new Set<string>();
  // TB-01 places built-ins first: the incumbent keeps its id; only later claims are invalid.
  // Disabled valid installs still own ids.
  return records.map(record => {
    if (record.status !== "valid" || !record.manifest) return record;
    const identity = readPluginIdentity({ manifest: record.manifest as unknown as Readonly<Record<string, unknown>>, name: record.id, namespace: required.identityNamespace, legacyNamespace: required.legacyIdentityNamespace }, { bundled: record.source === "built-in" });
    if (!qualifiedIds.has(identity.id)) {
      qualifiedIds.add(identity.id);
      return { ...record, warnings: identity.warnings };
    }
    return { ...record, status: "invalid" as const, manifest: undefined, warnings: identity.warnings,
      errors: [...record.errors, { code: "PLUGIN_ID_DUPLICATE", file: null, message: `duplicate publisher-qualified plugin id '${identity.id}'` }],
    };
  });
}
