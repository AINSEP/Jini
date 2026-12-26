import * as fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { ProjectFilesystemPort } from '../core/project-filesystem.js';
import { ProjectError, type ProjectLimits, type RevisionToken, type SkippedProjectFile } from '../core/project.js';
import { checkRevisionPins, PIN_METADATA_BYTES } from './revision-pins.js';
import { assertCandidatePaths, portablePathKey, splitWritablePaths, type ProjectPaths } from './paths.js';

export interface ManifestFile { readonly path: string; readonly hash: string; readonly size: number }
export interface Manifest { readonly version: 1; readonly files: readonly ManifestFile[] }
interface Fingerprint { readonly size: number; readonly mtimeMs: number; readonly ctimeMs: number }
function fingerprint(info: Fingerprint): Fingerprint {
  return { size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs };
}
function sameFingerprint(left: Fingerprint, right: Fingerprint): boolean {
  return left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}
/** Parents of removed managed files, deepest paths pruned first by callers. */
function removedFolders({ before, after }: { before: Manifest; after: Manifest }): Set<string> {
  const kept = new Set(after.files.map(file => file.path)), folders = new Set<string>();
  for (const file of before.files) {
    if (kept.has(file.path)) continue;
    for (let folder = dirname(file.path); folder !== '.'; folder = dirname(folder)) folders.add(folder);
  }
  return folders;
}
export interface Current {
  readonly version: 1;
  readonly root: string;
  readonly revision: string;
  readonly generation: number;
  /** Previously selected revisions, newest first. Legacy v1 pointers omit this field. */
  readonly priorRevisions?: readonly string[];
  readonly revisionPins?: Readonly<Record<string, string>> | undefined;
  readonly pending: { readonly from: string | null } | null;
  readonly observed: Readonly<Record<string, Fingerprint>>;
}
export type StoreCheckpoint = 'objects' | 'manifest' | 'journal' | 'delete' | 'write' | 'prune' | 'clear';
export interface StoreInput { root: string; stateDir: string; paths: ProjectPaths; limits: ProjectLimits; filesystem: ProjectFilesystemPort }
export interface StoreOptions {
  historyLimit?: number;
  /** Internal deterministic process-crash seam; never needed by the public factory. */
  checkpoint?: (input: { step: StoreCheckpoint }) => void | Promise<void>;
}
const HASH = /^[a-f0-9]{64}$/;
// Keep the disk metadata read bounded independently of the host's in-memory undo limit.
const MAX_RETAINED_REVISIONS = 10_000;
// The atomic JSON writer pretty-prints: allow indentation, quotes, comma and newline per ID.
const RETAINED_METADATA_BYTES = MAX_RETAINED_REVISIONS * 72 + 32;

/** Immutable object/revision IDs are SHA-256 of their exact bytes. */
export function digest({ bytes }: { bytes: Uint8Array | string }, _options = {}): string {
  return createHash('sha256').update(bytes).digest('hex');
}
function inside(base: string, target: string): boolean {
  const child = relative(base, target);
  return child === '' || (!child.startsWith(`..${sep}`) && child !== '..' && !isAbsolute(child));
}
function corrupt(message: string): never { throw new ProjectError({ code: 'CORRUPT', message }); }
function assertHash(hash: string): void { if (!HASH.test(hash)) corrupt('invalid content identifier'); }
function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException)?.code === 'ENOENT'; }
/** Absent destinations (or a file where a parent folder was expected) are not errors here. */
async function lstatIfPresent(path: string) {
  return fs.lstat(path).catch(error => {
    if (missing(error) || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return undefined;
    throw error;
  });
}
async function statIfPresent(path: string) {
  return fs.stat(path).catch(error => {
    if (missing(error)) return undefined;
    throw error;
  });
}

/** Reject links and special files even when platform containment permits an in-root alias.
 * Host owns the directory; this recheck is not a sandbox against hostile local processes.
 * @complexity O(depth²) bounded containment probes and O(path length) space.
 */
async function regularPath({ paths, path }: { paths: ProjectPaths; path: string }): Promise<string> {
  const absolute = paths.reader.resolve({ relativePath: path });
  const segments = path.split('/');
  for (let end = 1; end <= segments.length; end += 1) {
    const probe = paths.reader.resolve({ relativePath: segments.slice(0, end).join('/') });
    const info = await lstatIfPresent(probe);
    if (!info) continue;
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) {
      throw new ProjectError({ code: 'INVALID_PATH', message: `link or special file refused: ${path}` });
    }
  }
  return absolute;
}
/** Bounded metadata read; malformed JSON is corruption, never a cue to reset a project. */
async function readJson({ path, maxBytes }: { path: string; maxBytes: number }): Promise<unknown> {
  const handle = await fs.open(path, 'r');
  try {
    const bytes = await readBounded({ handle, maxBytes });
    if (bytes.byteLength > maxBytes) corrupt('metadata exceeds project limits');
    try { return JSON.parse(bytes.toString('utf8')); }
    catch (cause) { throw new ProjectError({ code: 'CORRUPT', message: 'invalid project metadata JSON', cause }); }
  } finally { await handle.close(); }
}
/** Read at most maxBytes + 1 so an oversized file is detected without an unbounded buffer. */
async function readBounded({ handle, maxBytes }: { handle: fs.FileHandle; maxBytes: number }): Promise<Buffer> {
  const bytes = Buffer.alloc(maxBytes + 1);
  let count = 0;
  while (count < bytes.length) {
    const result = await handle.read(bytes, count, bytes.length - count, null);
    if (!result.bytesRead) break;
    count += result.bytesRead;
  }
  return bytes.subarray(0, count);
}
/** Validate manifest structure, portable names, policy and aggregate bounds before any I/O. */
function checkManifest({ value, paths, limits }: { value: unknown; paths: ProjectPaths; limits: ProjectLimits }): Manifest {
  const manifest = value as Manifest | null;
  if (manifest?.version !== 1 || !Array.isArray(manifest.files)) corrupt('unsupported manifest');
  if (manifest.files.length > limits.maxFiles) corrupt('manifest exceeds file limit');
  let bytes = 0;
  const seen = new Set<string>();
  for (const file of manifest.files) {
    checkManifestFile({ file, paths, limits });
    if (seen.has(file.path)) corrupt('duplicate manifest path');
    seen.add(file.path);
    bytes += file.size;
  }
  if (bytes > limits.maxTreeBytes) corrupt('manifest exceeds tree limit');
  assertCandidatePaths({ paths: [...seen] });
  return manifest;
}
/** A safe, non-negative integer no larger than `max` (a stored size is untrusted data). */
function isByteCount(value: number, max = Number.POSITIVE_INFINITY): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= max;
}
/** Code-unit order, independent of locale. */
function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
function checkManifestFile({ file, paths, limits }: { file: ManifestFile; paths: ProjectPaths; limits: ProjectLimits }): void {
  if (!file || typeof file.path !== 'string' || typeof file.hash !== 'string') corrupt('invalid manifest file');
  assertHash(file.hash);
  paths.check({ relativePath: file.path });
  if (!isByteCount(file.size, limits.maxFileBytes)) corrupt('invalid manifest size');
}
function checkCurrent({ value, root }: { value: unknown; root: string }): Current {
  const current = value as (Current & { readonly prior?: readonly string[] }) | null;
  if (current?.version !== 1 || current.root !== root) corrupt('stateDir belongs to another root or schema');
  assertHash(current.revision);
  if (!Number.isSafeInteger(current.generation) || current.generation < 1) corrupt('invalid generation');
  checkPending(current.pending);
  checkObserved(current.observed);
  checkRevisionPins(current.revisionPins);
  const { prior, priorRevisions: canonical, ...journal } = current;
  // Jenzi wrote durable restore points as `prior` in version 1 journals.
  const priorRevisions = canonical === undefined ? prior : canonical;
  // Version 1 pointers written before durable retention have no prior revisions.
  if (priorRevisions === undefined) return journal;
  checkPriorRevisions(priorRevisions);
  return { ...journal, priorRevisions };
}
function checkPriorRevisions(revisions: readonly string[]): void {
  if (!Array.isArray(revisions) || revisions.length > MAX_RETAINED_REVISIONS) corrupt('invalid prior revisions');
  // Only content IDs may be followed as manifest names.
  for (const revision of revisions) assertHash(revision);
}
function checkObserved(observed: Current['observed']): void {
  if (!observed || typeof observed !== 'object' || Array.isArray(observed)) corrupt('invalid observed file metadata');
  for (const value of Object.values(observed)) checkFingerprint(value);
}
function checkFingerprint(value: Fingerprint): void {
  if (!value || typeof value !== 'object') corrupt('invalid file fingerprint');
  if (!isByteCount(value.size)) corrupt('invalid fingerprint size');
  if (!Number.isFinite(value.mtimeMs) || !Number.isFinite(value.ctimeMs)) corrupt('invalid fingerprint timestamps');
}
function checkPending(pending: Current['pending']): void {
  if (pending === null) return;
  if (typeof pending !== 'object' || !pending || !('from' in pending)) corrupt('invalid pending journal');
  if (pending.from !== null) assertHash(pending.from);
}

/** Host state is physically separate from the watched/served tree, in both directions.
 * @throws ProjectError INVALID_PATH when either canonical directory contains the other.
 * @complexity O(path length) plus constant directory I/O.
 */
export async function prepareDirectories({ root, stateDir }: { root: string; stateDir: string }, _options = {}) {
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
  const canonicalRoot = await fs.realpath(root), canonicalState = await fs.realpath(stateDir);
  if (inside(canonicalRoot, canonicalState) || inside(canonicalState, canonicalRoot)) {
    throw new ProjectError({ code: 'INVALID_PATH', message: 'stateDir must be outside and separate from the app root' });
  }
  return { root: canonicalRoot, stateDir: canonicalState };
}

type StoreContext = StoreInput & {
  currentPath: string; objectPath: (hash: string) => string; manifestPath: (hash: string) => string;
  checkpoint: (step: StoreCheckpoint) => Promise<void>; metadataLimit: number; retainLimit: number;
};
/** Content-addressed persistence and idempotent roll-forward. Call mutations inside locked().
 * @complexity O(bytes + files log files + files × depth²) for capture; memory bounded by maxTreeBytes.
 */
export function createProjectStore({ root, stateDir, paths, limits, filesystem }: StoreInput, options: StoreOptions = {}) {
  const currentPath = resolve(stateDir, 'current.json');
  const objectPath = (hash: string) => { assertHash(hash); return resolve(stateDir, 'objects', hash); };
  const manifestPath = (hash: string) => { assertHash(hash); return resolve(stateDir, 'manifests', `${hash}.json`); };
  const checkpoint = async (step: StoreCheckpoint) => { await options.checkpoint?.({ step }); };
  const metadataLimit = limits.maxFiles * 1024 + 4096;

  const retainLimit = Math.min(options.historyLimit ?? 50, MAX_RETAINED_REVISIONS);
  const context: StoreContext = { root, stateDir, paths, limits, filesystem, currentPath, objectPath, manifestPath, checkpoint, metadataLimit, retainLimit };
  return {
    writeCurrent: (current: Current) => filesystem.writeJsonFileAtomicAsync({ filePath: currentPath, data: current }),
    readCurrent: () => readCurrent(context), manifest: (input: { revisionId: string }) => manifest(context, input),
    object: (input: { file: ManifestFile }) => object(context, input),
    prepare: (input: Parameters<typeof prepare>[1]) => prepare(context, input),
    scan: (input: Parameters<typeof scan>[1]) => scan(context, input),
    select: (input: { current: Current | null; revisionId: string; captured?: Readonly<Record<string, Fingerprint>> | undefined }) => select(context, input),
    collect: (input: { revisions: ReadonlySet<string> }) => collect(context, input),
    preflight: (input: { current: Current | null; revisionId: string }) => preflight(context, input),
    observe: (input: { current: Current; observed: Current['observed'] }) => observe(context, input),
    readWorkingFile: (input: { relativePath: string }) => readWorkingFile(context, input),
    locked: <T>(run: () => Promise<T>) => filesystem.withFileLock({ lockPath: resolve(stateDir, 'project.lock'), run }, { staleMs: Infinity, createParent: true }),
    recover: () => recover(context),
  };
}
async function readCurrent(context: StoreContext): Promise<Current | null> {
  const { root, currentPath, metadataLimit } = context;
  const value = await readJson({ path: currentPath, maxBytes: metadataLimit + RETAINED_METADATA_BYTES + PIN_METADATA_BYTES }).catch(error => {
    if (missing(error)) return undefined;
    throw error;
  });
  return value === undefined ? null : checkCurrent({ value, root });
}
async function manifest(context: StoreContext, { revisionId }: { revisionId: string }): Promise<Manifest> {
  const { paths, limits, manifestPath, metadataLimit } = context;
  const value = await readJson({ path: manifestPath(revisionId), maxBytes: metadataLimit });
  const result = checkManifest({ value, paths, limits });
  if (digest({ bytes: JSON.stringify(result) }) !== revisionId) corrupt('manifest digest mismatch');
  return result;
}
async function object(context: StoreContext, { file }: { file: ManifestFile }): Promise<Uint8Array> {
  const { objectPath } = context;
  const handle = await fs.open(objectPath(file.hash), 'r').catch(cause => {
    if (missing(cause)) throw new ProjectError({ code: 'CORRUPT', message: 'referenced object is missing', cause });
    throw cause;
  });
  try {
    const content = await readBounded({ handle, maxBytes: file.size });
    if (content.byteLength !== file.size || digest({ bytes: content }) !== file.hash) corrupt('object digest/size mismatch');
    return content;
  } finally { await handle.close(); }
}
/** Prepare every durable dependency before publishing a pending selection. */
async function prepare(context: StoreContext, { files, verified, capturedEntries }: {
  files: ReadonlyMap<string, Uint8Array>; verified?: ReadonlySet<string>;
  capturedEntries?: readonly ManifestFile[];
}): Promise<string> {
  const { paths, limits, filesystem, manifestPath, checkpoint } = context;
  const entries = capturedEntries
    ? [...capturedEntries]
    : [...files].map(([path, bytes]) => ({ path, hash: digest({ bytes }), size: bytes.byteLength }));
  entries.sort((a, b) => compareCodeUnits(a.path, b.path));
  const value = checkManifest({ value: { version: 1, files: entries }, paths, limits });
  for (const file of entries) {
    if (!verified?.has(file.hash)) await writeObject(context, { file, bytes: files.get(file.path)! });
  }
  await checkpoint('objects');
  const revisionId = digest({ bytes: JSON.stringify(value) });
  const existing = await statIfPresent(manifestPath(revisionId));
  if (existing) await manifest(context, { revisionId });
  else await filesystem.writeJsonFileAtomicAsync({ filePath: manifestPath(revisionId), data: value }, { createParent: true });
  await checkpoint('manifest');
  return revisionId;
}
async function writeObject(context: StoreContext, { file, bytes }: { file: ManifestFile; bytes: Uint8Array }): Promise<void> {
  const { filesystem, objectPath } = context;
  const exists = await statIfPresent(objectPath(file.hash));
  if (exists) await object(context, { file });
  else await filesystem.writeFileAtomicAsync({ filePath: objectPath(file.hash), content: bytes }, { createParent: true });
}
async function observations(context: StoreContext, { files }: Manifest): Promise<Readonly<Record<string, Fingerprint>>> {
  const { paths, limits } = context;
  const result: Record<string, Fingerprint> = Object.create(null);
  for (const file of files) {
    const absolute = await regularPath({ paths, path: file.path });
    const info = await fs.stat(absolute);
    const bytes = await paths.reader.readBytes({ relativePath: file.path, maxBytes: limits.maxFileBytes });
    const after = await fs.stat(absolute);
    // A watcher may rewrite a file immediately after a rename. Do not cache its new timestamp
    // against old object bytes: leaving it unobserved makes the next capture hash the drift.
    if (sameFingerprint(info, after) && digest({ bytes }) === file.hash) result[file.path] = fingerprint(info);
  }
  return result;
}
function capturePaths(context: StoreContext) {
  const { paths, limits } = context;
  const listed = paths.reader.list({});
  if (listed.truncated) throw new ProjectError({ code: 'LIMIT', message: 'tree traversal exceeded limits' });
  // Host-disallowed files remain unmanaged; malformed allowed names are refused rather than hidden:
  // each is left out and reported, so one stray asset cannot make the whole project unusable.
  const { names, skipped } = splitWritablePaths({ paths: listed.files.filter(relativePath => paths.allows({ relativePath })),
    maxDepth: limits.maxDepth });
  assertCandidatePaths({ paths: names });
  return { names, skipped };
}
/** Capture hashes only files whose disk fingerprint changed; unchanged bytes reuse objects. */
async function scan(context: StoreContext, { current, metadataOnly }: { current: Current | null; metadataOnly?: boolean }): Promise<{
  files: Map<string, Uint8Array>; entries: ManifestFile[]; observed: Record<string, Fingerprint>;
  verified: Set<string>; skipped: readonly SkippedProjectFile[];
}> {
  const { limits } = context;
  const { names, skipped } = capturePaths(context);
  const base = current ? await manifest(context, { revisionId: current.revision }) : { files: [] };
  const previous = new Map(base.files.map(file => [file.path, file]));
  const result = await scanFiles(context, { names, previous, observations: current?.observed, metadataOnly });
  return { ...result, skipped };
}

/** Enforce the aggregate bounds for both metadata-only and content captures. */
async function scanFiles(context: StoreContext, { names, previous, observations, metadataOnly }: {
  names: readonly string[]; previous: ReadonlyMap<string, ManifestFile>;
  observations: Current["observed"] | undefined; metadataOnly: boolean | undefined;
}) {
  const { limits } = context;
  const files = new Map<string, Uint8Array>();
  const entries: ManifestFile[] = [];
  const reused = new Set<string>();
  let total = 0;
  const observed: Record<string, Fingerprint> = Object.create(null);
  // Objects already read and digest-checked here; prepare need not read them again.
  const verified = new Map<string, Uint8Array>();
  for (const path of names) {
    const scanned = await scanFile(context, { path, previous: previous.get(path), observed: observations?.[path], verified }, metadataOnly);
    total += scanned.file.size;
    if (total > limits.maxTreeBytes || entries.length >= limits.maxFiles) throw new ProjectError({ code: 'LIMIT', message: 'tree exceeds project limits' });
    entries.push(scanned.file);
    if (scanned.bytes) files.set(path, scanned.bytes);
    observed[path] = scanned.observed;
    if (!scanned.stored) continue;
    reused.add(scanned.file.hash);
    if (scanned.bytes) verified.set(scanned.file.hash, scanned.bytes);
  }
  return { files, entries, observed, verified: reused };
}
async function scanFile(context: StoreContext, { path, previous, observed, verified }: {
  path: string; previous: ManifestFile | undefined; observed: Fingerprint | undefined; verified: ReadonlyMap<string, Uint8Array>;
}, metadataOnly = false): Promise<{ bytes?: Uint8Array; file: ManifestFile; observed: Fingerprint; stored: boolean }> {
  const { paths } = context;
  paths.check({ relativePath: path });
  const absolute = await regularPath({ paths, path });
  const info = await fs.stat(absolute);
  const stored = previous && observed && sameFingerprint(info, observed) ? previous : undefined;
  const source = stored && metadataOnly
    ? await reuseObjectMetadata(context, stored)
    : await readScanBytes(context, { path, stored, verified });
  const after = await fs.stat(absolute);
  if (!sameFingerprint(info, after)) throw new ProjectError({ code: 'CONFLICT', message: `file changed while capturing: ${path}` });
  return { ...source, observed: fingerprint(info), stored: stored !== undefined };
}
/** A metadata capture trusts the unchanged fingerprint already bound to the manifest.
 * Exact content reads still authenticate object bytes against that manifest. */
async function reuseObjectMetadata(context: StoreContext, file: ManifestFile): Promise<{ file: ManifestFile }> {
  const info = await lstatIfPresent(context.objectPath(file.hash));
  if (!info?.isFile() || info.size !== file.size) corrupt('referenced object is missing or has the wrong size');
  return { file };
}

async function readScanBytes(context: StoreContext, { path, stored, verified }: {
  path: string; stored: ManifestFile | undefined; verified: ReadonlyMap<string, Uint8Array>;
}): Promise<{ file: ManifestFile; bytes: Uint8Array }> {
  if (stored) {
    const bytes = verified.get(stored.hash) ?? await object(context, { file: stored });
    if (bytes.byteLength !== stored.size) corrupt('object digest/size mismatch');
    return { bytes, file: stored };
  }
  const bytes = await context.paths.reader.readBytes({ relativePath: path, maxBytes: context.limits.maxFileBytes });
  return { bytes, file: { path, hash: digest({ bytes }), size: bytes.byteLength } };
}

/** Read a published live file without scanning/re-hashing the whole project for every viewer read. */
async function readWorkingFile(context: StoreContext, { relativePath }: { relativePath: string }): Promise<Uint8Array> {
  const { paths, limits } = context;
  await regularPath({ paths, path: relativePath });
  return paths.reader.readBytes({ relativePath, maxBytes: limits.maxFileBytes });
}
async function removeManaged(context: StoreContext, { before, after }: { before: Manifest; after: Manifest }): Promise<void> {
  const { paths, checkpoint } = context;
  const retained = new Set(after.files.map(file => file.path));
  for (const file of before.files) {
    if (retained.has(file.path)) continue;
    try { await fs.rm(await regularPath({ paths, path: file.path }), { force: true }); }
    catch (error) { if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error; }
    await checkpoint('delete');
  }
}
/** Prune only directories that contained a removed managed file; never recurse into exclusions. */
async function prune(context: StoreContext, { before, after }: { before: Manifest; after: Manifest }): Promise<void> {
  const { checkpoint } = context;
  const folders = removedFolders({ before, after });
  for (const folder of [...folders].sort((a, b) => b.split('/').length - a.split('/').length)) {
    await pruneFolder(context, { folder });
  }
  await checkpoint('prune');
}
async function pruneFolder(context: StoreContext, { folder }: { folder: string }): Promise<void> {
  const { paths } = context;
  try { await fs.rmdir(await regularPath({ paths, path: folder })); }
  catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
}
/** On case-insensitive volumes, reusing an empty old directory preserves its old spelling.
 * Remove only empty managed aliases before writes, so a case-only directory rename is real.
 */
async function pruneRenamedFolders(context: StoreContext, { before, after }: { before: Manifest; after: Manifest }): Promise<void> {
  const previous = removedFolders({ before, after: { version: 1, files: [] } });
  const next = removedFolders({ before: after, after: { version: 1, files: [] } });
  const aliases = new Map([...next].map(folder => [portablePathKey({ path: folder }), folder]));
  for (const folder of [...previous].sort((a, b) => b.length - a.length)) {
    const alias = aliases.get(portablePathKey({ path: folder }));
    if (alias !== undefined && alias !== folder) await pruneFolder(context, { folder });
  }
}
/** Pre-read/verify every object before the first deletion. Pending remains until all writes land. */
async function materialize(context: StoreContext, { current }: { current: Current }): Promise<Current> {
  const { paths, filesystem, currentPath, checkpoint } = context;
  const after = await manifest(context, { revisionId: current.revision });
  const before = current.pending?.from ? await manifest(context, { revisionId: current.pending.from }) : { version: 1 as const, files: [] };
  const previous = new Map(before.files.map(file => [file.path, file.hash]));
  const writes = after.files.filter(file => previous.get(file.path) !== file.hash);
  const bytes = new Map<string, Uint8Array>();
  for (const file of after.files) bytes.set(file.path, await object(context, { file }));
  await removeManaged(context, { before, after });
  await pruneRenamedFolders(context, { before, after });
  // Empty folders blocking a directory-to-file transition must be removed before writing it.
  for (const file of writes) await removeBlockingFolder(context, { path: file.path, before });
  for (const file of writes) {
    await filesystem.writeFileAtomicAsync({ filePath: await regularPath({ paths, path: file.path }), content: bytes.get(file.path)! },
      { createParent: true, refuseSymlink: true, defaultMode: 0o644 });
    await checkpoint('write');
  }
  await prune(context, { before, after });
  const settled: Current = { ...current, pending: null, observed: await observations(context, after) };
  await filesystem.writeJsonFileAtomicAsync({ filePath: currentPath, data: settled });
  await checkpoint('clear');
  return settled;
}
async function removeBlockingFolder(context: StoreContext, { path, before }: { path: string; before: Manifest }): Promise<void> {
  const { paths } = context;
  const destination = await regularPath({ paths, path });
  const info = await lstatIfPresent(destination);
  if (!info?.isDirectory()) return;
  const folders = removedFolders({ before, after: { version: 1, files: [] } });
  for (const folder of [...folders].sort((a, b) => b.length - a.length)) {
    if (folder.startsWith(`${path}/`)) await pruneFolder(context, { folder });
  }
  await fs.rmdir(destination);
}
/** Refuse unsafe/unmanaged obstructions before the journal commit point. */
async function preflight(context: StoreContext, { current, revisionId }: { current: Current | null; revisionId: string }): Promise<void> {
  const { paths } = context;
  const after = await manifest(context, { revisionId });
  const before: Manifest = current ? await manifest(context, { revisionId: current.revision }) : { version: 1, files: [] };
  const folders = removedFolders({ before, after });
  const kept = new Set(after.files.map(file => file.path));
  const removed = new Set(before.files.filter(file => !kept.has(file.path)).map(file => file.path));
  const sources = new Map(before.files.map(file => [portablePathKey({ path: file.path }), file.path]));
  await assertRenamedFolders(context, { before, after, folders, removed });
  for (const file of after.files) {
    await object(context, { file });
    const target = await regularPath({ paths, path: file.path });
    const info = await lstatIfPresent(target);
    assertManagedDestination({ existsAsFile: info?.isFile() ?? false, path: file.path, sources });
    if (info?.isDirectory()) await assertRemovableFolder(context, { path: file.path, folders, removed });
  }
}
/** An existing filesystem alias must not let a create overwrite a host-disallowed file. */
function assertManagedDestination({ existsAsFile, path, sources }: {
  existsAsFile: boolean; path: string; sources: ReadonlyMap<string, string>;
}): void {
  if (!existsAsFile || sources.has(portablePathKey({ path }))) return;
  throw new ProjectError({ code: 'INVALID_CHANGE', message: `unmanaged file blocks ${path}` });
}
/** A portable case rename cannot silently retain an unmanaged directory under its old spelling. */
async function assertRenamedFolders(context: StoreContext, { before, after, folders, removed }: {
  before: Manifest; after: Manifest; folders: ReadonlySet<string>; removed: ReadonlySet<string>;
}): Promise<void> {
  const previous = removedFolders({ before, after: { version: 1, files: [] } });
  const next = removedFolders({ before: after, after: { version: 1, files: [] } });
  const aliases = new Map([...next].map(folder => [portablePathKey({ path: folder }), folder]));
  for (const path of previous) {
    const alias = aliases.get(portablePathKey({ path }));
    if (alias !== undefined && alias !== path) await assertRemovableFolder(context, { path, folders, removed });
  }
}
async function assertRemovableFolder(context: StoreContext, { path, folders, removed }: {
  path: string; folders: ReadonlySet<string>; removed: ReadonlySet<string>;
}): Promise<void> {
  const { paths } = context;
  const inspect = new Set([path, ...[...folders].filter(folder => folder.startsWith(`${path}/`))]);
  for (const folder of inspect) {
    for (const name of await fs.readdir(await regularPath({ paths, path: folder }))) {
      const child = `${folder}/${name}`;
      if (!folders.has(child) && !removed.has(child)) throw new ProjectError({ code: 'INVALID_CHANGE', message: `unmanaged directory contents block ${path}` });
    }
  }
}
async function recover(context: StoreContext): Promise<Current | null> {
  const current = await readCurrent(context);
  if (!current) return null;
  try { await manifest(context, { revisionId: current.revision }); }
  catch (cause) {
    if (missing(cause)) throw new ProjectError({ code: 'CORRUPT', message: 'current manifest is missing', cause });
    throw cause;
  }
  return current.pending ? materialize(context, { current }) : current;
}
/** Journal is the commit point. Reopen rolls it forward; no rollback or guessed replacement. */
async function select(context: StoreContext, { current, revisionId, captured }: {
  current: Current | null; revisionId: string; captured?: Readonly<Record<string, Fingerprint>> | undefined;
}): Promise<Current> {
  const { filesystem, currentPath, checkpoint } = context;
  await manifest(context, { revisionId });
  const next = selectionJournal(context, current, revisionId, captured);
  await filesystem.writeJsonFileAtomicAsync({ filePath: currentPath, data: next });
  await checkpoint('journal');
  return captured ? next : materialize(context, { current: next });
}
function selectionJournal({ root, retainLimit }: StoreContext, current: Current | null, revisionId: string, captured: Current['observed'] | undefined): Current {
  if (current?.generation === Number.MAX_SAFE_INTEGER) throw new ProjectError({ code: 'LIMIT', message: 'generation exhausted' });
  return { version: 1, root, revision: revisionId, generation: (current?.generation ?? 0) + 1,
    priorRevisions: retainedRevisions(current, revisionId, retainLimit), revisionPins: current?.revisionPins,
    pending: captured ? null : { from: current?.revision ?? null }, observed: captured ?? {} };
}
/** Keep distinct previous selections, most recent first, without pinning the current ID twice. */
function retainedRevisions(current: Current | null, revisionId: string, limit: number): string[] {
  // The first selection has no predecessor.
  if (!current) return [];
  const previous = new Set([current.revision, ...(current.priorRevisions ?? [])]);
  // The selected revision already has its own root.
  previous.delete(revisionId);
  return [...previous].slice(0, limit);
}
/** Refresh a same-content capture's fingerprints without inventing a new revision/generation. */
async function observe(context: StoreContext, { current, observed }: { current: Current; observed: Current['observed'] }): Promise<Current> {
  const { filesystem, currentPath } = context;
  const priorRevisions = current.priorRevisions?.slice(0, context.retainLimit) ?? [];
  // Reopening with a smaller limit must update the durable pins before collection.
  if (priorRevisions.length === (current.priorRevisions?.length ?? 0)
    && JSON.stringify(current.observed) === JSON.stringify(observed)) return current;
  const next = { ...current, observed, priorRevisions };
  await filesystem.writeJsonFileAtomicAsync({ filePath: currentPath, data: next });
  return next;
}
function reachableRevisions(current: Current | null, history: ReadonlySet<string>): Set<string> {
  const revisions = new Set(history);
  // Before the first selection there is no durable root, even if preparation left orphans.
  if (!current) return revisions;
  revisions.add(current.revision);
  for (const revisionId of Object.values(current.revisionPins ?? {})) revisions.add(revisionId);
  for (const revisionId of current.priorRevisions ?? []) revisions.add(revisionId);
  const from = current.pending?.from;
  // An unfinished journal still needs its source manifest to finish removals and writes.
  if (from) revisions.add(from);
  return revisions;
}
/** Both stacks pin manifests and blobs. Expired snapshots do not pin storage indefinitely. */
async function collect(context: StoreContext, { revisions: history }: { revisions: ReadonlySet<string> }): Promise<void> {
  const { stateDir } = context;
  const revisions = reachableRevisions(await readCurrent(context), history);
  const objects = new Set<string>();
  for (const revisionId of revisions) {
    for (const file of (await manifest(context, { revisionId })).files) objects.add(file.hash);
  }
  await removeUnreferenced({ directory: resolve(stateDir, 'manifests'), keep: new Set([...revisions].map(id => `${id}.json`)) });
  await removeUnreferenced({ directory: resolve(stateDir, 'objects'), keep: objects });
}
/** Generated orphan objects/manifests are safe to discard only while holding the project lock. */
async function removeUnreferenced({ directory, keep }: { directory: string; keep: ReadonlySet<string> }): Promise<void> {
  const names = await fs.readdir(directory).catch(error => {
    if (missing(error)) return [];
    throw error;
  });
  for (const name of names) {
    if (!keep.has(name)) await fs.rm(resolve(directory, name), { force: true });
  }
}
export function revisionToken({ current }: { current: Current }, _options = {}): RevisionToken {
  return { revisionId: current.revision, generation: current.generation };
}
export type ProjectStore = ReturnType<typeof createProjectStore>;
