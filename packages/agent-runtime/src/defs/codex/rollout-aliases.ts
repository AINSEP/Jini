import type { Dir, Dirent } from 'node:fs';
import { lstat, opendir, readlink, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { absentWhen, orFallback } from '@jini-ai/core/errors/idioms';
import { openRolloutAliasIndex } from './rollout-alias-index.js';

export const CODEX_ROLLOUT_DIRS = ['sessions', 'archived_sessions'] as const;

const aliasName = /^jini-codex-home-[A-Za-z0-9_-]+-[A-Za-z0-9]{6}$/;
const aliasMinAgeMs = 24 * 60 * 60 * 1000;
const sweepIntervalMs = 60 * 1000;
const sweepBatchSize = 32;
const sweepIdleMs = 3 * sweepIntervalMs;

type StorePaths = { store: string; runHomes: string; sqliteHome: string };

async function readDirectoryBatch({ dir, limit }: { dir: Dir; limit: number }): Promise<{ entries: Dirent[]; done: boolean }> {
  const entries: Dirent[] = [];
  while (entries.length < limit) {
    const entry = await dir.read();
    if (!entry) return { entries, done: true };
    entries.push(entry);
  }
  return { entries, done: false };
}

async function readSmallDirectory({ path, limit }: { path: string; limit: number }): Promise<{ entries: Dirent[]; done: boolean }> {
  const dir = await opendir(path, { bufferSize: limit });
  try { return await readDirectoryBatch({ dir, limit }); }
  finally { await dir.close(); }
}

async function readInactiveAlias({ path, store, cutoff }: { path: string; store: string; cutoff: number }): Promise<boolean> {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.mtimeMs >= cutoff) return false;
  const { entries } = await readSmallDirectory({ path, limit: CODEX_ROLLOUT_DIRS.length + 1 });
  // A completed alias is exactly these two junctions. Active or incompletely cleaned homes are not candidates.
  if (entries.length !== CODEX_ROLLOUT_DIRS.length || !entries.every(entry => entry.isSymbolicLink())) return false;
  const matches = await Promise.all(CODEX_ROLLOUT_DIRS.map(async name =>
    await readlink(join(path, name)) === join(store, name)));
  return matches.every(Boolean);
}

function isInactiveAlias(input: Parameters<typeof readInactiveAlias>[0]): Promise<boolean> {
  return orFallback({ work: () => readInactiveAlias(input), fallback: false, step: 'inspect a Codex rollout alias' });
}

async function nativeIndexes({ sqliteHome }: Pick<StorePaths, 'sqliteHome'>): Promise<{ paths: string[]; key: string } | undefined> {
  if (!(await lstat(sqliteHome)).isDirectory()) return;
  const { entries, done } = await readSmallDirectory({ path: sqliteHome, limit: sweepBatchSize });
  const files = entries.filter(entry => /^state_\d+\.sqlite$/.test(entry.name));
  // If the index is absent, redirected, or unexpectedly shaped, there is no proof an alias is unused.
  if (!done || files.length === 0 || files.length > 4 || !files.every(file => file.isFile())) return;
  const paths = files.map(file => join(sqliteHome, file.name)).sort();
  const identities = await Promise.all(paths.map(async path => {
    const stat = await lstat(path);
    return stat.isFile() ? [path, stat.dev, stat.ino] : undefined;
  }));
  if (identities.includes(undefined)) return;
  return { paths, key: JSON.stringify(identities) };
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
  const sweep = createAliasSweep({ store, runHomes, sqliteHome });
  let nextSweep = 0;
  let busy = false;
  let idle: NodeJS.Timeout | undefined;
  return async () => {
    const now = Date.now();
    if (busy || now < nextSweep) return;
    nextSweep = now + sweepIntervalMs;
    busy = true;
    clearTimeout(idle);
    try {
      const ok = await orFallback({ fallback: false, step: 'prune app-owned Codex rollout aliases', work: async () => {
        await sweep.advance({ cutoff: now - aliasMinAgeMs });
        return true;
      } });
      if (!ok) await sweep.close();
    } finally {
      busy = false;
      // Keep at most one directory cursor and four read-only index handles, and close them when idle.
      if (sweep.hasOpenHandles()) idle = setTimeout(() => { void sweep.close(); }, sweepIdleMs).unref();
    }
  };
}

type IndexProof = { key: string; scan: ReturnType<typeof openRolloutAliasIndex> };

type SweepState = {
  dir: Dir | undefined;
  names: string[];
  proof: IndexProof | undefined;
};

function closeProof(state: SweepState): void {
  const proof = state.proof;
  state.proof = undefined;
  proof?.scan.close();
}

async function nextAliasBatch({ state, runHomes }: { state: SweepState; runHomes: string }): Promise<Dirent[]> {
  const dir = state.dir ??= await opendir(runHomes, { bufferSize: sweepBatchSize });
  const { entries, done } = await readDirectoryBatch({ dir, limit: sweepBatchSize });
  if (done) {
    state.dir = undefined;
    await dir.close();
  }
  return entries;
}

async function checkAliasBatch({ state, sqliteHome }: { state: SweepState; sqliteHome: string }): Promise<{
  proof: IndexProof; unused: string[];
} | undefined> {
  if (state.names.length === 0) return;
  const indexes = await nativeIndexes({ sqliteHome });
  if (!indexes || indexes.key !== state.proof?.key) closeProof(state);
  if (!indexes) { state.names = []; return; }
  state.proof ??= { key: indexes.key, scan: openRolloutAliasIndex({ paths: indexes.paths, names: state.names }) };
  const proof = state.proof;
  const result = proof.scan.step();
  if (result.kind === 'pending') return;
  state.proof = undefined;
  state.names = [];
  return { proof, unused: result.unused };
}

function createAliasSweep({ store, runHomes, sqliteHome }: StorePaths) {
  const state: SweepState = { dir: undefined, names: [], proof: undefined };
  const close = async () => {
    const dir = state.dir;
    state.dir = undefined;
    state.names = [];
    await orFallback({ fallback: undefined, step: 'close idle Codex rollout scan', work: async () => {
      try { closeProof(state); } finally { await dir?.close(); }
    } });
  };
  return { close, hasOpenHandles: () => state.dir !== undefined || state.proof !== undefined, advance: async ({ cutoff }: { cutoff: number }) => {
    if (!(await lstat(runHomes)).isDirectory()) return close();
    if (state.names.length === 0) {
      const batch = await nextAliasBatch({ state, runHomes });
      state.names = await findInactiveAliases({ batch, store, runHomes, cutoff });
    }
    const batch = await checkAliasBatch({ state, sqliteHome });
    if (!batch) return;
    try { await removeUnusedAliases({ ...batch, store, runHomes, sqliteHome, cutoff }); }
    finally { batch.proof.scan.close(); }
  } };
}

async function removeUnusedAliases({ proof, unused, store, runHomes, sqliteHome, cutoff }: StorePaths & {
  proof: IndexProof; unused: readonly string[]; cutoff: number;
}): Promise<void> {
  const inactive = await Promise.all(unused.map(async name =>
    await isInactiveAlias({ path: join(runHomes, name), store, cutoff }) ? [name] : []));
  const names = inactive.flat();
  if (names.length === 0) return;
  const safe = await proof.scan.recheck({ names });
  const indexes = await nativeIndexes({ sqliteHome });
  // Check both file identity and the SQLite generation before scheduling any unlinks.
  // While data_version keeps changing, defer pruning rather than trusting a stale index.
  if (indexes?.key !== proof.key || !proof.scan.isCurrent()) return;
  await Promise.all(safe.map(name => removeAlias({ path: join(runHomes, name) })));
}

async function findInactiveAliases({ batch, store, runHomes, cutoff }: {
  batch: readonly { name: string; isDirectory(): boolean }[]; cutoff: number; store: string; runHomes: string;
}): Promise<string[]> {
  const inactive: string[] = [];
  for (const entry of batch) {
    if (!entry.isDirectory() || !aliasName.test(entry.name)) continue;
    const path = join(runHomes, entry.name);
    const alias = await isInactiveAlias({ path, store, cutoff });
    if (alias) inactive.push(entry.name);
  }
  return inactive;
}
