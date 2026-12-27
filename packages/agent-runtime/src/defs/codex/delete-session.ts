import { lstatSync, readdirSync, realpathSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CODEX_ROLLOUT_DIRS } from './rollout-aliases.js';

const threadIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const rolloutName = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([\da-f-]{36})\.jsonl$/i;
const indexName = /^state_\d+\.sqlite$/;

function readStoreDirectory(path: string): string[] {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isDirectory() || realpathSync(path) !== path) {
    throw new Error('Session store directories must be real directories inside the store.');
  }
  return readdirSync(path);
}

function collectRollouts(dir: string, threadId: string, paths: string[]): void {
  for (const name of readStoreDirectory(dir)) {
    const path = join(dir, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink()) throw new Error('Session rollout directories must not contain symbolic links.');
    if (stat.isDirectory()) collectRollouts(path, threadId, paths);
    else if (stat.isFile() && rolloutName.exec(name)?.[1]?.toLowerCase() === threadId) paths.push(path);
  }
}

function checkIndexFiles(path: string): void {
  // SQLite opens its own sidecars. A link at any of these paths would escape the store.
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const stat = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) {
      throw new Error('Session index and its sidecars must be regular files owned by the store.');
    }
  }
}

function deleteIndexRow(path: string, threadId: string): number {
  checkIndexFiles(path);
  const db = new DatabaseSync(path, { timeout: 5000, enableForeignKeyConstraints: true });
  try {
    return Number(db.prepare('DELETE FROM threads WHERE id = ? COLLATE NOCASE').run(threadId).changes);
  } finally {
    db.close();
  }
}

/**
 * Remove one native thread from a host-owned persistent store. Stop that thread and
 * keep the store layout quiescent during deletion. Index paths are never followed:
 * native rows can still refer to temporary run-home aliases.
 */
export function deleteCodexSession({ dir, threadId }: { dir: string; threadId: string }): {
  removedRollouts: number; removedIndexRows: number;
} {
  if (!threadIdPattern.test(threadId)) throw new TypeError('Expected a native session UUID.');
  const root = resolve(dir);
  readStoreDirectory(root);
  const id = threadId.toLowerCase();
  const paths: string[] = [];
  for (const name of CODEX_ROLLOUT_DIRS) collectRollouts(join(root, name), id, paths);
  const sqlite = join(root, 'sqlite');
  const indexes = readStoreDirectory(sqlite).filter(name => indexName.test(name)).map(name => join(sqlite, name));
  // Preflight every index before any mutation so a redirected sidecar cannot leave a partial deletion.
  indexes.forEach(checkIndexFiles);
  let removedIndexRows = 0;
  for (const index of indexes) removedIndexRows += deleteIndexRow(index, id);
  for (const path of paths) unlinkSync(path);
  return { removedRollouts: paths.length, removedIndexRows };
}
