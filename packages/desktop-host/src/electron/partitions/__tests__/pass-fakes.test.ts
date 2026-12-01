import { expect, it } from 'vitest';
import { PassFs } from './pass-fakes.js';

it('directory rename moves only its own descendants and preserves device identities', async () => {
  const fs = new PassFs();
  fs.tree('/partitions/old', { 'nested/Cookies': 'old sign-in' });
  fs.tree('/partitions/older', { Cookies: 'other sign-in' });
  fs.devs.set('/partitions/old', 7);
  fs.devs.set('/partitions/old/nested', 8);
  fs.devs.set('/partitions/older', 9);
  await fs.rename({ oldPath: '/partitions/old', newPath: '/partitions/moved' });
  expect(await fs.readdir({ path: '/partitions' })).toEqual(['moved', 'older']);
  expect(await fs.readFile({ path: '/partitions/moved/nested/Cookies' })).toBe('old sign-in');
  expect(await fs.readFile({ path: '/partitions/older/Cookies' })).toBe('other sign-in');
  expect((await fs.lstat({ path: '/partitions/moved' })).dev).toBe(7);
  expect((await fs.lstat({ path: '/partitions/moved/nested' })).dev).toBe(8);
  expect((await fs.lstat({ path: '/partitions/older' })).dev).toBe(9);
  expect(fs.devs.has('/partitions/old')).toBe(false);
});

it.each(['directory', 'file'] as const)('directory rename refuses an occupied %s without losing either tree', async kind => {
  const fs = new PassFs();
  fs.tree('/source', { Cookies: 'source' });
  if (kind === 'directory') fs.tree('/destination', { Cookies: 'destination' });
  else fs.files.set('/destination', 'destination');
  await expect(fs.rename({ oldPath: '/source', newPath: '/destination' })).rejects.toMatchObject({
    code: 'ENOTEMPTY', message: 'ENOTEMPTY: /destination',
  });
  expect(await fs.readFile({ path: '/source/Cookies' })).toBe('source');
  expect(await fs.readFile({ path: kind === 'directory' ? '/destination/Cookies' : '/destination' })).toBe('destination');
});

it('directory rename refuses a missing parent and leaves the source readable', async () => {
  const fs = new PassFs();
  fs.tree('/source', { Cookies: 'source' });
  await expect(fs.rename({ oldPath: '/source', newPath: '/missing/destination' })).rejects.toMatchObject({
    code: 'ENOENT', message: 'ENOENT: /missing/destination',
  });
  expect(await fs.readFile({ path: '/source/Cookies' })).toBe('source');
});

it('lstat propagates injected faults and defaults only an absent device number', async () => {
  const fs = new PassFs();
  fs.tree('/partition');
  fs.fault = (op, target) => op === 'lstat' && target === '/partition' ? 'EACCES' : undefined;
  await expect(fs.lstat({ path: '/partition' })).rejects.toMatchObject({ code: 'EACCES', message: 'EACCES: /partition' });
  fs.fault = () => undefined;
  expect((await fs.lstat({ path: '/partition' })).dev).toBe(1);
  fs.devs.set('/partition', 0);
  expect((await fs.lstat({ path: '/partition' })).dev).toBe(0);
});

it('recursive removal removes a file or tree without removing a similarly named sibling', async () => {
  const fs = new PassFs();
  fs.tree('/partition', { 'nested/Cookies': 'remove' });
  fs.tree('/partition-other', { Cookies: 'keep' });
  await fs.rm({ path: '/partition/nested/Cookies' });
  expect(await fs.readdir({ path: '/partition/nested' })).toEqual([]);
  await fs.rm({ path: '/partition' });
  expect(await fs.readdir({ path: '/' })).toEqual(['partition-other']);
  expect(await fs.readFile({ path: '/partition-other/Cookies' })).toBe('keep');
  await expect(fs.rm({ path: '/absent' })).rejects.toMatchObject({ code: 'ENOENT', message: 'ENOENT: /absent' });
});
