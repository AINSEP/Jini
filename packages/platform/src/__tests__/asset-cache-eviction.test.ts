import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { assetCacheKey, createAssetCache } from '../asset-cache.js';

it('refreshes disk hits and evicts the least recently used download across cache instances', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'asset-eviction-'));
  const fetchImpl = vi.fn<typeof fetch>(async () =>
    new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } }));
  const entrySize = 3 + Buffer.byteLength(JSON.stringify({ contentType: 'image/png' }));
  const cache = createAssetCache({ cacheDir: dir, maxTotalBytes: 2 * entrySize, fetchImpl });
  const reopened = createAssetCache({ cacheDir: dir, maxTotalBytes: 2 * entrySize, fetchImpl });
  const urls = ['first', 'second', 'third'].map(name => `https://assets.example.test/${name}.png`);
  const [first, second, third] = urls as [string, string, string];
  const keys = urls.map(rawUrl => assetCacheKey({ rawUrl }));
  const originalName = '0'.repeat(64);
  const unrelated = join(dir, originalName);

  try {
    await writeFile(unrelated, 'original bytes');
    await cache.get(first);
    await cache.get(second);
    await utimes(join(dir, `${keys[0]}.json`), 1, 1);
    await utimes(join(dir, `${keys[1]}.json`), 2, 2);
    await reopened.get(first);
    await reopened.get(third);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect((await readdir(dir)).sort()).toEqual([
      originalName, keys[0], `${keys[0]}.json`, keys[2], `${keys[2]}.json`,
    ].sort());
    expect(await readFile(unrelated, 'utf8')).toBe('original bytes');
    await cache.get(second);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  } finally {
    await cache.close?.();
    await reopened.close?.();
    await rm(dir, { recursive: true, force: true });
  }
});
