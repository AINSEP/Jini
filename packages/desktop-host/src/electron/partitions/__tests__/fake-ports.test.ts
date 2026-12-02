import { describe, expect, it } from 'vitest';
import { FakeClock, FakeScheduler, MemoryFs, MemoryLock } from './fakes.js';
import { PassFs } from './pass-fakes.js';

describe('in-memory partition filesystem contracts', () => {
  it('moves directory descendants and their devices while preserving unrelated paths', async () => {
    const fs = new PassFs();
    fs.tree('/source/nested', { leaf: 'move' });
    fs.tree('/source-other', { leaf: 'keep' });
    fs.devs.set('/source', 7);
    fs.devs.set('/source/nested', 8);
    fs.devs.set('/source-other', 9);
    await fs.rename({ oldPath: '/source', newPath: '/destination' });
    expect(await fs.readFile({ path: '/destination/nested/leaf' })).toBe('move');
    expect(await fs.readFile({ path: '/source-other/leaf' })).toBe('keep');
    expect((await fs.lstat({ path: '/destination' })).dev).toBe(7);
    expect((await fs.lstat({ path: '/destination/nested' })).dev).toBe(8);
    expect((await fs.lstat({ path: '/source-other' })).dev).toBe(9);
    await expect(fs.lstat({ path: '/source' })).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('requires parents for writes and rename destinations and a source for rename', async () => {
    const fs = new MemoryFs();
    expect(() => fs.writeFileSync({ path: '/missing/file', data: 'value' })).toThrow('ENOENT: /missing');
    expect(() => fs.renameSync({ oldPath: '/absent', newPath: '/dest' })).toThrow('ENOENT: /absent');
    fs.writeFileSync({ path: '/source', data: 'original' });
    expect(() => fs.renameSync({ oldPath: '/source', newPath: '/missing/dest' })).toThrow('ENOENT: /missing');
    expect(await fs.readFile({ path: '/source' })).toBe('original');
    expect(await fs.readdir({ path: '/' })).toEqual(['source']);
  });

  it('resolves links and descendants and rejects paths absent from both files and directories', async () => {
    const fs = new MemoryFs();
    fs.mkdirSync({ path: '/real/nested' });
    fs.links.set('/alias', '/real');
    expect(await fs.realpath({ path: '/alias' })).toBe('/real');
    expect(await fs.realpath({ path: '/alias/nested' })).toBe('/real/nested');
    await expect(fs.realpath({ path: '/lost' })).rejects.toMatchObject({ code: 'ENOENT', message: 'ENOENT: /lost' });
  });

  it('renames a file and rejects directory moves to occupied or missing parents without moving data', async () => {
    const fs = new PassFs();
    fs.tree('/source', { x: 'source bytes' });
    fs.tree('/occupied');
    fs.files.set('/file', 'file bytes');
    await fs.rename({ oldPath: '/file', newPath: '/renamed' });
    expect(await fs.readFile({ path: '/renamed' })).toBe('file bytes');
    await expect(fs.readFile({ path: '/file' })).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.rename({ oldPath: '/source', newPath: '/occupied' })).rejects.toMatchObject({ code: 'ENOTEMPTY' });
    await expect(fs.rename({ oldPath: '/source', newPath: '/renamed' })).rejects.toMatchObject({ code: 'ENOTEMPTY' });
    await expect(fs.rename({ oldPath: '/source', newPath: '/missing/dest' })).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile({ path: '/source/x' })).toBe('source bytes');
  });

  it('rejects frozen stat calls and removes file leaves without touching a sibling prefix', async () => {
    const fs = new PassFs();
    fs.tree('/tree', { leaf: 'remove', 'leaf-other': 'keep' });
    fs.frozen = true;
    await expect(fs.lstat({ path: '/tree' })).rejects.toMatchObject({ code: 'EIO', message: 'EIO: /tree' });
    fs.frozen = false;
    await fs.rm({ path: '/tree/leaf' });
    expect(await fs.readdir({ path: '/tree' })).toEqual(['leaf-other']);
    expect(await fs.readFile({ path: '/tree/leaf-other' })).toBe('keep');
    await expect(fs.rm({ path: '/tree/leaf' })).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('in-memory lock ownership', () => {
  it('detects a stolen lock without releasing the replacement owner', async () => {
    const clock = new FakeClock(), scheduler = new FakeScheduler(clock), lock = new MemoryLock(clock, scheduler);
    await lock.withFileLock({ lockPath: '/writer', run: async held => {
      await held.assertHeld();
      lock.owners.set('/writer', 'replacement');
      await expect(held.assertHeld()).rejects.toThrow('lock lost');
    } }, { staleMs: Infinity, timeoutMs: 25, createParent: true });
    expect(await lock.readToken({ lockPath: '/writer' }))
      .toEqual({ state: 'held', token: 'replacement', owner: 'live' });
  });

  it('cancels recurring work without cancelling another registration', () => {
    const scheduler = new FakeScheduler(new FakeClock()), fired: string[] = [];
    const first = scheduler.every({ ms: 17, run: () => { fired.push('first'); } });
    scheduler.every({ ms: 31, run: () => { fired.push('second'); } });
    scheduler.tick();
    first.cancel();
    scheduler.tick();
    expect(fired).toEqual(['first', 'second', 'second']);
  });
});
