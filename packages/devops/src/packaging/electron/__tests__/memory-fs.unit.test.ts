import { expect, it } from 'vitest';
import { memoryFs } from './memory-fs.js';

it('removes an empty directory and its descendants while preserving sibling directories and files', () => {
  const fs = memoryFs({ files: { '/stage/old/data': 'old', '/stage/older/keep': 'keep' } }, {
    dirs: ['/stage/old', '/stage/old/empty', '/stage/older/empty'],
  });
  expect(fs.exists({ path: '/stage/old/empty' })).toBe(true);
  fs.remove({ path: '/stage/old' });
  expect(fs.exists({ path: '/stage/old' })).toBe(false);
  expect(fs.exists({ path: '/stage/old/empty' })).toBe(false);
  expect(fs.exists({ path: '/stage/older/empty' })).toBe(true);
  expect(Buffer.from(fs.read({ path: '/stage/older/keep' })).toString()).toBe('keep');
  expect(fs.calls).toEqual([{ op: 'remove', path: '/stage/old' }, { op: 'read', path: '/stage/older/keep' }]);
});

it('reads a bounded prefix and returns empty bytes for a missing file without changing stored bytes', () => {
  const fs = memoryFs({ files: { '/module': 'abcdef' } });
  expect([...fs.readPrefix!({ path: '/module', maxBytes: 3 })]).toEqual([97, 98, 99]);
  expect([...fs.readPrefix!({ path: '/missing', maxBytes: 3 })]).toEqual([]);
  expect(Buffer.from(fs.read({ path: '/module' })).toString()).toBe('abcdef');
  expect(fs.calls).toEqual([
    { op: 'readPrefix', path: '/module' }, { op: 'readPrefix', path: '/missing' }, { op: 'read', path: '/module' },
  ]);
});
