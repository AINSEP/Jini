import type { PluginInstallPreview, PluginInstallInput, PluginInstallerPort, PluginInstallOptions, PluginPublisherChange } from "@jini-ai/core/contracts/site/host-node";
export type { PluginInstallPreview, PluginInstallInput, PluginInstallerPort, PluginInstallOptions };
import { pathExists, readAtMost } from "./open-flags.js";
import { comparePublishers, publishPublisherChange, readDeclaredPublisher } from "./publisher-change.js";
import { PluginInstallError } from '../plugin-tool-errors.js';
import { readPluginIdentity, assertPluginIdentityAvailable } from "@jini-ai/core/plugin-directory";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { runTracedOperation } from "@jini-ai/core/errors/reporter";
/** Local-install environment consent is host-owned; archiveReader owns zip-slip/decompression
 * checks and tierPolicy.checkInstall owns publisher admission. */
/** Site plugin folder installer governed by plugin-install-plan.md, M1a.
 * Installation inspects JSON and bytes only: importing code belongs exclusively to enable.
 * Staging is a sibling of discovery's root, on the same filesystem, so partial copies never list.
 */
import { constants, type Stats } from "node:fs";
import { lstat, realpath, readdir, readFile, open, mkdir, mkdtemp, writeFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { hash } from "./plugin-digest.js";
import * as semver from "semver";
import { validateManifest, validatePluginIdFormat, type PluginManifest } from "../manifest.js";
import type { ArchiveReaderPort, ManifestHostPorts, PluginTierPolicy } from "../ports.js";
import type { PluginActivationRepoPort } from "../activation.js";
import type { PluginConflict } from "../plugin-claims.js";
import { PLUGIN_MANIFEST_FILENAME as MANIFEST, pluginManifestFilenames, type PluginManifestReadOptions, canonicalizePluginManifest } from "../plugin-format.js";

export { PluginInstallError } from '../plugin-tool-errors.js';
export interface PluginInstallDeps extends ManifestHostPorts {
  /** Internal authoring path only: append immutable versions while retaining rollback bytes.
   * Same-version replacement still refuses enabled plugins. Ordinary installs keep their policy. */
  readonly versionAppend?: boolean;
  /** See {@link PluginInstallOptions.signal}. */
  readonly signal?: AbortSignal;
  readonly warn?: (message: string) => void;
  /** Host lifecycle observation for committed installs. */
  readonly observability?: Pick<ObservabilityPort, "trackOperation">;
  readonly archiveReader: ArchiveReaderPort;
  readonly tierPolicy: PluginTierPolicy;
  installDir: string; builtInIds: readonly string[];
  /** Built-in publisher reservations, independent of their local storage ids. Hosts supplying
   * only builtInIds must wrap publication in their cross-family identity-admission transaction;
   * publisher identities cannot be inferred from a local name or extension namespace. */
  readonly builtInManifests?: readonly PluginManifest[];
  /** Installed-neighbour reads only; extraction and publication retain their native effects. */
  readonly identityFilesystem?: Pick<typeof import('node:fs/promises'), 'lstat' | 'readdir' | 'readFile'>;
  repo: Pick<PluginActivationRepoPort, "listAll">;
  /** Names the staged manifest would take that core or an enabled plugin already holds. Install is
   *  site-wide but activation is per workspace: the admin root answers for the workspace it serves
   *  (`composePluginRuntime`); the CLI, which names no workspace, answers none. */
  conflicts: (required: { manifest: PluginManifest }, optional?: Record<string, never>) => Promise<readonly PluginConflict[]>;
}
export interface PluginSnapshotLimits { readonly maxEntries?: number; readonly maxFileBytes?: number; readonly maxTotalBytes?: number }
/** Retained bytes plus the entry count, including empty directories, for authoring preflight. */
export interface PluginPackageSnapshot extends Map<string, Buffer> { readonly entryCount: number }
const MAX_ENTRIES = 4096;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
function fail(code: string, message: string): never { throw new PluginInstallError(code, message); }
const inside = (parent: string, child: string) => child === parent || child.startsWith(parent + path.sep);
function assertRealDirectory(info: Stats, message: string): void {
  if (!info.isDirectory() || info.isSymbolicLink()) fail("PLUGIN_PACKAGE_UNSAFE", message);
}
/** Activation callbacks share this guard; the activation service compensates a rejected enable. */
export async function assertPluginInstallIdle(required: { installDir: string }, _optional: Record<string, never> = {}): Promise<void> {
  if (await pathExists({ target: path.resolve(required.installDir) + "-install-lock" })) fail("PLUGIN_INSTALL_BUSY", "Another install is in progress.");
}

/** Snapshot limits capped at the installer ceilings; a caller may only tighten them. */
function snapshotLimits(limits: PluginSnapshotLimits): Required<PluginSnapshotLimits> {
  for (const limit of Object.values(limits)) {
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) fail('PLUGIN_SNAPSHOT_LIMIT_INVALID', 'Snapshot limits must be positive safe integers.');
  }
  return {
    maxEntries: Math.min(limits.maxEntries ?? MAX_ENTRIES, MAX_ENTRIES),
    maxFileBytes: Math.min(limits.maxFileBytes ?? MAX_FILE_BYTES, MAX_FILE_BYTES),
    maxTotalBytes: Math.min(limits.maxTotalBytes ?? MAX_TOTAL_BYTES, MAX_TOTAL_BYTES),
  };
}

function assertRetainableFile(info: Stats, maxFileBytes: number, remainingBytes: number): void {
  if (!info.isFile() || info.nlink !== 1) fail("PLUGIN_PACKAGE_UNSAFE", "Only regular files without hard links are allowed.");
  if (info.size > maxFileBytes || info.size > remainingBytes) fail("PLUGIN_PACKAGE_TOO_LARGE", "Package exceeds the file or total size limit.");
}

/** One regular, unlinked file's bytes within the limits, refused if it is swapped, grows or shrinks while being read. */
async function readStableFile(required: { target: string; info: Stats; maxFileBytes: number; remainingBytes: number }): Promise<Buffer> {
  const { info, maxFileBytes, remainingBytes } = required;
  assertRetainableFile(info, maxFileBytes, remainingBytes);
  const handle = await open(required.target, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const current = await handle.stat();
    if (!current.isFile() || current.nlink !== 1 || current.ino !== info.ino || current.dev !== info.dev) fail("PLUGIN_PACKAGE_UNSAFE", "Package changed while reading.");
    // A bounded read also protects against a file growing after stat().
    const bytes = await readAtMost({ handle, maxBytes: info.size + 1 });
    if (bytes.length > maxFileBytes || bytes.length > remainingBytes) fail("PLUGIN_PACKAGE_TOO_LARGE", "Package grew past its size limit.");
    if (bytes.length > info.size || (await handle.stat()).size !== bytes.length) fail("PLUGIN_PACKAGE_UNSAFE", "Package changed while reading.");
    return Buffer.from(bytes);
  } finally { await handle.close(); }
}

/** Retain a bounded, link-free byte snapshot for install, loader and authoring consumers. */
export async function snapshotSitePluginPackage({ sourceDir }: { sourceDir: string }, limits: PluginSnapshotLimits = {}): Promise<PluginPackageSnapshot> {
  const { maxEntries, maxFileBytes, maxTotalBytes } = snapshotLimits(limits);
  const files = new Map<string, Buffer>();
  let entries = 0; let total = 0;
  async function walk(dir: string, prefix: string): Promise<void> {
    assertRealDirectory(await lstat(dir), "Package directories must not be symbolic links.");
    for (const name of (await readdir(dir)).sort()) {
      entries += 1;
      if (entries > maxEntries) fail("PLUGIN_PACKAGE_TOO_LARGE", "Package has too many entries.");
      const target = path.join(dir, name); const relative = prefix + name;
      const info = await lstat(target);
      if (info.isSymbolicLink()) fail("PLUGIN_PACKAGE_UNSAFE", "Symbolic links are not allowed.");
      if (info.isDirectory()) { await walk(target, relative + "/"); continue; }
      const bytes = await readStableFile({ target, info, maxFileBytes, remainingBytes: maxTotalBytes - total });
      total += bytes.length; files.set(relative, bytes);
    }
  }
  await walk(sourceDir, ""); return Object.assign(files, { entryCount: entries });
}

/** Files a manifest-only package may carry: documentation, data and images — nothing a browser or
 *  Node would execute. An allowlist, so a new script-like extension is refused by default (SVG is
 *  left out on purpose: it can carry script). */
const DECLARATIVE_DATA_FILE = /(?:^|\/)(?:LICENSE|[^/]+\.(?:json|md|txt|png|jpe?g|gif|webp))$/;

/**
 * Tier rules for a sideloaded package. Tier-1 (AW-7, 2026-10-04) is the manifest-only tier:
 * "zero executable code", so it is safe from any publisher: it may not ship a single
 * code file (its declarations — no code surface, parseable `contentTypes` — are already checked by
 * `validateManifest`). Anything else must
 * still be tier-3 with `server/index.mjs`, because a sideloaded manifest cannot grant itself a
 * verified publisher tier (tier-2 needs the sandbox, which does not exist yet).
 */
function checkTierAndCode(candidate: PluginManifest, files: Map<string, Buffer>, tierPolicy: PluginTierPolicy, optional: PluginManifestReadOptions = {}): void {
  if (candidate.tier === "tier-1") {
    const code = [...files.keys()].filter((key) => !pluginManifestFilenames({}, optional).includes(key) && !DECLARATIVE_DATA_FILE.test(key)); // legacy alias
    if (code.length) fail("PLUGIN_MANIFEST_INVALID", `A declarative (tier-1) plugin must not ship code: ${code.join(", ")}`);
    return;
  }
  if (!files.has("server/index.mjs")) fail("PLUGIN_MANIFEST_INVALID", "server/index.mjs is required.");
  tierPolicy.checkInstall({ manifest: candidate, files });
}

/** The parsed manifest JSON (current name first, then the legacy alias), or a refusal. */
function parseManifestFile(files: Map<string, Buffer>, optional: PluginManifestReadOptions = {}): unknown {
  const filename = pluginManifestFilenames({}, optional).find(name => files.has(name)); // legacy alias
  try { return JSON.parse(filename === undefined ? "" : files.get(filename)!.toString("utf8")); }
  catch { return fail("PLUGIN_MANIFEST_INVALID", `A valid ${MANIFEST} is required.`); }
}

/** Integrity must list exactly every packaged file except plugin manifests, each hash matching.
 * Its shape needs no check here: `validatePackage` only calls this after `validateManifest` passed,
 * which requires `integrity` and refuses anything but a plain object of sha256 strings. */
function assertIntegrity(candidate: PluginManifest, files: Map<string, Buffer>, optional: PluginManifestReadOptions = {}): void {
  const packaged = [...files.keys()].filter((key) => !pluginManifestFilenames({}, optional).includes(key)).sort(); // legacy alias
  if (JSON.stringify(Object.keys(candidate.integrity).sort()) !== JSON.stringify(packaged)) fail("PLUGIN_INTEGRITY_INVALID", "Integrity must list exactly every file except plugin manifests.");
  for (const key of packaged) if (candidate.integrity[key] !== hash(files.get(key)!)) fail("PLUGIN_INTEGRITY_INVALID", `Integrity mismatch: ${key}`);
}

function validatePackage(files: Map<string, Buffer>, deps: PluginInstallDeps): PluginManifest {
  const { builtInIds } = deps;
  const raw = parseManifestFile(files, deps) as PluginManifest | null;
  const id = typeof raw?.id === "string" ? raw.id : "";
  if (builtInIds.some((builtin) => builtin.toLowerCase() === id.toLowerCase())) fail("PLUGIN_SHADOWS_BUILT_IN", "Package id belongs to a built-in plugin.");
  const result = validateManifest({ ...deps, manifest: raw, folderName: id, builtInIds });
  // The manifest's own messages, so a refused declaration says what is wrong with it.
  if (result.errors.length) fail("PLUGIN_MANIFEST_INVALID", result.errors.map((error) => error.message).join("; "));
  // validateManifest owns the id grammar and the version: it refuses a non-object manifest and
  // accepts only a canonical SemVer version (`isExactSemver`), whose alphabet [0-9A-Za-z.+-] starting
  // with a digit is already path-safe — so the version can name an install folder as-is.
  const candidate = raw as PluginManifest;
  checkTierAndCode(candidate, files, deps.tierPolicy, deps);
  // validateManifest already requires a non-blank string name. SDK compatibility is installer-owned.
  if (typeof candidate.sdkRange !== "string" || !semver.validRange(candidate.sdkRange)) fail("PLUGIN_MANIFEST_INVALID", "A name and valid SDK range are required.");
  assertIntegrity(candidate, files, deps);
  return candidate;
}

type IdentityScan = Pick<typeof import('node:fs/promises'), 'lstat' | 'readdir' | 'readFile'>;
type InstalledIdentity = ReturnType<typeof readPluginIdentity> & { readonly publisher?: string };

function identityOf(manifest: PluginManifest, deps: PluginInstallDeps, optional: { bundled?: boolean } = {}): InstalledIdentity {
  return readPluginIdentity({ manifest: manifest as unknown as Readonly<Record<string, unknown>>, name: manifest.id, namespace: deps.identityNamespace, legacyNamespace: deps.legacyIdentityNamespace }, optional);
}

function assertIdentityFree(candidate: InstalledIdentity & { family: string; localId: string }, installed: Parameters<typeof assertPluginIdentityAvailable>[0]['installed']): void {
  try { assertPluginIdentityAvailable({ candidate, installed }); }
  catch { fail("PLUGIN_ID_CONFLICT", "The publisher-qualified plugin id conflicts with an installed package."); }
}

function warnUnavailableSlot(deps: PluginInstallDeps, localId: string, error: unknown): void {
  if (!['ENOENT', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  // A disappearing/unreadable neighbour is isolated; link refusals and other I/O faults remain fatal.
  (deps.warn ?? console.warn)(`Plugin '${localId}': installed slot is unavailable; omitted from identity admission.`);
}

/** Version names in one installed slot, or none when the slot is not a folder or is unavailable. */
async function scanSlotVersions(required: { scan: IdentityScan; slot: string; localId: string; deps: PluginInstallDeps }): Promise<string[]> {
  const { scan, slot } = required;
  try {
    const info = await scan.lstat(slot);
    if (info.isSymbolicLink()) fail("PLUGIN_PACKAGE_UNSAFE", "Installed plugin directory must not be a link.");
    return info.isDirectory() ? await scan.readdir(slot) : [];
  } catch (error) { warnUnavailableSlot(required.deps, required.localId, error); return []; }
}

async function isScannableVersion(required: { scan: IdentityScan; versionDir: string; localId: string; deps: PluginInstallDeps }): Promise<boolean> {
  try {
    const versionInfo = await required.scan.lstat(required.versionDir);
    if (versionInfo.isSymbolicLink()) fail("PLUGIN_PACKAGE_UNSAFE", "Installed plugin version must not be a link.");
    return versionInfo.isDirectory();
  } catch (error) { warnUnavailableSlot(required.deps, required.localId, error); return false; }
}

async function findInstalledManifest(scan: IdentityScan, versionDir: string, optional: PluginManifestReadOptions = {}): Promise<string> {
  for (const filename of pluginManifestFilenames({}, optional)) { // legacy alias
    const candidatePath = path.join(versionDir, filename);
    try { await scan.lstat(candidatePath); return candidatePath; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return path.join(versionDir, MANIFEST);
}

/** The installed version's identity, or undefined (with a warning) when its manifest is unreadable. */
async function readInstalledIdentity(required: { scan: IdentityScan; versionDir: string; localId: string; deps: PluginInstallDeps }): Promise<InstalledIdentity | undefined> {
  const { scan, localId, deps } = required;
  try {
    const manifestPath = await findInstalledManifest(scan, required.versionDir, deps);
    const manifestInfo = await scan.lstat(manifestPath);
    if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()) fail("PLUGIN_PACKAGE_UNSAFE", "Installed plugin manifests must not be links.");
    const installedManifest = JSON.parse(await scan.readFile(manifestPath, "utf8"));
    const identity = readPluginIdentity({ manifest: installedManifest, name: localId, namespace: deps.identityNamespace, legacyNamespace: deps.legacyIdentityNamespace });
    const publisher = readDeclaredPublisher({ manifest: installedManifest, qualifiedId: identity.id });
    return { ...identity, ...(publisher === undefined ? {} : { publisher }) };
  } catch (error) {
    if (error instanceof PluginInstallError) throw error;
    // Preserve link refusals while isolating one broken unrelated manifest.
    (deps.warn ?? console.warn)(`Plugin '${localId}': installed identity manifest is unreadable or invalid; omitted from identity admission.`);
    return undefined;
  }
}

/** Every installed version of one neighbour slot must not already hold the candidate's identity. */
async function assertSlotIdentityFree(required: { scan: IdentityScan; root: string; localId: string; candidate: InstalledIdentity & { family: string; localId: string }; deps: PluginInstallDeps }): Promise<void> {
  const { scan, localId, deps } = required;
  const slot = path.join(required.root, localId);
  const versions = (await scanSlotVersions({ scan, slot, localId, deps })).filter((version) => semver.valid(version) !== null);
  for (const version of versions) {
    const versionDir = path.join(slot, version);
    if (!(await isScannableVersion({ scan, versionDir, localId, deps }))) continue;
    const installed = await readInstalledIdentity({ scan, versionDir, localId, deps });
    if (installed) assertIdentityFree(required.candidate, [{ ...installed, family: "site-runtime", localId, version, enabled: false }]);
  }
}

/** Version folder names in an installed slot, dotfiles excluded; any non-semver name is refused. */
async function readInstalledVersions(slot: string): Promise<string[]> {
  const versions = (await readdir(slot)).filter(name => !name.startsWith('.'));
  if (versions.some(version => !semver.valid(version))) fail('PLUGIN_ID_CONFLICT', 'Existing plugin has an unrecognized version folder.');
  return versions;
}

/** Case aliases, Trash entries and enabled plugins block the slot before its versions are compared. */
async function assertSlotAvailable(required: { manifest: PluginManifest; entries: readonly string[]; root: string; deps: PluginInstallDeps }): Promise<void> {
  const { manifest, root, deps } = required;
  const id = manifest.id.toLowerCase();
  if (required.entries.some((name) => name.toLowerCase() === id && name !== manifest.id)) fail("PLUGIN_ID_CONFLICT", "A plugin id differs only by letter case.");
  if (await pathExists({ target: path.join(path.dirname(root), path.basename(root) + "-trash", manifest.id) })) fail("PLUGIN_IN_TRASH", "Restore or delete this plugin in Trash first.");
  const versionExists = await pathExists({ target: path.join(root, manifest.id, manifest.version) });
  if ((!deps.versionAppend || versionExists) && (await deps.repo.listAll()).some((row) => row.pluginId.toLowerCase() === id && row.enabled)) fail("PLUGIN_ENABLED", "Turn the plugin off in every workspace first.");
}

/** The latest installed version this package upgrades from; downgrades and silent re-installs are refused. */
async function latestInstalledVersion(required: { manifest: PluginManifest; input: PluginInstallInput; slot: string; deps: PluginInstallDeps }): Promise<string | undefined> {
  const { manifest, slot, deps } = required;
  if (!(await pathExists({ target: slot }))) return undefined;
  assertRealDirectory(await lstat(slot), "Installed plugin directory must not be a link.");
  const versions = await readInstalledVersions(slot);
  const latest = versions.sort(semver.rcompare)[0];
  if (latest && semver.lt(manifest.version, latest)) fail("PLUGIN_DOWNGRADE", "Installing an older version is not allowed.");
  if (versions.some((version) => semver.eq(version, manifest.version)) && (deps.versionAppend || !required.input.replace)) fail("PLUGIN_VERSION_EXISTS", deps.versionAppend ? "Version append requires a new version; installed bytes are immutable." : "This version exists. Choose replace explicitly.");
  return latest;
}

type InstallDestination = Pick<PluginInstallPreview, 'upgradeFrom' | 'publisherChange'>;

async function checkDestination(manifest: PluginManifest, input: PluginInstallInput, deps: PluginInstallDeps): Promise<InstallDestination> {
  const root = path.resolve(deps.installDir);
  const scan = deps.identityFilesystem ?? { lstat, readdir, readFile };
  const entries = await scan.readdir(root).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  const candidate = { ...identityOf(manifest, deps), family: "site-runtime", localId: manifest.id };
  assertIdentityFree(candidate, (deps.builtInManifests ?? []).map(builtIn => ({
    ...identityOf(builtIn, deps, { bundled: true }), family: "site-runtime", localId: builtIn.id, version: builtIn.version, enabled: false,
  })));
  for (const localId of entries) await assertSlotIdentityFree({ scan, root, localId, candidate, deps });
  await assertSlotAvailable({ manifest, entries, root, deps });
  const slot = path.join(root, manifest.id);
  const upgradeFrom = await latestInstalledVersion({ manifest, input, slot, deps });
  if (!upgradeFrom) return {};
  const versionDir = path.join(slot, upgradeFrom);
  const previous = await isScannableVersion({ scan, versionDir, localId: manifest.id, deps })
    ? await readInstalledIdentity({ scan, versionDir, localId: manifest.id, deps })
    : undefined;
  const publisher = readDeclaredPublisher({ manifest, qualifiedId: candidate.id });
  const publisherChange = comparePublishers(previous?.publisher, publisher);
  return { upgradeFrom, ...(publisherChange === undefined ? {} : { publisherChange }) };
}

/** Retire obsolete immutable source releases after a successful controlled reload.
 * All workspace active pointers survive, plus the newest three versions for rollback.
 * Uses the installer's publication lock so pruning cannot overlap a package install.
 * @returns Retired version names; dotfiles are unrelated metadata and remain untouched.
 * @throws PluginInstallError for unsafe paths, invalid version slots or an active install.
 * @complexity O(V log V + A) for V installed versions and A activation rows, then one removal per retired version.
 */
export async function pruneSitePluginVersions(required: {
  id: string; installDir: string; repo: Pick<PluginActivationRepoPort, 'listAll'>;
}, _optional: Record<string, never> = {}): Promise<readonly string[]> {
  if (validatePluginIdFormat({ id: required.id }).length) fail('PLUGIN_PACKAGE_UNSAFE', 'Invalid plugin id.');
  const root = path.resolve(required.installDir);
  const slot = path.join(root, required.id);
  for (const target of [root, slot]) assertRealDirectory(await lstat(target), 'Installed plugin directory must not be a link.');
  return withPluginInstallLock({ root, run: async () => {
    const versions = await readInstalledVersions(slot);
    const retained = new Set(versions.sort(semver.rcompare).slice(0, 3));
    for (const row of await required.repo.listAll()) if (row.pluginId === required.id && row.enabled) retained.add(row.version);
    const retired = versions.filter(version => !retained.has(version));
    for (const version of retired) await rm(path.join(slot, version), { recursive: true, force: true });
    return retired;
  } });
}

async function inspect(input: PluginInstallInput, deps: PluginInstallDeps) {
  const files = input.archive !== undefined ? new Map([...await deps.archiveReader({ archive: input.archive })].map(([key, bytes]) => [key, Buffer.from(bytes)])) : await inspectFolder(input.sourceDir!, deps);
  const manifest = validatePackage(files, deps);
  const destination = await checkDestination(manifest, input, deps);
  // Include manifest bytes: changed capabilities/name/version must invalidate human consent too.
  const digest = digestSitePluginSnapshot({ files });
  const identity = identityOf(manifest, deps);
  const preview: PluginInstallPreview = { warnings: identity.warnings, publisherId: identity.id, provides: identity.provides, keywords: identity.keywords, id: manifest.id, name: manifest.name, version: manifest.version, tier: manifest.tier, capabilities: manifest.capabilities, hooks: manifest.hooks, hasCode: manifest.tier !== "tier-1", contentTypes: deps.declarativeContentTypes.parse({ value: manifest.contentTypes }).decls.map((decl) => decl.key), conflicts: await deps.conflicts({ manifest }), digest, ...destination };
  return { files, manifest, preview };
}

async function inspectFolder(source: string, deps: Pick<PluginInstallDeps, "installDir">) {
  const sourceDir = await realpath(source).catch(() => fail("PLUGIN_SOURCE_INVALID", "Source folder was not found."));
  if ((await lstat(source)).isSymbolicLink()) fail("PLUGIN_PACKAGE_UNSAFE", "Source folder must not be a link.");
  // Canonicalize existing ancestors too: lexical checks alone miss symlink aliases.
  async function canonical(target: string): Promise<string> {
    try { return await realpath(target); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      return path.join(await canonical(path.dirname(target)), path.basename(target));
    }
  }
  const root = await canonical(path.resolve(deps.installDir));
  for (const destination of [root, root + "-staging", root + "-trash"]) {
    if (inside(destination, sourceDir) || inside(sourceDir, destination)) fail("PLUGIN_SOURCE_INVALID", "Source must be separate from installed, staging and Trash folders.");
  }
  return snapshotSitePluginPackage({ sourceDir });
}

/** The installer's consent digest, also used to bind site-authored provenance to exact bytes.
 * @returns A SHA-256 digest covering the manifest and every retained file.
 */
export function digestSitePluginSnapshot(required: { files: ReadonlyMap<string, Buffer> }, _optional = {}): string {
  return hash(Buffer.from(JSON.stringify([...required.files].map(([key, bytes]) => [key, hash(bytes)]).sort(([a], [b]) => a! < b! ? -1 : 1))));
}

const BUNDLED_LOAD_MAX_AGE_MS = 60 * 60 * 1000;
const BUNDLED_LOAD_NAME = /^load-[A-Za-z0-9]{6}$/;

/** Clear abandoned bundled copies only within the installer's staging root. */
export async function sweepBundledSitePluginLoads({ installDir }: { installDir: string }, _optional = {}): Promise<void> {
  const root = path.resolve(installDir);
  const stagingRoot = root + "-staging";
  if (!(await pathExists({ target: stagingRoot }))) return;
  assertRealDirectory(await lstat(stagingRoot), "Bundled staging root must be a real directory.");
  const cutoff = Date.now() - BUNDLED_LOAD_MAX_AGE_MS;
  for (const name of await readdir(stagingRoot)) {
    // A crashed install can leave its lock behind. Only aged copies with the staging prefix are swept.
    if (!BUNDLED_LOAD_NAME.test(name)) continue;
    const target = path.join(stagingRoot, name);
    const info = await lstat(target).catch((error: NodeJS.ErrnoException) => {
      // Another startup or the installer may have already cleaned up this entry.
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    // A failed rollback can leave the only previous copy in old. Preserve it for recovery.
    if (info?.isDirectory() && info.mtimeMs < cutoff && !(await pathExists({ target: path.join(target, "old") }))) {
      await rm(target, { recursive: true, force: true });
    }
  }
}

export interface BundledSitePluginSource {
  readonly id: string;
  readonly version: string;
  readonly sourceDir: string;
}

/** Materialize one host-owned bundle before discovery. The host supplies the trusted source.
 * Package loading still applies its regular manifest, SDK and integrity checks.
 * @returns Whether an existing version was replaced.
 */
export async function syncBundledSitePlugin(
  required: BundledSitePluginSource & { installDir: string },
  _optional = {},
): Promise<boolean> {
  const { id, version, sourceDir, installDir } = required;
  if (validatePluginIdFormat({ id }).length || semver.valid(version) !== version) {
    fail("PLUGIN_BUNDLED_PATH_INVALID", "Bundled sync requires a valid plugin id and canonical version.");
  }
  const root = path.resolve(installDir);
  const files = await inspectFolder(sourceDir, { installDir });
  const manifest = parseManifestFile(files, {}) as Partial<PluginManifest> | null;
  if (manifest?.id !== id || manifest.version !== version) {
    fail("PLUGIN_BUNDLED_MANIFEST_MISMATCH", `Bundled manifest must identify ${id}@${version}.`);
  }
  const digest = digestSitePluginSnapshot({ files });
  return withPluginInstallLock({ root, run: () => syncBundledVersion({ root, id, version, files, digest }) });
}

async function syncBundledVersion({ root, id, version, files, digest }: {
  root: string; id: string; version: string; files: Map<string, Buffer>; digest: string;
}): Promise<boolean> {
  const slot = path.join(root, id);
  const liveVersion = path.join(slot, version);
  await ensureBundledDirectory(root);
  await ensureBundledDirectory(slot);
  const installed = await pathExists({ target: liveVersion });
  // Compare actual files so a legacy copy without a receipt can be recognized or refreshed.
  if (installed && digestSitePluginSnapshot({ files: await snapshotSitePluginPackage({ sourceDir: liveVersion }) }) === digest) return false;

  const stagingRoot = root + "-staging";
  await ensureBundledDirectory(stagingRoot);
  const staging = await mkdtemp(path.join(stagingRoot, "load-"));
  let needsRecovery = false;
  try {
    const versionDir = path.join(staging, "version");
    await writeStagedVersion({ versionDir, files });
    const receipt = path.join(staging, "digest");
    await writeFile(receipt, digest + "\n", { flag: "wx" });
    // Keep the receipt outside the version so it cannot affect plugin integrity or discovery.
    await swapVersion({
      versionDir, liveVersion, backup: path.join(staging, "old"),
      commit: () => rename(receipt, path.join(slot, `.${version}.bundled-digest`)),
    });
    return installed;
  } catch (error) {
    // Keep the previous version available when the filesystem also refuses rollback.
    needsRecovery = error instanceof PluginInstallError && error.code === "PLUGIN_INSTALL_RECOVERY_REQUIRED";
    if (needsRecovery) throw error;
    const failure = new PluginInstallError("PLUGIN_BUNDLED_PUBLISH_FAILED", `Could not publish the package or record the digest for ${id}@${version}.`);
    failure.cause = error;
    throw failure;
  } finally {
    if (!needsRecovery) await rm(staging, { recursive: true, force: true });
  }
}

async function ensureBundledDirectory(target: string): Promise<void> {
  await mkdir(target, { recursive: true });
  assertRealDirectory(await lstat(target), "Bundled install directories must be real directories.");
}

export async function computePluginIntegrity(required: { sourceDir: string }, optional: PluginManifestReadOptions = {}): Promise<Record<string, string>> {
  return Object.fromEntries([...await snapshotSitePluginPackage({ sourceDir: required.sourceDir })].filter(([key]) => !pluginManifestFilenames({}, optional).includes(key)).map(([key, bytes]) => [key, hash(bytes)])); // legacy alias
}
export async function previewSitePluginInstall(required: PluginInstallInput & { deps: PluginInstallDeps }, _optional: Record<string, never> = {}): Promise<PluginInstallPreview> {
  return (await inspect(required, required.deps)).preview;
}

/** Directory lock is also cross-process: CLI and admin cannot replace the same site concurrently. */
async function withPluginInstallLock<T>(required: { root: string; run: () => Promise<T> }, _optional: Record<string, never> = {}): Promise<T> {
  const lock = required.root + '-install-lock';
  await mkdir(path.dirname(required.root), { recursive: true });
  try { await mkdir(lock); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') fail('PLUGIN_INSTALL_BUSY', 'Another install is in progress.');
    throw error;
  }
  try { return await required.run(); }
  finally { await rm(lock, { recursive: true, force: true }); }
}

/** Writes the retained bytes (manifest canonicalized) into a fresh staged version folder. */
async function writeStagedVersion(required: { versionDir: string; files: Map<string, Buffer> }, optional: PluginManifestReadOptions = {}): Promise<void> {
  for (const [key, bytes] of canonicalizePluginManifest({ files: required.files }, optional)) { // legacy alias
    const target = path.join(required.versionDir, key);
    await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, bytes, { flag: "wx" });
  }
}

/** Swaps the staged version in; on failure the replaced copy is put back before rethrowing. */
async function swapVersion(required: { versionDir: string; liveVersion: string; backup: string; commit?: () => Promise<void> }): Promise<void> {
  const { versionDir, liveVersion, backup, commit } = required;
  const replaced = await pathExists({ target: liveVersion });
  if (replaced) await rename(liveVersion, backup);
  try {
    await rename(versionDir, liveVersion);
    // A receipt failure is part of publication and must restore the previous version.
    if (commit) await commit().catch(async (error: unknown) => {
      await rename(liveVersion, versionDir);
      throw error;
    });
  }
  catch (error) {
    if (replaced) await rename(backup, liveVersion).catch(() => fail("PLUGIN_INSTALL_RECOVERY_REQUIRED", `Restore the previous version from ${backup} before retrying.`));
    throw error;
  }
}

/** Publishes the staged slot: a first install renames the whole slot, an upgrade swaps one version. */
async function publishStaged(
  required: { live: string; staging: string; manifest: PluginManifest; versionAppend?: boolean | undefined; publisherChange?: PluginPublisherChange },
  _optional: Record<string, never> = {},
): Promise<void> {
  const { live, staging, manifest } = required;
  const stagedSlot = path.join(staging, "new");
  if (!(await pathExists({ target: live }))) { await rename(stagedSlot, live); return; }
  await swapVersion({
    versionDir: path.join(stagedSlot, manifest.version),
    liveVersion: path.join(live, manifest.version),
    backup: path.join(staging, "old"),
    commit: () => publishPublisherChange({ slot: live, version: manifest.version, staging, change: required.publisherChange }),
  });
  // Publish first, retire old versions second: discovery always sees a complete upgrade.
  if (required.versionAppend) return;
  for (const version of await readdir(live)) {
    // Hidden slot metadata is not a version and must survive retirement, just as version readers preserve it.
    if (version.startsWith('.')) continue;
    if (version !== manifest.version) await rm(path.join(live, version), { recursive: true, force: true });
  }
}

type InstallRequest = PluginInstallInput & { expectedDigest: string; deps: PluginInstallDeps };

/** Observe the installer independently of any later activation. */
export async function installSitePlugin(required: InstallRequest, _optional: Record<string, never> = {}): Promise<PluginInstallPreview> {
  return runTracedOperation({ observability: required.deps.observability, name: "plugin.install", work: () => commitSitePlugin(required) });
}

/** Publication and retention use the same installer-owned cross-process lock. */
async function commitSitePlugin(required: InstallRequest): Promise<PluginInstallPreview> {
  const optional = required.deps;
  const root = path.resolve(optional.installDir);
  const { files, manifest, preview: { upgradeFrom: _previousVersion, publisherChange: _previousNotice, ...preview } } = await inspect(required, optional);
  if (preview.digest !== required.expectedDigest) fail("PLUGIN_CHANGED_SINCE_PREVIEW", "Package changed since preview. Review it again.");
  optional.signal?.throwIfAborted();
  for (const target of [root, root + "-staging", root + "-trash"]) {
    if (await pathExists({ target: target })) assertRealDirectory(await lstat(target), "Install, staging and Trash roots must be real directories.");
  }
  return withPluginInstallLock({ root, run: async () => {
    let staging: string | undefined;
    try {
      await mkdir(root + "-staging", { recursive: true });
      staging = await mkdtemp(path.join(root + "-staging", "install-"));
      await writeStagedVersion({ versionDir: path.join(staging, "new", manifest.version), files }, optional);
      const destination = await checkDestination(manifest, required, optional);
      await mkdir(root, { recursive: true });
      optional.signal?.throwIfAborted();
      await publishStaged({ live: path.join(root, manifest.id), staging, manifest, versionAppend: optional.versionAppend, ...destination }).catch((error: unknown) => {
        // Never let cleanup erase the sole remaining copy when rollback itself fails.
        if (error instanceof PluginInstallError && error.code === "PLUGIN_INSTALL_RECOVERY_REQUIRED") staging = undefined;
        throw error;
      });
      return { ...preview, ...destination };
    } finally {
      if (staging) await rm(staging, { recursive: true, force: true });
    }
  } });
}
