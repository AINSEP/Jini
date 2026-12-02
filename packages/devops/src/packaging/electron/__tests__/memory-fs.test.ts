import assert from 'node:assert/strict';
import { test } from 'vitest';
import { effects, memoryFs } from './memory-fs.js';

test('removing a tree deletes its files and empty directories while preserving prefix siblings', () => {
  const fs = memoryFs({ files: {
    '/stage/pkg/index.js': 'entry', '/stage/pkg/dist/lazy.js': 'lazy', '/stage/pkg-copy/index.js': 'keep',
  } }, { dirs: ['/stage/pkg', '/stage/pkg/empty', '/stage/pkg/empty/nested', '/stage/pkg-copy/empty'] });
  assert.equal(fs.exists({ path: '/stage/pkg/empty/nested' }), true);
  fs.remove({ path: '/stage/pkg' });
  assert.equal(fs.exists({ path: '/stage/pkg' }), false);
  assert.equal(fs.exists({ path: '/stage/pkg/empty/nested' }), false);
  assert.deepEqual([...fs.files.keys()], ['/stage/pkg-copy/index.js']);
  assert.equal(fs.stat({ path: '/stage/pkg-copy/empty' }).kind, 'directory');
  assert.deepEqual(effects(fs), [{ op: 'remove', path: '/stage/pkg' }]);
});

test('removing an exact file or special entry is idempotent and preserves other entries', () => {
  const fs = memoryFs({ files: { '/stage/item': 'remove', '/stage/item-copy': 'keep' } }, {
    others: ['/stage/link', '/stage/link-copy'], dirs: ['/stage/empty'],
  });
  assert.equal(fs.stat({ path: '/stage/link' }).kind, 'other');
  fs.remove({ path: '/stage/item' });
  fs.remove({ path: '/stage/link' });
  fs.remove({ path: '/stage/link' });
  assert.equal(fs.exists({ path: '/stage/item' }), false);
  assert.equal(fs.exists({ path: '/stage/link' }), false);
  assert.equal(Buffer.from(fs.read({ path: '/stage/item-copy' })).toString(), 'keep');
  assert.equal(fs.stat({ path: '/stage/link-copy' }).kind, 'other');
  assert.deepEqual([...fs.entries({ path: '/stage' })].sort(), ['empty', 'item-copy', 'link-copy']);
  assert.throws(() => fs.read({ path: '/stage/item' }), { message: 'ENOENT: /stage/item' });
  assert.throws(() => fs.stat({ path: '/stage/link' }), { message: 'ENOENT: /stage/link' });
});

test('stat preserves supplied bytes and metadata and distinguishes files, directories and special entries', () => {
  const bytes = new Uint8Array([0, 128, 255]);
  const fs = memoryFs({ files: { '/pkg/data': bytes } }, {
    dirs: ['/empty'], others: ['/special'], mtimes: { '/pkg/data': 42, '/empty': 19 }, diskBytes: 4096,
  });
  assert.deepEqual(fs.read({ path: '/pkg/data' }), new Uint8Array([0, 128, 255]));
  assert.deepEqual(fs.stat({ path: '/pkg/data' }), { kind: 'file', mtimeMs: 42, diskBytes: 4096 });
  assert.deepEqual(fs.stat({ path: '/empty' }), { kind: 'directory', mtimeMs: 19, diskBytes: 0 });
  assert.deepEqual(fs.stat({ path: '/special' }), { kind: 'other', mtimeMs: 0, diskBytes: 4096 });
  const defaults = memoryFs({ files: { '/default': '' } });
  assert.deepEqual(defaults.stat({ path: '/default' }), { kind: 'file', mtimeMs: 0, diskBytes: 1 });
});

test('copy applies exclusions to directory ancestors and files and drops only requested nested modules', () => {
  const fs = memoryFs({ files: {
    '/pkg/keep.js': 'keep', '/pkg/secret/token': 'secret', '/pkg/drop.js': 'drop',
    '/pkg/node_modules/peer/index.js': 'peer', '/pkg-copy/unrelated.js': 'unrelated',
  } });
  const inspected: { path: string; directory: boolean }[] = [];
  fs.copy({ from: '/pkg', to: '/filtered' }, { dropNestedModules: true, exclude: entry => {
    inspected.push(entry);
    return entry.path === '/pkg/secret' || entry.path === '/pkg/drop.js';
  } });
  assert.deepEqual(inspected, [
    { path: '/pkg/keep.js', directory: false }, { path: '/pkg/secret', directory: true },
    { path: '/pkg/drop.js', directory: false },
  ]);
  assert.deepEqual([...fs.entries({ path: '/filtered' })], ['keep.js']);
  assert.equal(Buffer.from(fs.read({ path: '/filtered/keep.js' })).toString(), 'keep');
  fs.copy({ from: '/pkg', to: '/complete' });
  assert.equal(Buffer.from(fs.read({ path: '/complete/node_modules/peer/index.js' })).toString(), 'peer');
  assert.equal(Buffer.from(fs.read({ path: '/complete/secret/token' })).toString(), 'secret');
  assert.equal(fs.exists({ path: '/complete/unrelated.js' }), false);
});
