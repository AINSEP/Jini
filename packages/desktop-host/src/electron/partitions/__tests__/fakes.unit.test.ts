import { expect, it } from 'vitest';
import { FakeClock, FakeScheduler, MemoryFs, MemoryLock } from './fakes.js';

/** These fakes certify safety tests, so their refusal and ownership semantics must match the ports. */
it('a write with no parent fails without creating a file and succeeds after the parent is created', async () => {
  const fs = new MemoryFs();
  expect(() => fs.writeFileSync({ path: '/profile/holder.json', data: 'intent' })).toThrowError(expect.objectContaining({ name: 'Error', code: 'ENOENT', message: 'ENOENT: /profile' }));
  await expect(fs.readFile({ path: '/profile/holder.json' })).rejects.toMatchObject({ code: 'ENOENT', message: 'ENOENT: /profile/holder.json' });
  fs.mkdirSync({ path: '/profile' });
  fs.writeFileSync({ path: '/profile/holder.json', data: 'intent' });
  expect(await fs.readFile({ path: '/profile/holder.json' })).toBe('intent');
});

it('renaming a missing source preserves the destination and reports the missing source path', async () => {
  const fs = new MemoryFs();
  fs.mkdirSync({ path: '/profile' });
  fs.writeFileSync({ path: '/profile/current.json', data: 'current intent' });
  expect(() => fs.renameSync({ oldPath: '/profile/absent.json', newPath: '/profile/current.json' })).toThrowError(expect.objectContaining({ name: 'Error', code: 'ENOENT', message: 'ENOENT: /profile/absent.json' }));
  expect(await fs.readFile({ path: '/profile/current.json' })).toBe('current intent');
  expect(await fs.readdir({ path: '/profile' })).toEqual(['current.json']);
});

it('lstat distinguishes regular files, directories and links without following a directory link', async () => {
  const fs = new MemoryFs();
  fs.mkdirSync({ path: '/profile/real' });
  fs.writeFileSync({ path: '/profile/real/record.json', data: 'record' });
  // Link metadata wins if the test's directory inventory still contains the replaced path.
  fs.mkdirSync({ path: '/profile/alias' });
  fs.links.set('/profile/alias', '/profile/real');
  const directory = await fs.lstat({ path: '/profile/real' });
  const file = await fs.lstat({ path: '/profile/real/record.json' });
  const link = await fs.lstat({ path: '/profile/alias' });
  expect([directory.isDirectory(), directory.isSymbolicLink()]).toEqual([true, false]);
  expect([file.isDirectory(), file.isSymbolicLink()]).toEqual([false, false]);
  expect([link.isDirectory(), link.isSymbolicLink()]).toEqual([false, true]);
  expect(await fs.realpath({ path: '/profile/alias' })).toBe('/profile/real');
  expect(await fs.realpath({ path: '/profile/alias/record.json' })).toBe('/profile/real/record.json');
  expect(await fs.readdir({ path: '/profile' })).toEqual(['alias', 'real']);
});

it('a lost writer lock fails assertHeld and never releases its successor\'s token', async () => {
  const clock = new FakeClock();
  const lock = new MemoryLock(clock, new FakeScheduler(clock));
  const lockPath = '/profile/writer.lock';
  const options = { staleMs: Infinity, timeoutMs: 100, createParent: true };
  const result = await lock.withFileLock({ lockPath, run: async held => {
    expect(await lock.readToken({ lockPath })).toEqual({ state: 'held', token: held.token, owner: 'live' });
    await held.assertHeld();
    lock.owners.set(lockPath, 'successor');
    await expect(held.assertHeld()).rejects.toThrow(new Error('lock lost'));
    return 'old writer stopped';
  } }, options);
  expect(result).toBe('old writer stopped');
  expect(await lock.readToken({ lockPath })).toEqual({ state: 'held', token: 'successor', owner: 'live' });
  expect(lock.calls).toEqual([options]);
});
