/**
 * @module note-store
 *
 * A dependency-light, filesystem-backed markdown fact store: one markdown
 * file per entry (frontmatter `name`/`description`/`type` + a body), a
 * human-editable `INDEX.md` of bullet links that is the source of truth for
 * which entries are "active" (removing a bullet disables an entry without
 * deleting its file), a minimal on/off `.config.json`, and a change-event
 * stream so a host's UI/SSE layer can react to every write.
 *
 * Layout (under `<dataDir>/<optional.subdir ?? 'notes'>/`):
 * ```
 * INDEX.md            — one bullet per active entry
 * <type>_<slug>.md    — per-entry body + frontmatter
 * .config.json        — { "enabled": true }
 * ```
 *
 * The entry-type taxonomy (`config.validTypes`/`config.defaultType`) is
 * entirely host-supplied — this module has no opinion on what a "type"
 * means beyond validating against the host's declared set.
 *
 * Filesystem safety invariants (see the 2026-07-21 backend security/code
 * review, findings CR-010/SEC-RB-004):
 *  - `optional.subdir` must be a single safe path segment (no separators,
 *    no `.`/`..`); validated synchronously at construction.
 *  - Every operation re-resolves `<dataDir>/<subdir>` with `realpath` and
 *    verifies it is still contained under `realpath(dataDir)` before
 *    touching the filesystem, so a symlink planted after construction
 *    cannot redirect reads/writes/deletes outside the intended root.
 *  - Individual file reads reject symlinks (`lstat`-checked) rather than
 *    following them.
 *  - Entry/index/config replacement goes through write-to-temp-then-rename so a
 *    reader never observes a torn/partial file, and (because `rename`
 *    replaces the destination *name*, not whatever it points to) a
 *    pre-existing symlink at the destination path is atomically replaced
 *    rather than written-through. New entries use an exclusive publish.
 *  - Change-listener exceptions are isolated from the write path: a
 *    throwing listener cannot make an already-committed write look like a
 *    failed API call.
 */
import { promises as nodeFilesystem } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { parseEntryFrontmatter, renderEntryFrontmatter } from './entry-frontmatter.js';
import { randomUUID } from 'node:crypto';
import { buildUpsertChangeEvent, isValidUpsertInput, resolveUpsertEntryId } from './note-upsert.js';
import { assertSafeSubdir } from './note-subdir.js';

export interface NoteStoreConfig {
  /** The entry-type buckets a host's notes may declare (host-owned taxonomy). */
  validTypes: readonly string[];
  /** Type substituted when a stored/patched type is missing or not in `validTypes`. */
  defaultType: string;
}

/** Native filesystem adapter contract; its methods retain the Node protocol. */
export type NoteStoreFilesystemPort = Pick<typeof nodeFilesystem,
  'mkdir' | 'realpath' | 'lstat' | 'readFile' | 'readdir' | 'open' | 'rename' | 'unlink'>
  & Partial<Pick<typeof nodeFilesystem, 'link'>>;

export interface NoteStoreOptionalArgs {
  /** Single safe segment under each supplied data root. */
  subdir?: string;
  filesystem?: NoteStoreFilesystemPort;
  now?: () => number;
  /** Unique, safe filename segment for an atomic-write temporary file. */
  ids?: () => string;
}

export interface NoteUpsertInput {
  id?: string;
  name: string;
  description?: string;
  type: string;
  body?: string;
}
export interface NoteTreePatch { name?: string; description?: string; type?: string; body?: string }

export type NoteChangeKind = 'upsert' | 'delete' | 'index' | 'config';

export interface NoteChangeEvent {
  kind: NoteChangeKind;
  id?: string;
  name?: string;
  description?: string;
  type?: string;
  source?: string;
  enabled?: boolean;
  at: number;
}

export interface NoteEntrySummary {
  id: string;
  name: string;
  description: string;
  type: string;
  updatedAt: number;
}

export interface NoteEntry extends NoteEntrySummary {
  body: string;
}

export interface NoteTreeNode {
  id: string;
  parentId: string | null;
  path: string;
  name: string;
  description: string;
  kind: 'folder' | 'entry';
  type: string;
  createdAt: string;
  updatedAt: string;
  childrenCount: number;
}

export interface NoteStoreOptions {
  enabled: boolean;
}

/**
 * Thrown by `readConfig`/`writeConfig` when the on-disk config cannot be
 * trusted (corrupt JSON, permission denied, or the store directory escapes
 * its data root) — deliberately distinct from "genuinely missing" (which
 * still defaults to `{ enabled: true }`), so a permission/corruption
 * failure cannot silently re-enable memory.
 */
export class NoteStoreConfigError extends Error {
  readonly code: string;
  constructor({ message, code }: { message: string; code: string }, { cause }: { cause?: unknown } = {}) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'NoteStoreConfigError';
    this.code = code;
  }
}

/** A configured note store bound to one type taxonomy; each `dataDir` passed to its methods is an independent store instance on disk. */
export interface NoteStore {
  readonly events: EventEmitter;
  dir(required: { dataDir: string }): string;
  deriveId(required: { type: string; name: string }): string;
  readConfig(required: { dataDir: string }): Promise<NoteStoreOptions>;
  writeConfig(required: { dataDir: string; patch: Partial<NoteStoreOptions> }): Promise<NoteStoreOptions>;
  readIndex(required: { dataDir: string }): Promise<string>;
  writeIndex(required: { dataDir: string; body: string }, optional?: { silent?: boolean }): Promise<void>;
  listEntries(required: { dataDir: string }): Promise<NoteEntrySummary[]>;
  /** Active entries are those linked in the host-editable INDEX.md. */
  listActiveEntries(required: { dataDir: string }): Promise<NoteEntrySummary[]>;
  readEntry(required: { dataDir: string; id: string }): Promise<NoteEntry | null>;
  /** Check and write under the same mutation queue as other note changes. */
  createEntry?(required: { dataDir: string; input: NoteUpsertInput }, optional?: { replace?: boolean }):
    Promise<{ kind: 'exists'; reason?: 'id-collision' } | { kind: 'created' | 'replaced'; entry: NoteEntry }>;
  upsertEntry(required: { dataDir: string; input: NoteUpsertInput }, optional?: { silent?: boolean; source?: string }): Promise<NoteEntry>;
  deleteEntry(required: { dataDir: string; id: string }): Promise<void>;
  updateTreeNode(required: { dataDir: string; id: string; patch: NoteTreePatch }): Promise<NoteEntry>;
  buildTree(required: { dataDir: string }): Promise<NoteTreeNode[]>;
}

const INDEX_FILE = 'INDEX.md';
const CONFIG_FILE = '.config.json';
const DEFAULT_INDEX = '# Notes\n\nOne bullet per active entry. Removing a bullet disables that entry from\nfuture reads; the underlying file stays on disk.\n\n';
// Name group tolerates backslash-escaped `]`/`[`/`(`/`)` (see `escapeIndexText`)
// so an escaped bracket/paren inside a rendered name doesn't terminate the
// match early; the href group is unaffected (link targets are always a
// validated `<id>.md`, which never contains `)`).
const INDEX_LINK_RE = /^\s*-\s+\[((?:\\.|[^\\\]])+)\]\(([^)]+)\)(?:\s+—\s+(?:\S.*)?)?$/;

function isValidId(id: string): boolean {
  return /^[a-z0-9_]+$/.test(id) && id.length <= 96;
}

/**
 * Escapes a note name/description for safe embedding as Markdown link text
 * inside `INDEX.md`: newlines are collapsed to a space (an embedded
 * newline could otherwise inject an extra physical line that reads as a
 * new bullet), and `\`, `[`, `]`, `(`, `)` are backslash-escaped (standard
 * CommonMark literal-punctuation escaping) so embedded link syntax cannot
 * be interpreted as a second, attacker-controlled link/bullet by a
 * Markdown renderer or by this module's own `INDEX_LINK_RE` on a later
 * read.
 */
function escapeIndexText(value: string): string {
  return value
    .replace(/\r\n|\r|\n/g, ' ')
    .replace(/[\\[\]()]/g, (c) => `\\${c}`)
    .trim();
}

function capitalize(s: string): string {
  return s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1);
}

/** Per-store ports, taxonomy and mutation queue shared by the helpers below. */
interface NoteStoreState {
  readonly fsp: NonNullable<NoteStoreOptionalArgs['filesystem']>;
  readonly now: () => number;
  readonly ids: () => string;
  readonly validTypes: ReadonlySet<string>;
  readonly subdir: string;
  readonly events: EventEmitter;
  readonly mutationTails: Map<string, Promise<void>>;
  readonly config: NoteStoreConfig;
}

/**
 * Serialize public mutations per directory in this store so index/config
 * read-modify-writes cannot lose updates. Internal calls stay unqueued to
 * avoid waiting on their own mutation. Rejections reach the caller without
 * poisoning later work; settled directories release their queue state.
 * O(1) scheduling per mutation, excluding the operation and path length.
 */
function serializeMutation<T>(s: NoteStoreState, { dataDir, operation }: {
  dataDir: string;
  operation: () => Promise<T>;
}, { _optional = {} }: { _optional?: Record<string, never> } = {}): Promise<T> {
  const { mutationTails } = s;
  const key = path.resolve(dir(s, { dataDir }));
  const previous = mutationTails.get(key) ?? Promise.resolve();
  const result = previous.then(operation);
  const tail = result.then(() => undefined, () => undefined);
  mutationTails.set(key, tail);
  void tail.then(() => {
    if (mutationTails.get(key) === tail) mutationTails.delete(key);
  });
  return result;
}

/**
 * Resolve `<dataDir>/<subdir>` and verify — via `realpath`, which follows
 * symlinks — that it is still contained under `realpath(dataDir)`. Rejects
 * a `subdir` (or an intermediate symlink) that redirects storage outside
 * the intended root. When `create` is true, the directory chain is created
 * first (matching the store's historical "writes create their directory"
 * behavior); read paths never create directories as a side effect.
 */
async function resolveContainedDir({ state, dataDir, create }: { state: NoteStoreState; dataDir: string; create: boolean }): Promise<string> {
  const { fsp } = state;
  const lexicalDir = dir(state, { dataDir });
  if (create) await fsp.mkdir(lexicalDir, { recursive: true });
  const realRoot = await fsp.realpath(dataDir);
  const realTarget = await fsp.realpath(lexicalDir);
  const rel = path.relative(realRoot, realTarget);
  const contained = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  if (!contained) {
    throw new Error(
      `note store: resolved directory "${realTarget}" escapes its data root "${realRoot}" (check the "subdir" option and for a symlink)`,
    );
  }
  return realTarget;
}

/** Reads a file only if it is a regular file (not a symlink/directory/device), rejecting via `lstat` rather than following. */
async function readRegularFileStrict(s: NoteStoreState, { filePath }: { filePath: string }): Promise<{ raw: string; mtimeMs: number }> {
  const { fsp } = s;
  const st = await fsp.lstat(filePath);
  if (!st.isFile()) {
    const err = new Error(`refusing to read non-regular-file path: ${filePath}`) as NodeJS.ErrnoException;
    err.code = 'ENOTREG';
    throw err;
  }
  const raw = await fsp.readFile(filePath, 'utf8');
  return { raw, mtimeMs: st.mtimeMs };
}

function isMissingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

/** Best-effort reads can skip inaccessible entries. A create must distinguish missing files from read failures. */
async function readRegularFileOrNull(s: NoteStoreState, { filePath }: { filePath: string }, { strict = false } = {}): Promise<{ raw: string; mtimeMs: number } | null> {
  try {
    return await readRegularFileStrict(s, { filePath });
  } catch (error) {
    if (strict && !isMissingFile(error)) throw error;
    return null;
  }
}

async function syncNoteFile(handle: Awaited<ReturnType<NoteStoreFilesystemPort['open']>>, data: string): Promise<void> {
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function alreadyExists(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'EEXIST';
}

/** Older adapters can still reserve the destination with open('wx'). */
async function writeExclusiveFile({ fsp, filePath, data }: { fsp: NoteStoreFilesystemPort; filePath: string; data: string }): Promise<boolean> {
  const handle = await fsp.open(filePath, 'wx').catch(error => {
    if (alreadyExists(error)) return null;
    throw error;
  });
  if (!handle) return false;
  try {
    await syncNoteFile(handle, data);
    return true;
  } catch (error) {
    await fsp.unlink(filePath).catch(() => {});
    throw error;
  }
}

/**
 * Write `data` to `filePath` via a same-directory temp file plus atomic
 * rename, so a concurrent reader or a crash mid-write never observes a
 * torn/partial file. Because `rename` replaces the destination *name*
 * rather than following it, this is also symlink-safe: if `filePath`
 * happened to be a pre-existing symlink, the rename atomically replaces
 * the symlink itself with the new regular file instead of writing through
 * it to whatever it pointed at.
 */
async function atomicWriteFile(s: NoteStoreState, { filePath, data }: { filePath: string; data: string }, { exclusive = false } = {}): Promise<boolean> {
  const { fsp, ids } = s;
  if (exclusive && !fsp.link) return writeExclusiveFile({ fsp, filePath, data });
  const tempId = ids();
  if (!/^[a-zA-Z0-9_.-]+$/.test(tempId)) throw new Error('invalid temporary note file id');
  const dirName = path.dirname(filePath);
  const tmpPath = path.join(
    dirName,
    `.${path.basename(filePath)}.${tempId}.tmp`,
  );
  const handle = await fsp.open(tmpPath, 'wx');
  try {
    await syncNoteFile(handle, data);
    if (!exclusive) {
      await fsp.rename(tmpPath, filePath);
      return true;
    }
    // Link the complete file without replacing a name another store has already claimed.
    return await fsp.link!(tmpPath, filePath).then(() => true, error => {
      if (alreadyExists(error)) return false;
      throw error;
    });
  } finally {
    await fsp.unlink(tmpPath).catch(() => {});
  }
}

function emitChange(s: NoteStoreState, event: Omit<NoteChangeEvent, 'at'>): void {
  const { now, events } = s;
  // A throwing listener must not turn an already-committed write into an
  // apparent API failure — isolate listener exceptions from the caller.
  try {
    events.emit('change', { ...event, at: now() });
  } catch {
    // Intentionally swallowed; see doc comment above.
  }
}

function isValidType(s: NoteStoreState, t: unknown): t is string {
  const { validTypes } = s;
  return typeof t === 'string' && validTypes.has(t);
}

function dir(s: NoteStoreState, { dataDir }: { dataDir: string }): string {
  const { subdir } = s;
  return path.join(dataDir, subdir);
}

function deriveId({ state, type, name }: { state: NoteStoreState; type: string; name: string }): string {
  const safeType = isValidType(state, type) ? type : state.config.defaultType;
  const raw = String(name || '');
  // Each run of non-slug characters becomes one underscore, so one at either end is enough.
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '').slice(0, 48);
  if (cleaned.length > 0) return `${safeType}_${cleaned}`;
  // FNV-1a 32-bit on the original name — deterministic, dependency-free,
  // and avoids colliding two purely-non-ASCII names on the same fallback slug.
  let h = 0x811c9dc5 >>> 0;
  for (let i = 0; i < raw.length; i++) {
    h = (h ^ raw.charCodeAt(i)) >>> 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${safeType}_n${h.toString(36)}`;
}

async function containedEntryPath(s: NoteStoreState, { dataDir, id, create }: { dataDir: string; id: string; create: boolean }): Promise<string> {
  if (!isValidId(id)) throw new Error('invalid note id');
  const base = await resolveContainedDir({ state: s, dataDir, create });
  return path.join(base, `${id}.md`);
}

async function containedStoreFilePath({ state, dataDir, create, filename }: {
  state: NoteStoreState; dataDir: string; create: boolean; filename: typeof INDEX_FILE | typeof CONFIG_FILE;
}): Promise<string> {
  const base = await resolveContainedDir({ state, dataDir, create });
  return path.join(base, filename);
}

async function readConfig(s: NoteStoreState, { dataDir }: { dataDir: string }): Promise<NoteStoreOptions> {
  let raw: string;
  try {
    const filePath = await containedStoreFilePath({ state: s, dataDir, create: false, filename: CONFIG_FILE });
    ({ raw } = await readRegularFileStrict(s, { filePath }));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return { enabled: true };
    // Anything else — corrupt/unreadable file, permission denied, a
    // symlink rejected by readRegularFileStrict, or the directory itself
    // escaping its root — must not silently re-enable memory.
    throw new NoteStoreConfigError(
      { message: `note store config could not be read; refusing to default to "enabled" (${(err as Error).message})`, code: code ?? 'EUNKNOWN' },
      { cause: err },
    );
  }
  let parsed: { enabled?: unknown };
  try {
    parsed = JSON.parse(raw) as { enabled?: unknown };
  } catch (err) {
    throw new NoteStoreConfigError(
      { message: 'note store config is corrupt JSON; refusing to default to "enabled"', code: 'EPARSE' },
      { cause: err },
    );
  }
  return { enabled: parsed?.enabled !== false };
}

async function writeConfig(s: NoteStoreState, { dataDir, patch }: { dataDir: string; patch: Partial<NoteStoreOptions> }): Promise<NoteStoreOptions> {
  const current = await readConfig(s, { dataDir });
  const next: NoteStoreOptions = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
  };
  const filePath = await containedStoreFilePath({ state: s, dataDir, create: true, filename: CONFIG_FILE });
  await atomicWriteFile(s, { filePath, data: JSON.stringify(next, null, 2) });
  if (current.enabled !== next.enabled) emitChange(s, { kind: 'config', enabled: next.enabled });
  return next;
}

async function readIndex(s: NoteStoreState, { dataDir }: { dataDir: string }, { strict = false } = {}): Promise<string> {
  try {
    const filePath = await containedStoreFilePath({ state: s, dataDir, create: false, filename: INDEX_FILE });
    const found = await readRegularFileOrNull(s, { filePath }, { strict });
    return found ? found.raw : DEFAULT_INDEX;
  } catch (error) {
    if (strict && !isMissingFile(error)) throw error;
    return DEFAULT_INDEX;
  }
}

async function writeIndex(s: NoteStoreState, { dataDir, body }: { dataDir: string; body: string }, { silent }: { silent?: boolean } = {}): Promise<void> {
  const filePath = await containedStoreFilePath({ state: s, dataDir, create: true, filename: INDEX_FILE });
  await atomicWriteFile(s, { filePath, data: body });
  if (!silent) emitChange(s, { kind: 'index' });
}

function summarize(s: NoteStoreState, { id, raw, mtime }: { id: string; raw: string; mtime: number }): { summary: NoteEntrySummary; body: string } {
  const { config } = s;
  const { data, body } = parseEntryFrontmatter({ raw });
  const type = isValidType(s, data.type) ? data.type : config.defaultType;
  return {
    summary: { id, name: data.name || id, description: data.description, type, updatedAt: mtime },
    body: body.trimStart(),
  };
}

async function listEntries(s: NoteStoreState, { dataDir }: { dataDir: string }, { strict = false } = {}): Promise<NoteEntrySummary[]> {
  const { fsp } = s;
  let base: string;
  let names: string[] = [];
  try {
    base = await resolveContainedDir({ state: s, dataDir, create: false });
    names = await fsp.readdir(base);
  } catch (error) {
    if (strict && !isMissingFile(error)) throw error;
    return [];
  }
  const out: NoteEntrySummary[] = [];
  const entryFiles = names.filter((name) => name.endsWith('.md') && isValidId(name.slice(0, -3)));
  for (const name of entryFiles) {
    const id = name.slice(0, -3);
    const filePath = path.join(base, name);
    // A best-effort listing can skip an unreadable file so it doesn't shadow the rest.
    const found = await readRegularFileOrNull(s, { filePath }, { strict });
    if (found) out.push(summarize(s, { id, raw: found.raw, mtime: found.mtimeMs }).summary);
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return out;
}

async function listActiveEntries({ state, dataDir }: { state: NoteStoreState; dataDir: string }): Promise<NoteEntrySummary[]> {
  const [entries, indexBody] = await Promise.all([listEntries(state, { dataDir }), readIndex(state, { dataDir })]);
  const linkedIds = parseIndexLinkIds(indexBody);
  return entries.filter((entry) => linkedIds.has(entry.id));
}

async function readEntry(s: NoteStoreState, { dataDir, id }: { dataDir: string; id: string }, { strict = false } = {}): Promise<NoteEntry | null> {
  try {
    const filePath = await containedEntryPath(s, { dataDir, id, create: false });
    const found = await readRegularFileOrNull(s, { filePath }, { strict });
    if (!found) return null;
    const { summary, body } = summarize(s, { id, raw: found.raw, mtime: found.mtimeMs });
    return { ...summary, body };
  } catch (error) {
    if (strict && !isMissingFile(error)) throw error;
    return null;
  }
}

function parseIndexLinkIds(indexBody: string): Set<string> {
  const ids = new Set<string>();
  for (const line of indexBody.split(/\r?\n/)) {
    // Group 2 is `([^)]+)` (one-or-more, mandatory), so it is set whenever the line matches.
    const target = INDEX_LINK_RE.exec(line)?.[2];
    if (target === undefined || !target.endsWith('.md') || target === INDEX_FILE) continue;
    const id = target.slice(0, -3);
    if (isValidId(id)) ids.add(id);
  }
  return ids;
}

async function ensureIndexHasEntry(s: NoteStoreState, { dataDir, id, name, description }: { dataDir: string; id: string; name: string; description: string },
  { indexSnapshot }: { indexSnapshot?: string | undefined } = {},
): Promise<void> {
  const current = indexSnapshot ?? await readIndex(s, { dataDir });
  const lines = current.split(/\r?\n/);
  const link = `${id}.md`;
  const safeName = escapeIndexText(name) || id;
  const safeDesc = escapeIndexText(description);
  const newLine = safeDesc ? `- [${safeName}](${link}) — ${safeDesc}` : `- [${safeName}](${link})`;
  const existing = lines.findIndex((line) => INDEX_LINK_RE.exec(line)?.[2] === link);
  if (existing >= 0) {
    lines[existing] = newLine;
  } else {
    if (lines.at(-1) !== '') lines.push('');
    lines.push(newLine);
  }
  // Silent: the caller emits its own change event for the write as a whole.
  await writeIndex(s, { dataDir, body: lines.join('\n') }, { silent: true });
}

async function removeIndexLine(s: NoteStoreState, { dataDir, id }: { dataDir: string; id: string }): Promise<void> {
  const current = await readIndex(s, { dataDir });
  const link = `${id}.md`;
  const lines = current.split(/\r?\n/).filter((line) => {
    const m = INDEX_LINK_RE.exec(line);
    return !m || m[2] !== link;
  });
  await writeIndex(s, { dataDir, body: lines.join('\n') }, { silent: true });
}

function checkedEntryId(s: NoteStoreState, { id, name, type }: NoteUpsertInput): string {
  if (!isValidUpsertInput({ name, type, isType: ({ type: candidate }) => isValidType(s, candidate) })) {
    throw new Error('note entry requires `name` and a valid `type`');
  }
  return resolveUpsertEntryId({ id, type, name, isId: ({ id }) => isValidId(id), deriveId: (required) => deriveId({ state: s, ...required }) });
}

async function writeEntryFile(s: NoteStoreState, { dataDir, id, input }: { dataDir: string; id: string; input: NoteUpsertInput }, { exclusive = false } = {}): Promise<boolean> {
  const { name, type, body } = input;
  const description = input.description ?? '';
  const filePath = await containedEntryPath(s, { dataDir, id, create: true });
  return atomicWriteFile(s, {
    filePath,
    data: renderEntryFrontmatter({ fields: { name, description, type }, body: body ?? '' }),
  }, { exclusive });
}

async function finishEntryWrite(s: NoteStoreState, { dataDir, id, input }: { dataDir: string; id: string; input: NoteUpsertInput },
  { silent, source, strict = false, indexSnapshot }: { silent?: boolean; source?: string; strict?: boolean; indexSnapshot?: string } = {},
): Promise<NoteEntry> {
  const { name, description = '' } = input;
  await ensureIndexHasEntry(s, { dataDir, id, name, description }, { indexSnapshot });
  const entry = await readEntry(s, { dataDir, id }, { strict });
  if (!entry) throw new Error('failed to read note entry after write');
  if (!silent) emitChange(s, buildUpsertChangeEvent({ entry }, { source }));
  return entry;
}

async function upsertEntry(s: NoteStoreState, { dataDir, input }: { dataDir: string; input: NoteUpsertInput }, optional: { silent?: boolean; source?: string } = {}): Promise<NoteEntry> {
  const id = checkedEntryId(s, input);
  await writeEntryFile(s, { dataDir, id, input });
  return finishEntryWrite(s, { dataDir, id, input }, optional);
}

function matchesNoteIdentity(note: NoteEntrySummary, input: Pick<NoteUpsertInput, 'name' | 'type'>): boolean {
  return note.type === input.type && note.name === input.name;
}

async function findCreateTarget(s: NoteStoreState, { dataDir, id, input }: { dataDir: string; id: string; input: NoteUpsertInput }): Promise<NoteEntrySummary | null> {
  const entries = await listEntries(s, { dataDir }, { strict: true });
  const matching = entries.find(note => matchesNoteIdentity(note, input));
  // A caller-supplied ID must be checked even when the requested name already exists elsewhere.
  if (input.id === id) return await readEntry(s, { dataDir, id }, { strict: true }) ?? matching ?? null;
  // A renamed note keeps its original ID, so the derived ID is only a fallback candidate.
  return matching ?? await readEntry(s, { dataDir, id }, { strict: true });
}

async function createEntry(s: NoteStoreState, { dataDir, input }: { dataDir: string; input: NoteUpsertInput },
  { replace = false }: { replace?: boolean },
): Promise<{ kind: 'exists'; reason?: 'id-collision' } | { kind: 'created' | 'replaced'; entry: NoteEntry }> {
  const { type, name } = input;
  const id = checkedEntryId(s, input);
  const existing = await findCreateTarget(s, { dataDir, id, input });
  if (existing && !matchesNoteIdentity(existing, { type, name })) return { kind: 'exists', reason: 'id-collision' };
  if (existing && !replace) return { kind: 'exists' };
  const target = { dataDir, id: existing?.id ?? id, input };
  // Read the index before publication so a read failure leaves both files intact.
  const indexSnapshot = await readIndex(s, { dataDir }, { strict: true });
  if (!await writeEntryFile(s, target, { exclusive: !existing })) return { kind: 'exists' };
  const entry = await finishEntryWrite(s, target, { strict: true, indexSnapshot });
  return { kind: existing ? 'replaced' : 'created', entry };
}

async function deleteEntry(s: NoteStoreState, { dataDir, id }: { dataDir: string; id: string }): Promise<void> {
  const { fsp } = s;
  try {
    // `unlink` removes the directory entry itself and never dereferences
    // a symlink to delete its target, so this is safe even if the path
    // turns out to be a planted symlink; a missing/invalid/escaping path
    // is treated the same as "already gone" — the caller doesn't need to
    // distinguish those for a best-effort delete of the primary file.
    const filePath = await containedEntryPath(s, { dataDir, id, create: false });
    await fsp.unlink(filePath);
  } catch {
    // Already gone — fine, caller doesn't care.
  }
  await removeIndexLine(s, { dataDir, id });
  emitChange(s, { kind: 'delete', id });
}

async function updateTreeNode(s: NoteStoreState, { dataDir, id, patch }: { dataDir: string; id: string; patch: NoteTreePatch },
): Promise<NoteEntry> {
  if (id.startsWith('folder:')) throw new Error('note tree folders are derived and cannot be edited');
  const current = await readEntry(s, { dataDir, id });
  if (!current) throw new Error('note not found');
  const nextType = isValidType(s, patch.type) ? patch.type : current.type;
  return upsertEntry(s, {
    dataDir,
    input: {
    id,
    name: patch.name?.trim() ? patch.name : current.name,
    description: patch.description ?? current.description,
    type: nextType,
    body: patch.body ?? current.body,
  },
  });
}

function folderId(type: string): string {
  return `folder:${type}`;
}

function toIsoTime(ms: number): string {
  return new Date(ms).toISOString();
}

async function buildTree(s: NoteStoreState, { dataDir }: { dataDir: string }): Promise<NoteTreeNode[]> {
  const { config } = s;
  const entries = await listEntries(s, { dataDir });
  const byType = new Map<string, NoteEntrySummary[]>();
  for (const type of config.validTypes) byType.set(type, []);
  for (const entry of entries) {
    const list = byType.get(entry.type) ?? [];
    list.push(entry);
    byType.set(entry.type, list);
  }

  const nodes: NoteTreeNode[] = [];
  for (const type of config.validTypes) {
    // `byType` was seeded with every `config.validTypes` member just
    // above, so a key drawn from that same list is always present here
    // (an entry whose type falls outside `validTypes` — see line above —
    // adds an extra key, but this loop never visits that extra key).
    const children = byType.get(type)!;
    const folderUpdatedAt = children.reduce((latest, entry) => Math.max(latest, entry.updatedAt), 0);
    const id = folderId(type);
    nodes.push({
      id,
      parentId: null,
      path: `/${type}`,
      name: capitalize(type),
      description: `${capitalize(type)} notes`,
      kind: 'folder',
      type,
      createdAt: toIsoTime(folderUpdatedAt),
      updatedAt: toIsoTime(folderUpdatedAt),
      childrenCount: children.length,
    });
    for (const entry of children) {
      nodes.push({
        id: entry.id,
        parentId: id,
        path: `/${type}/${entry.id}`,
        name: entry.name,
        description: entry.description,
        kind: 'entry',
        type: entry.type,
        createdAt: toIsoTime(entry.updatedAt),
        updatedAt: toIsoTime(entry.updatedAt),
        childrenCount: 0,
      });
    }
  }
  return nodes;
}

/**
 * Construct a note store bound to a host-supplied type taxonomy. Each
 * returned store carries its own `EventEmitter` — instantiate one store per
 * logical note collection rather than sharing a single process-wide emitter,
 * so unrelated stores in the same process never cross-fire events.
 *
 * @param config - The host's required type taxonomy.
 * @param optional - Storage layout and native filesystem/clock/ID ports.
 * @returns A bound `NoteStore`.
 * @throws if `optional.subdir` is not a single safe path segment.
 */
export function createNoteStore(config: NoteStoreConfig, optional: NoteStoreOptionalArgs = {}): NoteStore {
  const now = optional.now ?? Date.now;
  const subdir = optional.subdir ?? 'notes';
  assertSafeSubdir({ subdir });
  const events = new EventEmitter();
  events.setMaxListeners(64);
  const s: NoteStoreState = {
    fsp: optional.filesystem ?? nodeFilesystem,
    now,
    ids: optional.ids ?? (() => `${process.pid}.${now().toString(36)}.${randomUUID()}`),
    validTypes: new Set(config.validTypes),
    subdir, events, mutationTails: new Map<string, Promise<void>>(), config,
  };

  return {
    events,
    dir: (required) => dir(s, required),
    deriveId: (required) => deriveId({ state: s, ...required }),
    readConfig: (required) => readConfig(s, required),
    writeConfig: (required, _optional = {}) => serializeMutation(s, { dataDir: required.dataDir, operation: () => writeConfig(s, required) }),
    readIndex: (required) => readIndex(s, required),
    writeIndex: (required, optional = {}) => serializeMutation(s, { dataDir: required.dataDir, operation: () => writeIndex(s, required, optional) }),
    listEntries: (required) => listEntries(s, required),
    listActiveEntries: (required) => listActiveEntries({ state: s, ...required }),
    readEntry: (required) => readEntry(s, required),
    createEntry: (required, optional = {}) => serializeMutation(s, { dataDir: required.dataDir, operation: () => createEntry(s, required, optional) }),
    upsertEntry: (required, optional = {}) => serializeMutation(s, { dataDir: required.dataDir, operation: () => upsertEntry(s, required, optional) }),
    deleteEntry: (required, _optional = {}) => serializeMutation(s, { dataDir: required.dataDir, operation: () => deleteEntry(s, required) }),
    updateTreeNode: (required, _optional = {}) => serializeMutation(s, { dataDir: required.dataDir, operation: () => updateTreeNode(s, required) }),
    buildTree: (required) => buildTree(s, required),
  };
}
