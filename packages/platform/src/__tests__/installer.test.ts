import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { downloadPinnedRelease, installPinnedRelease } from '../installer/index.js';

function entry(name: string, body: string, type = '0'): Buffer[] {
  const data = Buffer.from(body);
  const header = Buffer.alloc(512);
  header.write(name, 0, 100);
  header.write(data.length.toString(8).padStart(11, '0'), 124);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write('ustar\0', 257);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return [header, data, Buffer.alloc((512 - data.length % 512) % 512)];
}

function archive(entries: Buffer[] = entry('release/bin/tool', 'tool content')): Buffer {
  return gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
}

function release(bytes: Buffer) {
  return {
    url: 'https://downloads.example.test/v1.tar.gz', size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'), root: 'release', executable: 'bin/tool',
  };
}

function transport(bytes: Buffer): typeof fetch {
  return async () => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.subarray(0, 12));
      controller.enqueue(bytes.subarray(12));
      controller.close();
    },
  }));
}

async function withInstall(run: (parent: string, target: string) => Promise<void>): Promise<void> {
  const parent = await mkdtemp(join(tmpdir(), 'release-test-'));
  try {
    await run(parent, join(parent, 'installed'));
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}

function options(target: string, bytes: Buffer) {
  return { target, signal: new AbortController().signal, limits: { entries: 10, bytes: 4096 }, fetch: transport(bytes) };
}

it('streams a pinned archive, checks it in private staging, then publishes it with executable permissions', async () => {
  await withInstall(async (parent, target) => {
    const bytes = archive([...entry('release/bin/tool', 'tool content'), ...entry('release/help.txt', 'help')]);
    const phases: Array<[string, number]> = [];
    expect(await installPinnedRelease(release(bytes), {
      ...options(target, bytes), progress: ({ phase, bytes }) => phases.push([phase, bytes]),
      validate: async ({ directory, executable }) => {
        expect(directory).not.toBe(target);
        await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(executable, 'utf8')).toBe('tool content');
      },
    })).toBe(target);
    expect(await readdir(parent)).toEqual(['installed']);
    expect((await stat(join(target, 'bin/tool'))).mode & 0o777).toBe(0o755);
    expect((await stat(join(target, 'help.txt'))).mode & 0o777).toBe(0o644);
    expect(phases).toEqual([
      ['download', 0], ['download', 12], ['download', bytes.length], ['verify', bytes.length],
      ['unpack', bytes.length], ['check', bytes.length], ['publish', bytes.length],
    ]);
  });
});

it('keeps the prior install through checksum and host validation failures and can retry', async () => {
  await withInstall(async (parent, target) => {
    const old = archive();
    await installPinnedRelease(release(old), options(target, old));
    const update = archive(entry('release/bin/tool', 'replacement'));
    await expect(installPinnedRelease({ ...release(update), sha256: '0'.repeat(64) }, options(target, update)))
      .rejects.toMatchObject({ code: 'digest_mismatch' });
    await expect(installPinnedRelease(release(update), { ...options(target, update), validate() { throw new Error('wrong version'); } }))
      .rejects.toThrow('wrong version');
    expect(await readFile(join(target, 'bin/tool'), 'utf8')).toBe('tool content');
    await installPinnedRelease(release(update), options(target, update));
    expect(await readFile(join(target, 'bin/tool'), 'utf8')).toBe('replacement');
    expect(await readdir(parent)).toEqual(['installed']);
  });
});

it.each([
  ['a traversal path', [...entry('release/bin/tool', 'tool'), ...entry('release/../outside', 'outside')]],
  ['a link', entry('release/bin/tool', '', '2')],
  ['a case collision', [...entry('release/bin/tool', 'tool'), ...entry('release/BIN/TOOL', 'different')]],
  ['a missing executable', entry('release/readme', 'help')],
  ['a reserved device name', [...entry('release/bin/tool', 'tool'), ...entry('release/NUL.txt', 'device')]],
])('rejects %s before publication', async (_label, entries) => {
  await withInstall(async (parent, target) => {
    const bytes = archive(entries);
    await expect(installPinnedRelease(release(bytes), options(target, bytes))).rejects.toMatchObject({ code: 'invalid_archive' });
    expect(await readdir(parent)).toEqual([]);
  });
});

it('rejects byte and entry overruns in the archive and wrong streamed lengths', async () => {
  await withInstall(async (parent, target) => {
    const bytes = archive([...entry('release/bin/tool', 'tool'), ...entry('release/help', 'help')]);
    for (const limits of [{ entries: 1, bytes: 4096 }, { entries: 10, bytes: 3 }]) {
      await expect(installPinnedRelease(release(bytes), { ...options(target, bytes), limits }))
        .rejects.toMatchObject({ code: 'invalid_archive' });
    }
    for (const size of [bytes.length - 1, bytes.length + 1]) {
      await expect(installPinnedRelease({ ...release(bytes), size }, options(target, bytes)))
        .rejects.toMatchObject({ code: 'size_mismatch' });
    }
    expect(await readdir(parent)).toEqual([]);
  });
});

it('checks every redirect against HTTPS and the host allowlist', async () => {
  await withInstall(async (parent, target) => {
    const bytes = archive();
    for (const location of ['http://downloads.example.test/release', 'https://other.example.test/release']) {
      const contacted: string[] = [];
      const fetch: typeof globalThis.fetch = async url => {
        contacted.push(String(url));
        return new Response(null, { status: 302, headers: { location } });
      };
      await expect(installPinnedRelease(release(bytes), {
        ...options(target, bytes), fetch, allowUrl: url => url.hostname === 'downloads.example.test',
      })).rejects.toMatchObject({ code: 'download_failed' });
      expect(contacted).toEqual([release(bytes).url]);
    }
    expect(await readdir(parent)).toEqual([]);
  });
});

it('honors cancellation before publishing and removes staging', async () => {
  await withInstall(async (parent, target) => {
    const bytes = archive();
    const controller = new AbortController();
    const reason = new Error('cancelled');
    await expect(installPinnedRelease(release(bytes), {
      ...options(target, bytes), signal: controller.signal, validate: () => controller.abort(reason),
    })).rejects.toBe(reason);
    expect(await readdir(parent)).toEqual([]);
  });
});

it('publishes a verified standalone download without clobbering an existing file', async () => {
  await withInstall(async (parent, target) => {
    const bytes = archive();
    await expect(downloadPinnedRelease({ ...release(bytes), sha256: '0'.repeat(64) }, options(target, bytes)))
      .rejects.toMatchObject({ code: 'digest_mismatch' });
    expect(await readdir(parent)).toEqual([]);
    expect(await downloadPinnedRelease(release(bytes), options(target, bytes))).toBe(target);
    const different = archive(entry('release/bin/tool', 'replacement'));
    await expect(downloadPinnedRelease(release(different), options(target, different)))
      .rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(target)).toEqual(bytes);
    expect(await readdir(parent)).toEqual(['installed']);
  });
});

it('releases the response reader and staging if a progress callback fails', async () => {
  await withInstall(async (parent, target) => {
    const bytes = Buffer.from('fixture content');
    const error = new Error('progress listener failed');
    let cancelled = false;
    const body = new ReadableStream({
      start(controller) { controller.enqueue(bytes); },
      cancel() { cancelled = true; },
    });
    await expect(downloadPinnedRelease(release(bytes), {
      ...options(target, bytes), fetch: async () => new Response(body),
      progress() { throw error; },
    })).rejects.toBe(error);
    expect(cancelled).toBe(true);
    expect(body.locked).toBe(false);
    expect(await readdir(parent)).toEqual([]);
  });
});

it('aborts the connection when response headers do not arrive before the deadline', async () => {
  await withInstall(async (parent, target) => {
    const bytes = archive();
    const fetch: typeof globalThis.fetch = async (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    });
    await expect(downloadPinnedRelease(release(bytes), {
      ...options(target, bytes), fetch, timeouts: { connectMs: 25, idleMs: 1000 },
    })).rejects.toMatchObject({ code: 'download_failed', message: expect.stringContaining('did not answer') });
    expect(await readdir(parent)).toEqual([]);
  });
});

it('removes staging on a refused redirect even when cancellation stays pending', async () => {
  await withInstall(async (parent, target) => {
    const bytes = archive();
    let cancelled = false;
    const body = new ReadableStream({
      cancel() { cancelled = true; return new Promise<void>(() => {}); },
    });
    await expect(downloadPinnedRelease(release(bytes), {
      ...options(target, bytes),
      fetch: async () => new Response(body, { status: 302, headers: { location: 'http://example.test/' } }),
    })).rejects.toMatchObject({ code: 'download_failed' });
    expect(cancelled).toBe(true);
    expect(await readdir(parent)).toEqual([]);
  });
});
