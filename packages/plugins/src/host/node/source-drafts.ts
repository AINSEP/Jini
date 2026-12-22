import { pathExists } from "./open-flags.js";
import { PluginReloadApprovalRequiredError, PluginSourceError } from '../plugin-tool-errors.js';
/** Site-scoped source authoring. Drafts never enter discovery; publication belongs to the
 * existing installer. Node filesystem effects live here, host SDK/policy/reload stay ports. */
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import * as semver from 'semver';
import { FileLockTimeoutError, type FileLockPort, type FileLockPortOptions } from '@jini-ai/core/contracts/runtime';
import type { OperationTracker } from '@jini-ai/core/contracts/observability';
import { orFallbackSync, runInTracker } from '@jini-ai/core/errors/idioms';
import { endOnce, startOperation, UNAVAILABLE_ERROR_ID, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { validateManifest, validatePluginIdFormat } from '../manifest.js';
import { PLUGIN_MANIFEST_FILENAME as MANIFEST, pluginManifestFilenames, type PluginManifestReadOptions, canonicalizePluginManifest } from '../plugin-format.js';
import type { ManifestHostPorts } from '../ports.js';
import type { PluginSourcePolicyPort } from '../source-policy.js';
import { computePluginIntegrity, digestSitePluginSnapshot, snapshotSitePluginPackage, type PluginInstallDeps, type PluginInstallerPort, type PluginInstallPreview, type PluginPackageSnapshot } from './install.js';
import { PluginLoadError } from './loader.js';

export { PluginSourceError } from '../plugin-tool-errors.js';
export const PLUGIN_SOURCE_LIMITS = { maxFileBytes: 1024 * 1024, maxTotalBytes: 8 * 1024 * 1024, maxEntries: 512 } as const;
type Options = Record<string, never>;
type Id = { id: string };
type File = Id & { path: string };
export interface PluginSourceSealResult {
  readonly installed: true;
  readonly plugin: PluginInstallPreview;
  readonly reloaded: boolean;
  readonly reloadError?: string;
  /** Incident reference for a plugin that was installed but could not be activated. */
  readonly reloadErrorId?: string;
  readonly rollbackFrom?: string;
}
/** Only relative paths and model-facing facts cross this port; no local filesystem handles. */
export interface PluginSourcePort {
  create(required: Id & { name: string; description: string }, optional?: Options): Promise<{ created: boolean }>;
  open(required: Id, optional?: Options): Promise<{ created: boolean }>;
  list(required: Id, optional?: Options): Promise<{ files: readonly { path: string; bytes: number }[] }>;
  read(required: File, optional?: Options): Promise<{ content: string; bytes: number; digest: string }>;
  write(required: File & { content: string }, optional?: Options): Promise<{ bytesWritten: number }>;
  edit(required: File & { oldString: string; newString: string; replaceAll?: boolean }, optional?: Options): Promise<{ bytesWritten: number; replacements: number }>;
  delete(required: File, optional?: { expectedDigest?: string }): Promise<{ deleted: true }>;
  seal(required: Id, optional?: Options): Promise<PluginSourceSealResult>;
  rollback(required: Id, optional?: Options): Promise<PluginSourceSealResult>;
  isSealedHere(required: Id & { version: string }, optional?: Options): Promise<boolean>;
  /** The capability set (`pluginCapabilitySet`) the owner last approved for this id, if any. */
  readApproval(required: Id, optional?: Options): Promise<readonly string[] | undefined>;
  /** Host-only: called after the owner confirmed an enable. Never exposed as a model tool. */
  recordApproval(required: Id & { capabilities: readonly string[] }, optional?: Options): Promise<void>;
}
export interface PluginSourceDeps extends ManifestHostPorts {
  readonly installDir: string;
  readonly builtInIds: readonly string[];
  readonly installer: PluginInstallerPort;
  readonly observability?: NonNullable<PluginInstallDeps['observability']>;
  readonly reporter?: Pick<ErrorReporter, 'record'>;
  readonly policy: PluginSourcePolicyPort;
  /** The host's cross-process file lock (Node hosts pass `createFileLockPort({ withFileLock })` of `@jini-ai/node-adapters/fs`). Required: a default would re-import platform. */
  readonly fileLock: FileLockPort;
  /** Host-specific opt-in instructions; omitted hosts receive a neutral refusal. */
  readonly localInstallDisabledMessage?: string;
  /** Host ABI text, avoiding an external site's dependency on npm package resolution. */
  readonly scaffoldEntry: string;
  /** Re-enters the validated runtime loader; returns false when this workspace has it OFF. */
  readonly reload: (required: Id, optional?: Options) => Promise<boolean>;
  /** Installer-owned retention runs only after reload succeeds; preserves every active pointer. */
  readonly pruneVersions: (required: Id, optional?: Options) => Promise<readonly string[]>;
}
function fail(code: string, message: string): never { throw new PluginSourceError(code, message); }
function safeId(id: string): void {
  if (typeof id !== 'string' || validatePluginIdFormat({ id }, {}).length) fail('PLUGIN_SOURCE_PATH_INVALID', 'Use a lowercase plugin id of at most 50 characters containing letters, numbers and hyphens.');
}
/** Reject both POSIX and Windows absolute/traversal syntax, even on a POSIX host. */
function isSafeDraftPath(file: string): boolean {
  if (typeof file !== 'string' || !file) return false;
  if (file.includes('\\') || file.includes('\0')) return false;
  if (path.posix.isAbsolute(file) || path.win32.isAbsolute(file)) return false;
  return !file.split('/').some(part => !part || part === '.' || part === '..');
}
function safeFile(file: string): void {
  if (!isSafeDraftPath(file)) {
    fail('PLUGIN_SOURCE_PATH_INVALID', 'File paths must be relative to the draft, without .., absolute paths or empty segments.');
  }
}
/** Checks every existing segment, including the configured root. Like the installer, this
 * rejects links and hardlinks; a hostile concurrent native process is outside this boundary. */
async function confined(root: string, target: string): Promise<void> {
  const relative = path.relative(root, target);
  if (relative) safeFile(relative.split(path.sep).join('/'));
  let current = root;
  for (const segment of ['', ...relative.split(path.sep).filter(Boolean)]) {
    if (segment) current = path.join(current, segment);
    await assertUnlinkedSegment(current, target);
  }
}
/** One existing path segment: never a link or hardlink, and a directory unless it is the target. */
async function assertUnlinkedSegment(current: string, target: string): Promise<void> {
  if (!await pathExists({ target: current })) return;
  const info = await lstat(current);
  if (info.isSymbolicLink() || (info.isFile() && info.nlink !== 1)) fail('PLUGIN_SOURCE_PATH_INVALID', 'Draft and installed paths must not contain symbolic or hard links.');
  if (current !== target && !info.isDirectory()) fail('PLUGIN_SOURCE_PATH_INVALID', 'A parent path is not a directory.');
}
/** Whole-file writes publish by rename, so readers cannot observe a half-written file. */
async function writeAtomic(root: string, target: string, bytes: Buffer): Promise<void> {
  await confined(root, target);
  await mkdir(path.dirname(target), { recursive: true });
  const temporary = await mkdtemp(path.join(path.dirname(target), '.write-'));
  try {
    const file = path.join(temporary, 'file');
    await writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
    await confined(root, target);
    await rename(file, target);
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
function jsonBytes(value: unknown): Buffer { return Buffer.from(JSON.stringify(value, null, 2) + '\n'); }
/** Path segments and bytes of one draft write, bounded before any filesystem probe. */
function draftWriteInput(file: string, content: string): { segments: string[]; bytes: Buffer } {
  // Bound path depth before filesystem probes can fail with an OS-specific path-length error.
  const segments = file.split('/');
  if (segments.length > PLUGIN_SOURCE_LIMITS.maxEntries) fail('PLUGIN_SOURCE_TOO_LARGE', 'Draft exceeds 512 entries.');
  if (typeof content !== 'string') fail('PLUGIN_SOURCE_INPUT_INVALID', 'File content must be a string.');
  const bytes = Buffer.from(content);
  if (bytes.length > PLUGIN_SOURCE_LIMITS.maxFileBytes) fail('PLUGIN_SOURCE_TOO_LARGE', 'A draft file may contain at most 1 MiB.');
  return { segments, bytes };
}
/** How many of the write's path segments do not exist yet under `base`. */
async function missingSegmentCount(base: string, segments: readonly string[]): Promise<number> {
  let missing = 0;
  for (let index = 1; index <= segments.length; index++) {
    if (!await pathExists({ target: path.join(base, ...segments.slice(0, index)) })) missing++;
  }
  return missing;
}
/** The draft's manifest JSON (current name first, then the legacy alias), or a refusal. */
function parseDraftManifest(files: ReadonlyMap<string, Buffer>, manifestFilenames: readonly string[]): unknown {
  const filename = manifestFilenames.find(name => files.has(name)); // legacy alias
  try { return JSON.parse(filename === undefined ? '' : files.get(filename)!.toString('utf8')); }
  catch { return fail('PLUGIN_MANIFEST_INVALID', `A valid ${MANIFEST} is required.`); }
}
/** A declared version above the latest install is kept; otherwise the latest gets a patch bump.
 * Both inputs are already valid SemVer — `latest` comes from `versions()`, which refuses any
 * unrecognized version folder, and `declaredVersion` passed `validateManifest` — so the bump
 * always yields a version and needs no null check. */
function nextSealVersion(latest: string | undefined, declaredVersion: string): string {
  return latest && !semver.gt(declaredVersion, latest) ? new semver.SemVer(latest).inc('patch').version : declaredVersion;
}

function createDraftContext(required: PluginSourceDeps, optional: NonNullable<Parameters<typeof createPluginSourceService>[1]>) {
  const root = path.resolve(required.installDir);
  const drafts = path.join(root, '.drafts');
  const draft = (id: string) => path.join(drafts, id);
  const marker = (id: string, version: string) => path.join(drafts, '.sealed', id, version, 'digest.json');
  // Beside the per-version provenance markers, so version pruning never removes it and no draft
  // path (ids cannot start with '.') can write it. Per site: one approval covers every workspace.
  const approval = (id: string) => path.join(drafts, '.sealed', id, 'approved.json');

  return { required, optional, root, drafts, draft, marker, approval, manifestFilenames: pluginManifestFilenames({}, required) };
}

type DraftContext = ReturnType<typeof createDraftContext>;

async function locked<T>({ ctx, id, action }: { ctx: DraftContext; id: string; action: () => Promise<T> }, options: { createRoot?: boolean } = {}): Promise<T> {
  const { required, optional, root } = ctx;
  /** Cross-process source lock serializes edits with seal snapshots. Installer keeps its own
   * publication lock. Platform records pid/time and reclaims only dead owners; age alone must
   * never steal a long seal from a live process. Token-owned release preserves a replacement. */
  safeId(id);
  if (required.builtInIds.some(builtIn => builtIn.toLowerCase() === id)) fail('PLUGIN_SHADOWS_BUILT_IN', 'Built-in plugin source cannot be edited.');
  await confined(root, root);
  if (options.createRoot) await mkdir(root, { recursive: true });
  if (!options.createRoot && !await pathExists({ target: root })) fail('PLUGIN_SOURCE_DRAFT_MISSING', 'Create or open a plugin draft first.');
  try {
    return await required.fileLock.withFileLock({ lockPath: root + '-source-lock', run: action }, { ...optional.lockPorts, timeoutMs: 100, staleMs: Infinity });
  } catch (error) {
    if (error instanceof FileLockTimeoutError) fail('PLUGIN_SOURCE_BUSY', 'Another source operation is in progress. Retry after it finishes.');
    throw error;
  }
}

async function versions({ ctx, id }: { ctx: DraftContext; id: string }): Promise<string[]> {
  const { root } = ctx;
  const slot = path.join(root, id);
  await confined(root, slot);
  if (!await pathExists({ target: slot })) return [];
  const entries = (await readdir(slot)).filter(name => !name.startsWith('.'));
  if (entries.some(version => !semver.valid(version))) fail('PLUGIN_SOURCE_VERSION_INVALID', 'Installed plugin has an unrecognized version folder.');
  return entries.sort(semver.rcompare);
}

async function snapshot({ ctx, location }: { ctx: DraftContext; location: string }): Promise<PluginPackageSnapshot> {
  const { root } = ctx;
  await confined(root, location);
  if (!await pathExists({ target: location })) fail('PLUGIN_SOURCE_DRAFT_MISSING', 'Open an installed plugin with plugin_source_open or scaffold it with plugin_source_create first.');
  return snapshotSitePluginPackage({ sourceDir: location }, PLUGIN_SOURCE_LIMITS);
}

async function putDraft({ ctx, id, files }: { ctx: DraftContext; id: string; files: ReadonlyMap<string, Buffer> }): Promise<void> {
  const { root, drafts, draft } = ctx;
  await confined(root, draft(id));
  await confined(root, drafts);
  await mkdir(drafts, { recursive: true });
  const staging = await mkdtemp(path.join(drafts, '.open-'));
  try {
    for (const [file, bytes] of canonicalizePluginManifest({ files }, { legacyManifestFilenames: ctx.manifestFilenames })) { safeFile(file); await writeAtomic(root, path.join(staging, file), bytes); } // legacy alias
    await confined(root, draft(id));
    await rename(staging, draft(id));
  } finally { await rm(staging, { recursive: true, force: true }); }
}

async function open({ ctx, id }: { ctx: DraftContext; id: string }): Promise<{ created: boolean }> {
  const { root, draft } = ctx;
  await confined(root, draft(id));
  if (await pathExists({ target: draft(id) })) { await snapshot({ ctx, location: draft(id) }); return { created: false }; }
  const latest = (await versions({ ctx, id }))[0];
  if (!latest) fail('PLUGIN_SOURCE_NOT_INSTALLED', 'No installed version exists. Use plugin_source_create to scaffold this plugin.');
  const files = await snapshot({ ctx, location: path.join(root, id, latest) });
  await putDraft({ ctx, id, files });
  return { created: true };
}

async function write({ ctx, id, file, content }: { ctx: DraftContext; id: string; file: string; content: string }): Promise<{ bytesWritten: number }> {
  const { root, draft } = ctx;
  safeFile(file);
  if (ctx.manifestFilenames.includes(file)) file = MANIFEST; // legacy alias
  const { segments, bytes } = draftWriteInput(file, content);
  const files = await snapshot({ ctx, location: draft(id) });
  await confined(root, path.join(draft(id), file));
  if (await pathExists({ target: path.join(draft(id), file) }) && (await lstat(path.join(draft(id), file))).isDirectory()) fail('PLUGIN_SOURCE_PATH_INVALID', 'The requested file path is a directory.');
  files.set(file, bytes);
  const total = [...files.values()].reduce((sum, value) => sum + value.length, 0);
  // The snapshot count includes empty directories, which a files-only map would miss.
  const addedEntries = await missingSegmentCount(draft(id), segments);
  if (total > PLUGIN_SOURCE_LIMITS.maxTotalBytes || files.entryCount + addedEntries > PLUGIN_SOURCE_LIMITS.maxEntries) fail('PLUGIN_SOURCE_TOO_LARGE', 'Draft exceeds 8 MiB or 512 entries.');
  await writeAtomic(root, path.join(draft(id), file), bytes);
  if (file === MANIFEST) for (const alias of ctx.manifestFilenames) if (alias !== MANIFEST) await rm(path.join(draft(id), alias), { force: true }); // legacy alias
  return { bytesWritten: bytes.length };
}

async function read({ ctx, id, file }: { ctx: DraftContext; id: string; file: string }): Promise<{ content: string; bytes: number; digest: string }> {
  const { draft } = ctx;
  safeFile(file);
  const files = await snapshot({ ctx, location: draft(id) });
  if (ctx.manifestFilenames.includes(file)) file = ctx.manifestFilenames.find(name => files.has(name)) ?? MANIFEST; // legacy alias
  const bytes = files.get(file);
  if (!bytes) fail('PLUGIN_SOURCE_FILE_MISSING', 'The requested file is not in the draft.');
  return { content: bytes.toString('utf8'), bytes: bytes.length, digest: digestSitePluginSnapshot({ files: new Map([[file, bytes]]) }) };
}

function validate({ ctx, id, manifest }: { ctx: DraftContext; id: string; manifest: unknown }): void {
  const { required } = ctx;
  const errors = validateManifest({ ...required, manifest, folderName: id, builtInIds: required.builtInIds }).errors;
  if (errors.length) fail('PLUGIN_MANIFEST_INVALID', errors.map(error => error.message).join('; '));
}

async function publish({ ctx, id, files }: { ctx: DraftContext; id: string; files: ReadonlyMap<string, Buffer> }, rollback: { rollbackFrom?: string } = {}): Promise<PluginSourceSealResult> {
  const { required, optional, root, marker } = ctx;
  /** Install a sealed, immutable copy outside discovery's tree. No alternate installer or ZIP
   * encoder is needed; the folder installer refuses sources inside its own destination. */
  if (!required.policy.localInstallEnabled({}, {})) fail('PLUGIN_LOCAL_INSTALL_DISABLED', required.localInstallDisabledMessage ?? 'Local plugin install is disabled by the host.');
  const raw = parseDraftManifest(files, ctx.manifestFilenames);
  // `validate` checks the manifest against `folderName: id`, so a manifest whose id is missing or
  // differs from the draft id is already refused there (ID_FOLDER_MISMATCH).
  validate({ ctx, id, manifest: raw });
  const manifest = raw as Record<string, unknown>;
  const version = nextSealVersion((await versions({ ctx, id }))[0], String(manifest.version));
  const staging = await mkdtemp(path.join(optional.temporaryDir ?? tmpdir(), 'plugin-source-'));
  try {
    await stageSealedPackage(staging, files, { ...manifest, version }, { legacyManifestFilenames: ctx.manifestFilenames });
    const input = { sourceDir: staging };
    const preview = await required.installer.preview(input, { versionAppend: true });
    const plugin = await required.installer.install({ ...input, expectedDigest: preview.digest }, { versionAppend: true });
    // Host-owned, digest-bound provenance cannot be claimed by a manifest or written through
    // a draft path. Tier-3 has full server access by owner decision (2026-10-09), so this is an
    // assistant-tool boundary, not isolation from executing code. Sandboxing tier-3 is planned for later.
    await writeAtomic(root, marker(id, version), jsonBytes({ digest: plugin.digest }));
    return await reloadAndPrune({ ctx, id, plugin }, rollback);
  } finally { await rm(staging, { recursive: true, force: true }); }
}

/** Writes the draft files, then the manifest with the sealed version and fresh integrity. */
async function stageSealedPackage(staging: string, files: ReadonlyMap<string, Buffer>, manifest: Record<string, unknown>, optional: PluginManifestReadOptions = {}): Promise<void> {
  for (const [file, bytes] of canonicalizePluginManifest({ files }, optional)) { safeFile(file); await writeAtomic(staging, path.join(staging, file), bytes); } // legacy alias
  const integrity = await computePluginIntegrity({ sourceDir: staging }, optional);
  await writeAtomic(staging, path.join(staging, MANIFEST), jsonBytes({ ...manifest, integrity }));
}

async function reloadAndPrune({ ctx, id, plugin }: { ctx: DraftContext; id: string; plugin: PluginInstallPreview }, rollback: { rollbackFrom?: string } = {}): Promise<PluginSourceSealResult> {
  const { required, root, marker } = ctx;
  const tracker = startOperation({ observability: required.observability, name: 'plugin.activate' });
  let reloaded: boolean;
  try {
    reloaded = await runInTracker({ tracker, work: () => required.reload({ id }, {}) });
  } catch (error) {
    return { installed: true, plugin, reloaded: false, ...recordReloadFailure({ error, tracker, reporter: required.reporter }), ...rollback };
  }
  endOnce({ tracker, verdict: { outcome: reloaded ? 'completed' : 'disabled', failed: false } });
  // Failed reloads retain all recovery bytes. The installer owns which versions are safe to
  // retire, including old active pointers belonging to other workspaces.
  for (const retired of await required.pruneVersions({ id }, {})) {
    await confined(root, marker(id, retired));
    await rm(path.dirname(marker(id, retired)), { recursive: true, force: true });
  }
  return { installed: true, plugin, reloaded, ...rollback };
}

function recordReloadFailure({ error, tracker, reporter }: {
  error: unknown; tracker: OperationTracker; reporter: PluginSourceDeps['reporter'];
}): Required<Pick<PluginSourceSealResult, 'reloadError' | 'reloadErrorId'>> {
  const reloadErrorId = orFallbackSync({
    work: () => reporter?.record({ error, tracker, step: 'Activate installed plugin', operation: 'plugin.activate' }).errorId,
    fallback: undefined, step: 'Record plugin activation failure',
  }) ?? UNAVAILABLE_ERROR_ID;
  endOnce({ tracker, verdict: { outcome: 'failed', failed: true } });
  return { reloadErrorId, reloadError: reloadFailureCopy({ error }) };
}

function reloadFailureCopy({ error }: { error: unknown }): string {
  // Only the typed approval refusal carries copy produced by the host's formatter.
  const approvalCopy = orFallbackSync({
    work: () => error instanceof PluginReloadApprovalRequiredError ? `${error.message} (${error.code})` : undefined,
    fallback: undefined, step: 'Read plugin reload approval guidance',
  });
  if (approvalCopy !== undefined) return approvalCopy;
  // The loader's fixed classifications give an author a next step without returning its cause.
  const reason = orFallbackSync({
    work: () => error instanceof PluginLoadError ? error.reason : undefined,
    fallback: undefined, step: 'Classify plugin activation failure',
  });
  if (reason === 'PLUGIN_EXPORT_INVALID') return 'The plugin was installed but its module export is invalid (PLUGIN_EXPORT_INVALID). Review the plugin entry point.';
  if (reason === 'PLUGIN_SETUP_FAILED') return 'The plugin was installed but setup failed (PLUGIN_SETUP_FAILED). Review the setup code before enabling it again.';
  return 'The plugin was installed but could not be activated. Review the activation error before enabling it again.';
}

function draftFileOperations(ctx: DraftContext): Pick<PluginSourcePort, 'create' | 'open' | 'list' | 'read' | 'write'> {
  const { required, root, draft } = ctx;
  return {
    create: ({ id, name, description }, _options = {}) => locked({ ctx, id, action: async () => {
      if (typeof name !== 'string' || !name.trim() || typeof description !== 'string') fail('PLUGIN_SOURCE_INPUT_INVALID', 'A name and description are required.');
      if (Buffer.byteLength(name + description) > 64 * 1024) fail('PLUGIN_SOURCE_TOO_LARGE', 'Scaffold metadata exceeds 64 KiB.');
      await confined(root, draft(id));
      if (await pathExists({ target: draft(id) }) || (await versions({ ctx, id })).length) return open({ ctx, id });
      // Keep the description in the README, where the source editor can show it.
      const manifest = { id, name, version: '0.1.0', engine: 1, sdkRange: '^' + required.pluginSdkBinding.runtimeSdkVersion, tier: 'tier-3', capabilities: [], hooks: [], fields: [], integrity: {} };
      validate({ ctx, id, manifest });
      await putDraft({ ctx, id, files: new Map([[MANIFEST, jsonBytes(manifest)], ['server/index.mjs', Buffer.from(required.scaffoldEntry)], ['README.md', Buffer.from(`${name}\n\n${description}\n\nSite-local tier-3 plugin. Full server access; sandboxing is deferred.\n`)]]) });
      const integrity = await computePluginIntegrity({ sourceDir: draft(id) }, { legacyManifestFilenames: ctx.manifestFilenames });
      await writeAtomic(root, path.join(draft(id), MANIFEST), jsonBytes({ ...manifest, integrity }));
      return { created: true };
    } }, { createRoot: true }),
    open: ({ id }, _options = {}) => locked({ ctx, id, action: () => open({ ctx, id }) }),
    list: ({ id }, _options = {}) => locked({ ctx, id, action: async () => ({ files: [...await snapshot({ ctx, location: draft(id) })].map(([file, bytes]) => ({ path: file, bytes: bytes.length })) }) }),
    read: ({ id, path: file }, _options = {}) => locked({ ctx, id, action: () => read({ ctx, id, file }) }),
    write: ({ id, path: file, content }, _options = {}) => locked({ ctx, id, action: () => write({ ctx, id, file, content }) }),

  };
}

function draftEditOperations(ctx: DraftContext): Pick<PluginSourcePort, 'edit' | 'delete'> {
  const { root, draft } = ctx;
  return {
    edit: ({ id, path: file, oldString, newString, replaceAll }, _options = {}) => locked({ ctx, id, action: async () => {
      const validReplaceAll = replaceAll === undefined || typeof replaceAll === 'boolean';
      if (typeof oldString !== 'string' || !oldString || typeof newString !== 'string' || !validReplaceAll) fail('PLUGIN_SOURCE_INPUT_INVALID', 'Provide a nonempty oldString, a newString and optional boolean replaceAll.');
      const { content, bytes } = await read({ ctx, id, file });
      const parts = content.split(oldString);
      const replacements = parts.length - 1;
      if (!replacements || (replacements > 1 && !replaceAll)) fail('PLUGIN_SOURCE_EDIT_MISMATCH', 'oldString must match exactly once; use more context or replaceAll:true. Nothing was written.');
      // Bound replacement expansion BEFORE joining: many short matches must not allocate a
      // huge string only to have write() refuse it afterwards. write() also checks actual bytes.
      const projectedBytes = bytes + replacements * (Buffer.byteLength(newString) - Buffer.byteLength(oldString));
      if (projectedBytes > PLUGIN_SOURCE_LIMITS.maxFileBytes) fail('PLUGIN_SOURCE_TOO_LARGE', 'An edited draft file may contain at most 1 MiB.');
      return { ...await write({ ctx, id, file, content: parts.join(newString) }), replacements };
    } }),
    delete: ({ id, path: file }, options = {}) => locked({ ctx, id, action: async () => {
      const current = await read({ ctx, id, file });
      if (options.expectedDigest !== undefined && current.digest !== options.expectedDigest) fail('PLUGIN_SOURCE_CHANGED', 'The draft file changed while awaiting approval. Nothing was deleted; review it again.');
      const target = path.join(draft(id), file);
      await confined(root, target);
      await unlink(target);
      return { deleted: true as const };
    } }),

  };
}

function draftPublicationOperations(ctx: DraftContext): Pick<PluginSourcePort, 'seal' | 'rollback' | 'isSealedHere'> {
  const { required, root, draft, marker } = ctx;
  return {
    seal: ({ id }, _options = {}) => locked({ ctx, id, action: async () => publish({ ctx, id, files: await snapshot({ ctx, location: draft(id) }) }) }),
    rollback: ({ id }, _options = {}) => locked({ ctx, id, action: async () => {
      const previous = (await versions({ ctx, id }))[1];
      if (!previous) fail('PLUGIN_SOURCE_NO_ROLLBACK', 'No previous installed version is available.');
      return publish({ ctx, id, files: await snapshot({ ctx, location: path.join(root, id, previous) }) }, { rollbackFrom: previous });
    } }),
    isSealedHere: async ({ id, version }, _options = {}) => {
      safeId(id);
      if (required.builtInIds.some(builtIn => builtIn.toLowerCase() === id) || !await pathExists({ target: root })) return false;
      // Provenance and installed packages are immutable and published by rename. A read needs
      // no source lock; enabling during a seal must not fail with PLUGIN_SOURCE_BUSY.
      if (!semver.valid(version) || !/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(version)) return false;
      const provenance = marker(id, version);
      await confined(root, provenance);
      if (!await pathExists({ target: provenance })) return false;
      const parent = path.dirname(provenance);
      const markers = await snapshotSitePluginPackage({ sourceDir: parent }, PLUGIN_SOURCE_LIMITS);
      const digest = JSON.parse(markers.get(path.basename(provenance))!.toString('utf8')).digest;
      return digest === digestSitePluginSnapshot({ files: await snapshot({ ctx, location: path.join(root, id, version) }) });
    },

  };
}

function draftApprovalOperations(ctx: DraftContext): Pick<PluginSourcePort, 'readApproval' | 'recordApproval'> {
  const { root, approval } = ctx;
  return {
    // Lock-free like isSealedHere: rename-published, and enabling during a seal must not fail BUSY.
    readApproval: async ({ id }, _options = {}) => {
      safeId(id);
      if (!await pathExists({ target: root })) return undefined;
      await confined(root, approval(id));
      if (!await pathExists({ target: approval(id) })) return undefined;
      // A damaged record means "not approved": the owner is simply asked again.
      let parsed: unknown;
      try { parsed = JSON.parse(await readFile(approval(id), 'utf8')).capabilities; } catch { return undefined; }
      return Array.isArray(parsed) && parsed.every(entry => typeof entry === 'string') ? parsed : undefined;
    },
    recordApproval: async ({ id, capabilities }, _options = {}) => {
      safeId(id);
      await mkdir(root, { recursive: true });
      await writeAtomic(root, approval(id), jsonBytes({ capabilities: [...capabilities] }));
    },
  };
}

/** Build the bounded Node draft adapter.
 * @param required Site path and injected manifest, installer, policy and reload owners.
 * @param optional.temporaryDir External sealing staging root; defaults to the OS temp directory.
 * @returns The source tool port. Typed source/install errors describe refusals; filesystem faults reject.
 * @example createPluginSourceService({ ...host, installDir, installer, policy, reload, builtInIds: [], scaffoldEntry }, {})
 * @complexity O(package bytes) per operation, capped at 8 MiB / 512 entries.
 */
export function createPluginSourceService(required: PluginSourceDeps, optional: { temporaryDir?: string; lockPorts?: Pick<FileLockPortOptions, 'clock' | 'process' | 'hostname'> } = {}): PluginSourcePort {
  const ctx = createDraftContext(required, optional);
  return { ...draftFileOperations(ctx), ...draftEditOperations(ctx), ...draftPublicationOperations(ctx), ...draftApprovalOperations(ctx) };
}
