import { lstat, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { AssetCacheOptions, AssetCacheResult } from './asset-cache.js';
import { withFileLock } from './fs/file-lock.js';

const DEFAULT_MAX_TOTAL_BYTES = 2_000_000_000;
const CACHE_KEY = /^[a-f0-9]{64}$/;
const STAGED_ENTRY = /^\.asset-cache-[a-f0-9]{64}\.tmp(?:\.json)?$/;

async function cachedPair(blob: string) {
  const sidecar = `${blob}.json`;
  const [media, metadata] = await Promise.all([lstat(blob), lstat(sidecar)]);
  if (!media.isFile() || !metadata.isFile()) return undefined;
  return { blob, sidecar, bytes: media.size + metadata.size, lastUsed: metadata.mtimeMs };
}

async function listCachePairs(cacheDir: string) {
  const entries = await readdir(cacheDir, { withFileTypes: true });
  const files = new Set(entries.filter(entry => entry.isFile()).map(entry => entry.name));
  const cached = [];
  // The lock guarantees no writer is using staged files left by an interrupted write.
  for (const name of files) {
    if (STAGED_ENTRY.test(name)) await rm(join(cacheDir, name));
  }
  // A paired URL digest and sidecar identify an entry created by the download cache.
  for (const name of files) {
    if (!CACHE_KEY.test(name) || !files.has(`${name}.json`)) continue;
    const pair = await cachedPair(join(cacheDir, name));
    if (pair) cached.push(pair);
  }
  return cached;
}

async function reclaim(cacheDir: string, budget: number): Promise<void> {
  const cached = await listCachePairs(cacheDir);
  let total = cached.reduce((sum, entry) => sum + entry.bytes, 0);
  cached.sort((a, b) => a.lastUsed - b.lastUsed || a.blob.localeCompare(b.blob));
  for (const entry of cached) {
    if (total <= budget) break;
    await rm(entry.blob);
    await rm(entry.sidecar);
    total -= entry.bytes;
  }
}

async function readPair(blob: string): Promise<AssetCacheResult | undefined> {
  const pair = await cachedPair(blob).catch(() => undefined);
  if (!pair) return undefined;
  const [buf, raw] = await Promise.all([readFile(blob), readFile(pair.sidecar, 'utf8')]);
  const metadata = JSON.parse(raw) as { contentType?: unknown } | null;
  if (typeof metadata?.contentType !== 'string') return undefined;
  // Track recency explicitly because a filesystem may disable or coalesce access times.
  const now = new Date();
  await utimes(pair.sidecar, now, now).catch(() => undefined);
  return { buf, contentType: metadata.contentType };
}

async function storePair(blob: string, buf: Buffer, metadata: string): Promise<void> {
  const temporary = join(dirname(blob), `.asset-cache-${basename(blob)}.tmp`);
  const temporaryMetadata = `${temporary}.json`;
  try {
    await writeFile(temporary, buf, { flag: 'wx' });
    await writeFile(temporaryMetadata, metadata, { flag: 'wx' });
    // Readers take the same lock. Publish metadata first so a crash cannot strand a new blob.
    await rename(temporaryMetadata, `${blob}.json`);
    await rename(temporary, blob);
  } finally {
    await Promise.allSettled([rm(temporary, { force: true }), rm(temporaryMetadata, { force: true })]);
  }
}

export function createAssetCacheDisk({ cacheDir, maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES }: AssetCacheOptions) {
  if (!Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 0) {
    throw new RangeError('Asset cache maxTotalBytes must be a non-negative safe integer');
  }
  let checked = false;
  const locked = <T>(run: () => Promise<T>) =>
    withFileLock({ lockPath: join(cacheDir, '.asset-cache.lock'), run }, { createParent: true });

  return {
    read({ key }: { key: string }): Promise<AssetCacheResult | undefined> {
      return locked(async () => {
        const result = await readPair(join(cacheDir, key)).catch(() => undefined);
        if (!checked) {
          await reclaim(cacheDir, maxTotalBytes);
          checked = true;
        }
        return result;
      }).catch(() => undefined);
    },
    async write({ key, result }: { key: string; result: AssetCacheResult }): Promise<void> {
      const metadata = JSON.stringify({ contentType: result.contentType });
      const bytes = result.buf.length + Buffer.byteLength(metadata);
      if (bytes > maxTotalBytes) return;
      await locked(async () => {
        await reclaim(cacheDir, maxTotalBytes - bytes);
        await storePair(join(cacheDir, key), result.buf, metadata);
      });
    },
  };
}
