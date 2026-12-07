import { lstat, readdir, readlink, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { absentWhen, orFallback } from '@jini-ai/core/errors/idioms';

export const CODEX_ROLLOUT_DIRS = ['sessions', 'archived_sessions'] as const;

const aliasName = /^jini-codex-home-[A-Za-z0-9_-]+-[A-Za-z0-9]{6}$/;
const aliasMinAgeMs = 24 * 60 * 60 * 1000;
const sweepIntervalMs = 60 * 1000;
const sweepBatchSize = 32;

type StorePaths = { store: string; runHomes: string; sqliteHome: string };

async function isInactiveAlias({ path, store, cutoff }: { path: string; store: string; cutoff: number }): Promise<boolean> {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.mtimeMs >= cutoff) return false;
  const entries = await readdir(path, { withFileTypes: true });
  // A completed alias is exactly these two junctions. Active or incompletely cleaned homes are not candidates.
  if (entries.length !== CODEX_ROLLOUT_DIRS.length || !entries.every(entry => entry.isSymbolicLink())) return false;
  const matches = await Promise.all(CODEX_ROLLOUT_DIRS.map(async name =>
    await readlink(join(path, name)) === join(store, name)));
  return matches.every(Boolean);
}

async function nativeIndexes({ sqliteHome }: Pick<StorePaths, 'sqliteHome'>): Promise<string[]> {
  if (!(await lstat(sqliteHome)).isDirectory()) return [];
  const files = (await readdir(sqliteHome, { withFileTypes: true })).filter(entry => /^state_\d+\.sqlite$/.test(entry.name));
  // If the index is absent, redirected, or unexpectedly shaped, there is no proof an alias is unused.
  if (files.length > 4 || !files.every(file => file.isFile())) return [];
  return files.map(file => join(sqliteHome, file.name));
}

async function unreferencedAliases({ names, indexes }: { names: string[]; indexes: string[] }): Promise<string[]> {
  if (names.length === 0 || indexes.length === 0) return [];
  const { DatabaseSync } = await import('node:sqlite');
  for (const path of indexes) {
    const db = new DatabaseSync(path, { readOnly: true, timeout: 0 });
    try {
      // Match a whole path segment, conservatively folding Windows separators and case.
      const used = db.prepare("SELECT 1 FROM threads WHERE instr(lower(replace(rollout_path, char(92), '/')), ?) LIMIT 1");
      names = names.filter(name => used.get(`/${name.toLowerCase()}/`) === undefined);
    } finally { db.close(); }
  }
  return names;
}

async function removeAlias({ path }: { path: string }): Promise<void> {
  // Unlink junctions only. Never recurse into a candidate, even if unexpected files appeared.
  for (const name of CODEX_ROLLOUT_DIRS) {
    await absentWhen({ work: () => unlink(join(path, name)), codes: ['ENOENT'], kinds: [] });
  }
  await absentWhen({ work: () => rmdir(path), codes: ['ENOENT'], kinds: [] });
}

/** One bounded, best-effort batch after a completed run, off the next turn's startup path. */
export function createRolloutAliasPruner({ store, runHomes, sqliteHome }: StorePaths): () => Promise<void> {
  let nextSweep = 0;
  let cursor = 0;
  return async () => {
    const now = Date.now();
    if (now < nextSweep) return;
    nextSweep = now + sweepIntervalMs;
    await orFallback({ fallback: undefined, step: 'prune app-owned Codex rollout aliases', work: async () => {
      if (!(await lstat(runHomes)).isDirectory()) return;
      const entries = await readdir(runHomes, { withFileTypes: true });
      if (cursor >= entries.length) cursor = 0;
      const batch = entries.slice(cursor, cursor + sweepBatchSize);
      cursor += batch.length;
      const names = await findInactiveAliases({ batch, store, runHomes, cutoff: now - aliasMinAgeMs });
      const unused = await unreferencedAliases({ names, indexes: names.length ? await nativeIndexes({ sqliteHome }) : [] });
      await Promise.all(unused.map(name => removeAlias({ path: join(runHomes, name) })));
    } });
  };
}

async function findInactiveAliases({ batch, store, runHomes, cutoff }: {
  batch: readonly { name: string; isDirectory(): boolean }[]; cutoff: number; store: string; runHomes: string;
}): Promise<string[]> {
  const inactive: string[] = [];
  for (const entry of batch) {
    if (!entry.isDirectory() || !aliasName.test(entry.name)) continue;
    const path = join(runHomes, entry.name);
    const alias = await orFallback({ work: () => isInactiveAlias({ path, store, cutoff }), fallback: false, step: 'inspect a Codex rollout alias' });
    if (alias) inactive.push(entry.name);
  }
  return inactive;
}
