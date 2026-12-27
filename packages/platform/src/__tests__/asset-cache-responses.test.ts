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
  const dir = await mkdtemp(join(tmpdir(), 'jini-asset-responses-'));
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

it('refuses an explicit text/html content type with 415 before reading the body', async () => {
  const h = await createHarness();
  try {
    const response = new Response(new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c]), {
      headers: { 'content-type': 'Text/HTML; charset=utf-8' },
    });
    h.fetchImpl.mockImplementation(async () => response);
    await expectAssetCacheError(h.cache.get('https://assets.example.test/photo.png'), {
      status: 415,
      message: 'unsupported content-type: text/html',
    });
    expect(response.bodyUsed).toBe(false);
  } finally {
    await h.dispose();
  }
});

it('guesses image/jpeg for a mixed-case .JPG pathname when Content-Type is missing', async () => {
  const h = await createHarness();
  try {
    const bytes = [0xff, 0xd8, 0xff, 0xe0];
    h.fetchImpl.mockImplementation(async () => new Response(new Uint8Array(bytes)));
    const result = await h.cache.get('https://assets.example.test/photo.JPG?w=640#hero');
    expect(result.contentType).toBe('image/jpeg');
    expect(result.buf).toEqual(Buffer.from(bytes));
  } finally {
    await h.dispose();
  }
});

it('treats application/octet-stream as opaque and resolves image/jpeg from a mixed-case .JPG pathname', async () => {
  const h = await createHarness();
  try {
    h.fetchImpl.mockImplementation(async () => new Response(new Uint8Array([1, 2, 3]), {
      headers: { 'content-type': 'application/octet-stream' },
    }));
    const result = await h.cache.get('https://assets.example.test/photo.JPG?w=640#hero');
    expect(result.contentType).toBe('image/jpeg');
    expect(result.buf).toEqual(Buffer.from([1, 2, 3]));
  } finally {
    await h.dispose();
  }
});

it('rejects a dotfile media path with no Content-Type as an unknown content type', async () => {
  const h = await createHarness();
  try {
    h.fetchImpl.mockImplementation(async () => new Response(new Uint8Array([1])));
    await expectAssetCacheError(h.cache.get('https://assets.example.test/.png'), {
      status: 415,
      message: 'unsupported content-type: unknown',
    });
  } finally {
    await h.dispose();
  }
});

it('rejects a dotfile media path carrying an opaque Content-Type', async () => {
  const h = await createHarness();
  try {
    h.fetchImpl.mockImplementation(async () => new Response(new Uint8Array([1]), {
      headers: { 'content-type': 'application/octet-stream' },
    }));
    await expectAssetCacheError(h.cache.get('https://assets.example.test/.png'), {
      status: 415,
      message: 'unsupported content-type: application/octet-stream',
    });
  } finally {
    await h.dispose();
  }
});

it('aborts and cancels a streaming body once the cumulative size crosses the cap', async () => {
  const h = await createHarness({ maxBytes: 10 });
  try {
    const captured: { signal: AbortSignal | null } = { signal: null };
    let pulls = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls <= 2) controller.enqueue(new Uint8Array(6));
        else controller.close();
      },
      cancel() {
        cancelled = true;
      },
    }, { highWaterMark: 0 });
    h.fetchImpl.mockImplementation(async (_url, init) => {
      captured.signal = init?.signal ?? null;
      return new Response(body, { headers: { 'content-type': 'image/png' } });
    });
    await expectAssetCacheError(h.cache.get('https://assets.example.test/huge.png'), {
      status: 413,
      message: 'asset exceeds size limit',
    });
    expect(captured.signal?.aborted).toBe(true);
    expect(cancelled).toBe(true);
    expect(body.locked).toBe(false);
    expect(pulls).toBe(2);
  } finally {
    await h.dispose();
  }
});

it('accepts a streaming body exactly at the size cap without aborting', async () => {
  const h = await createHarness({ maxBytes: 12 });
  try {
    const captured: { signal: AbortSignal | null } = { signal: null };
    const chunks: Uint8Array[] = [
      new Uint8Array([1, 2, 3, 4, 5, 6]),
      new Uint8Array([7, 8, 9, 10, 11, 12]),
    ];
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = chunks[pulls];
        pulls += 1;
        if (chunk) controller.enqueue(chunk);
        else controller.close();
      },
    }, { highWaterMark: 0 });
    h.fetchImpl.mockImplementation(async (_url, init) => {
      captured.signal = init?.signal ?? null;
      return new Response(body, { headers: { 'content-type': 'image/png' } });
    });
    const result = await h.cache.get('https://assets.example.test/exact.png');
    expect(result.contentType).toBe('image/png');
    expect(result.buf).toEqual(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
    expect(captured.signal?.aborted).toBe(false);
  } finally {
    await h.dispose();
  }
});

it('reports a thrown Error from fetch as 502 with its message', async () => {
  const h = await createHarness();
  try {
    h.fetchImpl.mockImplementation(async () => {
      throw new Error('boom');
    });
    await expectAssetCacheError(h.cache.get('https://assets.example.test/photo.png'), {
      status: 502,
      message: 'fetch failed: boom',
    });
  } finally {
    await h.dispose();
  }
});

it('reports a thrown non-Error from fetch as 502 with its string form', async () => {
  const h = await createHarness();
  try {
    h.fetchImpl.mockImplementation(async () => {
      throw 'upstream exploded';
    });
    await expectAssetCacheError(h.cache.get('https://assets.example.test/photo.png'), {
      status: 502,
      message: 'fetch failed: upstream exploded',
    });
  } finally {
    await h.dispose();
  }
});

it('reports a non-OK upstream response as 502 with its status', async () => {
  const h = await createHarness();
  try {
    h.fetchImpl.mockImplementation(async () => new Response('unavailable', { status: 503 }));
    await expectAssetCacheError(h.cache.get('https://assets.example.test/photo.png'), {
      status: 502,
      message: 'upstream responded 503',
    });
  } finally {
    await h.dispose();
  }
});

it('aborts an unread upstream response when its headers are refused', async () => {
  const h = await createHarness();
  try {
    const ended = vi.fn();
    h.fetchImpl.mockImplementation(async (_url, init) => {
      const body = new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () => { controller.error(init.signal?.reason); ended(); }, { once: true });
        },
      });
      return new Response(body, { status: 503 });
    });

    await expectAssetCacheError(h.cache.get('https://assets.example.test/photo.png'), {
      status: 502,
      message: 'upstream responded 503',
    });
    expect(ended).toHaveBeenCalledTimes(1);
  } finally {
    await h.dispose();
  }
});

it('does not cache a failed fetch: a retry refetches and a third get is served from disk', async () => {
  const h = await createHarness();
  try {
    h.fetchImpl
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([9, 9, 9]), { headers: { 'content-type': 'image/png' } }));
    const url = 'https://assets.example.test/retry.png';
    await expectAssetCacheError(h.cache.get(url), { status: 502, message: 'upstream responded 503' });
    const fetched = await h.cache.get(url);
    expect(fetched.contentType).toBe('image/png');
    expect(fetched.buf).toEqual(Buffer.from([9, 9, 9]));
    const fromDisk = await h.cache.get(url);
    expect(fromDisk).toEqual(fetched);
    expect(h.fetchImpl).toHaveBeenCalledTimes(2);
  } finally {
    await h.dispose();
  }
});

it('releases an oversized response even when cancellation stays pending', async () => {
  const h = await createHarness({ maxBytes: 1 });
  try {
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(2)); },
      cancel: () => new Promise<void>(() => {}),
    });
    h.fetchImpl.mockResolvedValue(new Response(body, { headers: { 'content-type': 'image/png' } }));
    await expectAssetCacheError(h.cache.get('https://assets.example.test/photo.png'), {
      status: 413, message: 'asset exceeds size limit',
    });
    expect(body.locked).toBe(false);
  } finally {
    await h.dispose();
  }
});

it('discards a refused response even if the transport ignores abort', async () => {
  const h = await createHarness();
  try {
    const cancel = vi.fn();
    h.fetchImpl.mockResolvedValue(new Response(new ReadableStream({ cancel }), { status: 503 }));
    await expectAssetCacheError(h.cache.get('https://assets.example.test/photo.png'), {
      status: 502, message: 'upstream responded 503',
    });
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    await h.dispose();
  }
});
