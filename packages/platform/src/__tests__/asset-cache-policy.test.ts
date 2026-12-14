import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockAgent } from 'undici';
import { expect, it, vi, type Mock } from 'vitest';
import {
  AssetCacheError,
  assetCacheKey,
  assetCacheRewriteUrl,
  createAssetCache,
  isCacheableExternalUrl,
  type AssetCache,
} from '../asset-cache.js';

interface Harness {
  readonly dir: string;
  readonly fetchImpl: Mock<typeof fetch>;
  readonly cache: AssetCache;
  readonly dispose: () => Promise<void>;
}

async function createHarness({ fetchTimeoutMs }: { fetchTimeoutMs?: number } = {}): Promise<Harness> {
  const dir = await mkdtemp(join(tmpdir(), 'jini-asset-policy-'));
  const dispatcher = new MockAgent();
  const fetchImpl = vi.fn<typeof fetch>();
  const cache = createAssetCache(
    { cacheDir: dir, fetchImpl, ...(fetchTimeoutMs === undefined ? {} : { fetchTimeoutMs }) },
    { dispatcher },
  );
  return {
    dir,
    fetchImpl,
    cache,
    dispose: async () => {
      await cache.close?.();
      await dispatcher.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function expectAssetCacheError(
  promise: Promise<unknown>,
  expected: { readonly status: number; readonly message: string },
): Promise<void> {
  const error: unknown = await promise.then(
    () => {
      throw new Error('expected get() to reject, but it resolved');
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(AssetCacheError);
  expect(error).toMatchObject({ status: expected.status, message: expected.message });
}

it('rejects a non-string raw value as not cacheable', () => {
  expect(isCacheableExternalUrl({ raw: 42 })).toBe(false);
  expect(isCacheableExternalUrl({ raw: null })).toBe(false);
});

it('rejects a non-http scheme as not cacheable', () => {
  expect(isCacheableExternalUrl({ raw: 'ftp://assets.example.test/photo.png' })).toBe(false);
});

it('rejects a malformed https url as not cacheable', () => {
  expect(isCacheableExternalUrl({ raw: 'https://[' })).toBe(false);
});

it('ignores a media extension that appears only in the query or fragment', () => {
  expect(isCacheableExternalUrl({ raw: 'https://assets.example.test/endpoint?file=photo.png' })).toBe(false);
  expect(isCacheableExternalUrl({ raw: 'https://assets.example.test/endpoint#clip.mp4' })).toBe(false);
});

it('accepts a media pathname after trimming surrounding whitespace', () => {
  expect(isCacheableExternalUrl({ raw: '  https://assets.example.test/photo.PNG  ' })).toBe(true);
});

it('rejects a query-only media extension before any fetch with an exact 400', async () => {
  const h = await createHarness();
  try {
    await expectAssetCacheError(h.cache.get('https://assets.example.test/endpoint?file=photo.png'), {
      status: 400,
      message: 'url is not a cacheable external media url',
    });
    expect(h.fetchImpl).toHaveBeenCalledTimes(0);
  } finally {
    await h.dispose();
  }
});

it('rewrites to the default route with the trimmed url encoded as the only argument', () => {
  expect(assetCacheRewriteUrl({ raw: '  https://assets.example.test/photo.png  ' })).toBe(
    '/api/asset-cache?url=https%3A%2F%2Fassets.example.test%2Fphoto.png',
  );
});

it('rewrites to a custom route path when supplied', () => {
  expect(assetCacheRewriteUrl({ raw: 'https://assets.example.test/photo.png' }, { routePath: '/media/proxy' })).toBe(
    '/media/proxy?url=https%3A%2F%2Fassets.example.test%2Fphoto.png',
  );
});

it('encodes reserved query and fragment characters into the single url argument', () => {
  expect(assetCacheRewriteUrl({ raw: 'https://assets.example.test/photo.png?w=640&h=480#hero' })).toBe(
    '/api/asset-cache?url=https%3A%2F%2Fassets.example.test%2Fphoto.png%3Fw%3D640%26h%3D480%23hero',
  );
});

it('aborts the fetch exactly on the timeout boundary and reports the abort as 502', async () => {
  const timeoutMs = 5_000;
  const h = await createHarness({ fetchTimeoutMs: timeoutMs });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const captured: { signal: AbortSignal | null } = { signal: null };
    let markSubscribed: (() => void) | undefined;
    const subscribed = new Promise<void>((resolve) => {
      markSubscribed = resolve;
    });
    h.fetchImpl.mockImplementation((_url, init) => {
      const signal = init?.signal;
      captured.signal = signal ?? null;
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('timed out')), { once: true });
        markSubscribed?.();
      });
    });
    const pending = h.cache.get('https://assets.example.test/slow.png');
    await subscribed;
    expect(h.fetchImpl).toHaveBeenCalledTimes(1);
    expect(captured.signal?.aborted).toBe(false);
    const expectation = expectAssetCacheError(pending, { status: 502, message: 'fetch failed: timed out' });
    vi.advanceTimersByTime(timeoutMs - 1);
    expect(captured.signal?.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(captured.signal?.aborted).toBe(true);
    await expectation;
  } finally {
    vi.useRealTimers();
    await h.dispose();
  }
});

async function expectStaleEntryReplaced({ contentType }: { contentType: unknown }): Promise<void> {
  const h = await createHarness();
  try {
    const url = 'https://assets.example.test/photo.png';
    const key = assetCacheKey({ rawUrl: url });
    const freshBytes = [2, 2, 2, 2];
    await writeFile(join(h.dir, key), new Uint8Array([1, 1, 1]));
    await writeFile(`${join(h.dir, key)}.json`, JSON.stringify({ contentType }));
    h.fetchImpl.mockResolvedValue(
      new Response(new Uint8Array(freshBytes), { headers: { 'content-type': 'image/png' } }),
    );
    const result = await h.cache.get(url);
    expect(result).toEqual({ buf: Buffer.from(freshBytes), contentType: 'image/png' });
    expect(h.fetchImpl).toHaveBeenCalledTimes(1);
    expect(await readFile(join(h.dir, key))).toEqual(Buffer.from(freshBytes));
    expect(JSON.parse(await readFile(`${join(h.dir, key)}.json`, 'utf8'))).toEqual({ contentType: 'image/png' });
    const replayed = await h.cache.get(url);
    expect(replayed).toEqual(result);
    expect(h.fetchImpl).toHaveBeenCalledTimes(1);
  } finally {
    await h.dispose();
  }
}

it('replaces stale media when the sidecar content type is not a string', async () => {
  await expectStaleEntryReplaced({ contentType: 42 });
});

it('replaces stale media when the sidecar content type is not cacheable', async () => {
  await expectStaleEntryReplaced({ contentType: 'text/html' });
});
