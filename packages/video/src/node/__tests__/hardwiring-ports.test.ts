import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createVideoExtractionLock } from '../process.js';
import { findVideoBinaries } from '../binaries.js';
import { createTestFrameExtractor } from './fixtures.js';

const bytes = new Uint8Array([0, 0, 0, 24, ...Buffer.from('ftypisom'), 0, 0, 2, 0, ...Buffer.from('isomiso2')]);

// hwb #16: no codec runs; the host supplies fake executables and the finder only checks access.
it('discovers only from the supplied environment and platform', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hwb-video-'));
  try {
    for (const name of ['ffmpeg', 'ffprobe']) { await writeFile(join(dir, name), ''); await chmod(join(dir, name), 0o700); }
    expect(await findVideoBinaries({}, { env: { PATH: dir }, platform: 'linux' })).toEqual({ ffmpeg: join(dir, 'ffmpeg'), ffprobe: join(dir, 'ffprobe') });
    expect(await findVideoBinaries({}, { env: { PATH: dir }, platform: 'win32' })).toBeUndefined();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// hwb #16: same host lock stays busy; a separate host can proceed; failure releases the lock.
it('honors injected lock ownership and releases it on unavailable or rejected discovery', async () => {
  const lock = createVideoExtractionLock({});
  let finish!: () => void;
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const findBinaries = () => new Promise<undefined>(resolve => { finish = () => resolve(undefined); started(); });
  const first = createTestFrameExtractor({ lock, findBinaries });
  const pending = first.extract({ bytes }, {});
  await ready;
  try {
    const same = createTestFrameExtractor({ lock, findBinaries: async () => undefined });
    expect(await same.extract({ bytes }, {})).toEqual({ ok: false, reason: 'busy', message: 'Video preview is busy. Try again after the current extraction finishes.' });
    const other = createTestFrameExtractor({ lock: createVideoExtractionLock({}), findBinaries: async () => undefined });
    expect((await other.extract({ bytes }, {})).ok).toBe(false);
    const result = await other.extract({ bytes }, {});
    expect(result).toMatchObject({ reason: 'unavailable' });
  } finally { finish(); await pending; }
  const failed = createTestFrameExtractor({ lock, findBinaries: async () => { throw new Error('probe failed'); } });
  expect(await failed.extract({ bytes }, {})).toMatchObject({ reason: 'invalid' });
  const release = lock.tryAcquire({}, {});
  expect(typeof release).toBe('function');
  release?.();
});

it('a repeated release cannot unlock a later video extraction', () => {
  const lock = createVideoExtractionLock({});
  const first = lock.tryAcquire({}, {})!;
  first();
  const second = lock.tryAcquire({}, {})!;
  first();
  expect(lock.tryAcquire({}, {})).toBeUndefined();
  second();
  expect(typeof lock.tryAcquire({}, {})).toBe('function');
});
