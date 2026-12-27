import { createHash } from 'node:crypto';
import { promises as fs, type Dirent } from 'node:fs';
import path from 'node:path';
import type { NoteKind, SaveNote } from './index.js';
import type { SqliteMemoryStore } from './sqlite.js';
import { inferMarkdownFields } from './import-fields.js';
import { appScope, authorId, nonblank } from './validation.js';

interface LegacyMarkdownStore {
  dir(input: { dataDir: string }): string;
  readEntry(input: { dataDir: string; id: string }): Promise<{
    name: string; description: string; type: string; body: string;
  } | null>;
}

export type MarkdownMemorySource =
  | { readonly folder: string; readonly sourceKey?: string }
  | { readonly legacy: LegacyMarkdownStore; readonly dataDir: string; readonly sourceKey?: string };

export interface MemoryImportReport {
  readonly imported: number;
  readonly alreadyPresent: number;
  readonly failures: readonly { readonly file: string; readonly reason: string }[];
}

interface ImportState {
  readonly root: string;
  readonly source: MarkdownMemorySource;
  readonly store: SqliteMemoryStore;
  readonly appId: string | null;
  readonly createdBy: string;
  readonly candidates: { file: string; id: string; input: Omit<SaveNote, 'id'> }[];
  readonly report: { imported: number; alreadyPresent: number; failures: { file: string; reason: string }[] };
}

class SourceError extends Error {}
const MARKDOWN_EXT = /\.(?:md|markdown)$/iu;

async function resolveRoot(source: MarkdownMemorySource): Promise<string> {
  if ('folder' in source) return fs.realpath(source.folder);
  const dataDir = await fs.realpath(source.dataDir);
  const root = await fs.realpath(source.legacy.dir({ dataDir: source.dataDir }));
  const relative = path.relative(dataDir, root);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new SourceError('The note directory resolves outside its data directory.');
  }
  return root;
}

function legacyKind(type: string): NoteKind {
  return type === 'preference' || type === 'location' ? type : 'note';
}

async function readNote(state: ImportState, relative: string): Promise<Omit<SaveNote, 'id'>> {
  const filePath = path.join(state.root, relative);
  const stat = await fs.lstat(filePath);
  if (!stat.isFile()) throw new SourceError('Expected a regular Markdown file.');
  // Bound the read before decoding; 32,000 UTF-16 units fit in at most 128,000 UTF-8 bytes.
  if (stat.size > 128_000) throw new SourceError('The Markdown file is too large.');
  const raw = await fs.readFile(filePath, 'utf8');
  const { source, appId } = state;
  if ('legacy' in source) {
    const entry = await source.legacy.readEntry({ dataDir: source.dataDir, id: path.basename(relative, '.md') });
    if (!entry) throw new SourceError('The note store could not read this entry.');
    return { type: 'note', appId, title: entry.name, kind: legacyKind(entry.type),
      body: [entry.description, entry.body].filter(Boolean).join('\n\n'), fields: inferMarkdownFields(raw, true) };
  }
  const title = /^#[ \t]+(\S[^\r\n]*)/mu.exec(raw)?.[1] ?? path.basename(relative).replace(MARKDOWN_EXT, '');
  return { type: 'note', appId, title, body: raw, fields: inferMarkdownFields(raw, false) };
}

async function importFile(state: ImportState, file: string): Promise<void> {
  let input: Omit<SaveNote, 'id'>;
  try {
    input = await readNote(state, file);
  } catch (error) {
    state.report.failures.push({ file, reason: error instanceof SourceError ? error.message : 'Could not read the Markdown file.' });
    return;
  }
  const sourceKey = state.source.sourceKey ?? ('legacy' in state.source ? 'legacy' : 'folder');
  const relative = file.split(path.sep).join('/');
  const id = `import-${createHash('sha256').update(nonblank(sourceKey, 'sourceKey', 200)).update('\0').update(relative).digest('hex')}`;
  state.candidates.push({ file, id, input });
}

function commitBatch(state: ImportState): void {
  state.store.importTransaction(() => {
    for (const { file, id, input } of state.candidates) {
      try {
        const added = state.store.importNote(input, { id, createdBy: state.createdBy });
        if (added) state.report.imported++;
        else state.report.alreadyPresent++;
      } catch (error) {
        const reason = error instanceof Error && error.name === 'ToolInputError' ? error.message : 'Could not save the memory record.';
        state.report.failures.push({ file, reason });
      }
    }
  });
}

async function walk(state: ImportState, directory = ''): Promise<void> {
  const entries = await fs.readdir(path.join(state.root, directory), { withFileTypes: true }).catch(() => null);
  if (!entries) {
    state.report.failures.push({ file: directory || '.', reason: 'Could not list the source directory.' });
    return;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) await visitEntry(state, directory, entry);
}

async function visitEntry(state: ImportState, directory: string, entry: Dirent): Promise<void> {
  const relative = path.join(directory, entry.name);
  if (entry.isSymbolicLink()) {
    state.report.failures.push({ file: relative, reason: 'Symbolic links are skipped.' });
    return;
  }
  if ('legacy' in state.source) {
    if (entry.name !== 'INDEX.md' && entry.name.endsWith('.md')) await importFile(state, relative);
    return;
  }
  if (entry.isDirectory()) {
    await walk(state, relative);
    return;
  }
  if (MARKDOWN_EXT.test(entry.name)) await importFile(state, relative);
}

/** Import original notes as general memory by default. Source files are read-only. */
export async function importMarkdownMemory({ store, source, createdBy, appId = null }: {
  store: SqliteMemoryStore; source: MarkdownMemorySource; createdBy: string; appId?: string | null;
}): Promise<MemoryImportReport> {
  const report: ImportState['report'] = { imported: 0, alreadyPresent: 0, failures: [] };
  let root: string;
  try {
    root = await resolveRoot(source);
  } catch (error) {
    report.failures.push({ file: '.', reason: error instanceof SourceError ? error.message : 'Could not open the source directory.' });
    return report;
  }
  const state = { root, source, store, report, appId: appScope(appId), createdBy: authorId(createdBy), candidates: [] };
  await walk(state);
  commitBatch(state);
  report.failures.sort((a, b) => a.file.localeCompare(b.file));
  return report;
}
