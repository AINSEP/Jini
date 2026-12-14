import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockAgent } from 'undici';
import { expect, it, vi, type Mock } from 'vitest';
import { AssetCacheError, createAssetCache, type AssetCache } from '../asset-cache.js';

interface Harness {
  readonly fetchImpl: Mock<typeof fetch>;
  readonly cache: AssetCache;
  readonly dispose: () => Promise<void>;
}

async function createHarness({ maxBytes }: { maxBytes?: number } = {}): Promise<Harness> {
  const dir = await mkdtemp(join(tmpdir(), 'jini-asset-body-limits-'));
  const dispatcher = new MockAgent();
  const fetchImpl = vi.fn<typeof fetch>();
  const cache = createAssetCache(
    { cacheDir: dir, fetchImpl, ...(maxBytes === undefined ? {} : { maxBytes }) },
    { dispatcher },
  );
  return {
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

it('rejects an oversized declared content-length before touching the body', async () => {
  const h = await createHarness({ maxBytes: 10 });
  try {
    const response = new Response(new Uint8Array([1, 2, 3]), {
      headers: { 'content-type': 'image/png', 'content-length': '11' },
    });
    h.fetchImpl.mockImplementation(async () => response);
    await expectAssetCacheError(h.cache.get('https://assets.example.test/declared-big.png'), {
      status: 413,
      message: 'asset exceeds size limit',
    });
    expect(response.bodyUsed).toBe(false);
  } finally {
    await h.dispose();
  }
});

it('returns an empty Buffer for a bodyless 200 with an accepted content type', async () => {
  const h = await createHarness();
  try {
    h.fetchImpl.mockImplementation(async () => new Response(null, { headers: { 'content-type': 'image/png' } }));
    const result = await h.cache.get('https://assets.example.test/empty.png');
    expect(result.contentType).toBe('image/png');
    expect(Buffer.isBuffer(result.buf)).toBe(true);
    expect(result.buf.byteLength).toBe(0);
  } finally {
    await h.dispose();
  }
});

it('keeps the 413 when canceling the over-limit reader throws', async () => {
  const h = await createHarness({ maxBytes: 10 });
  try {
    const captured: { signal: AbortSignal | null } = { signal: null };
    let cancelled = false;
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) controller.enqueue(new Uint8Array(11));
        else controller.close();
      },
      cancel() {
        cancelled = true;
        throw new Error('cancel exploded');
      },
    }, { highWaterMark: 0 });
    h.fetchImpl.mockImplementation(async (_url, init) => {
      captured.signal = init?.signal ?? null;
      return new Response(body, { headers: { 'content-type': 'image/png' } });
    });
    await expectAssetCacheError(h.cache.get('https://assets.example.test/overflow.png'), {
      status: 413,
      message: 'asset exceeds size limit',
    });
    expect(cancelled).toBe(true);
    expect(captured.signal?.aborted).toBe(true);
    expect(pulls).toBe(1);
  } finally {
    await h.dispose();
  }
});
