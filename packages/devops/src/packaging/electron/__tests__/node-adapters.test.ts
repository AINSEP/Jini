import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vitest';
import { createNodePackagingFilesystem, createNodePackageResolver } from '../node.js';
import type { PackagingFilesystemPort } from '../ports.js';

function fixture(work: (root: string) => void): void {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'packaging-node-')));
  try { work(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
function write(file: string, body: string): void { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); }

test('prefix reads refuse a negative, fractional or unsafe byte bound before opening the file', () => {
  const filesystem = createNodePackagingFilesystem({});
  // The path does not exist: reaching openSync would throw ENOENT instead of the bound error.
  for (const maxBytes of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => filesystem.readPrefix!({ path: '/definitely/not/here', maxBytes }), { message: 'maxBytes must be a nonnegative safe integer' });
  }
});

test('a zero-byte prefix bound reads nothing from an existing file', () => fixture(root => {
  write(path.join(root, 'a.bin'), 'payload');
  assert.equal(createNodePackagingFilesystem({}).readPrefix!({ path: path.join(root, 'a.bin'), maxBytes: 0 }).length, 0);
}));

test('copy refuses a destination equal to, inside, or containing the source and leaves both trees untouched', () => fixture(root => {
  const filesystem = createNodePackagingFilesystem({});
  const source = path.join(root, 'pkg');
  write(path.join(source, 'index.js'), 'module');
  for (const to of [source, path.join(source, 'nested', 'copy'), root]) {
    assert.throws(() => filesystem.copy({ from: source, to }), { message: 'staging source and destination must be disjoint' });
  }
  assert.deepEqual(fs.readdirSync(source), ['index.js']);
}));

test('copy into a sibling whose name merely shares the source prefix is allowed', () => fixture(root => {
  const filesystem = createNodePackagingFilesystem({});
  write(path.join(root, 'pkg', 'index.js'), 'module');
  filesystem.copy({ from: path.join(root, 'pkg'), to: path.join(root, 'pkg-copy') });
  assert.equal(fs.readFileSync(path.join(root, 'pkg-copy', 'index.js'), 'utf8'), 'module');
}));

test('stat reports symlinks as other without following them', () => fixture(root => {
  write(path.join(root, 'target.js'), 'x');
  fs.symlinkSync(path.join(root, 'target.js'), path.join(root, 'link.js'));
  const filesystem = createNodePackagingFilesystem({});
  assert.equal(filesystem.stat({ path: path.join(root, 'link.js') }).kind, 'other');
  assert.equal(filesystem.stat({ path: path.join(root, 'target.js') }).kind, 'file');
  assert.equal(filesystem.stat({ path: root }).kind, 'directory');
}));

test('package resolution rejects names that could escape node_modules without probing the filesystem', () => {
  const probes: string[] = [];
  const probingFs: PackagingFilesystemPort = {
    ...createNodePackagingFilesystem({}),
    exists: ({ path: probe }) => { probes.push(probe); return false; },
  };
  const resolver = createNodePackageResolver({ fs: probingFs });
  for (const packageName of ['../up', '@scope/../x', '', '.hidden', '@scope/', 'a/b']) {
    assert.throws(() => resolver.resolve({ fromDirectory: '/work', packageName }), { message: 'Invalid package name' });
  }
  assert.deepEqual(probes, []);
});

test('package resolution walks upward to the first node_modules that has the package and stops at the root', () => fixture(root => {
  const filesystem = createNodePackagingFilesystem({});
  write(path.join(root, 'node_modules', '@scope', 'lib', 'package.json'), '{}');
  const deep = path.join(root, 'apps', 'web', 'src');
  fs.mkdirSync(deep, { recursive: true });
  const resolver = createNodePackageResolver({ fs: filesystem });
  assert.equal(resolver.resolve({ fromDirectory: deep, packageName: '@scope/lib' }), path.join(root, 'node_modules', '@scope', 'lib'));
  assert.equal(resolver.resolve({ fromDirectory: deep, packageName: 'not-installed-anywhere-xyz' }), undefined);
}));

test('remove deletes a populated tree and a symlink without touching their siblings or link target', () => fixture(root => {
  const filesystem = createNodePackagingFilesystem({});
  const target = path.join(root, 'target.js');
  const tree = path.join(root, 'pkg');
  const link = path.join(root, 'link');
  write(path.join(tree, 'dist', 'index.js'), 'remove');
  write(path.join(root, 'pkg-copy', 'index.js'), 'keep');
  write(target, 'target');
  fs.symlinkSync(target, link);
  assert.equal(fs.existsSync(tree), true);
  filesystem.remove({ path: tree });
  filesystem.remove({ path: link });
  filesystem.remove({ path: tree });
  assert.equal(fs.existsSync(tree), false);
  assert.equal(fs.existsSync(link), false);
  assert.equal(fs.readFileSync(target, 'utf8'), 'target');
  assert.equal(fs.readFileSync(path.join(root, 'pkg-copy', 'index.js'), 'utf8'), 'keep');
}));

test.each([false, true])('copy dropNestedModules=%s retains the entry and honors file and directory exclusions', dropNestedModules => fixture(root => {
  const filesystem = createNodePackagingFilesystem({});
  const source = path.join(root, 'pkg');
  const to = path.join(root, 'staged');
  write(path.join(source, 'index.js'), 'entry');
  write(path.join(source, 'node_modules', 'peer', 'index.js'), 'peer');
  write(path.join(source, 'secret', 'token'), 'secret');
  write(path.join(source, 'drop.js'), 'drop');
  const inspected: { path: string; directory: boolean }[] = [];
  filesystem.copy({ from: source, to }, { dropNestedModules, exclude: entry => {
    inspected.push(entry);
    return entry.path === path.join(source, 'secret') || entry.path === path.join(source, 'drop.js');
  } });
  assert.equal(fs.readFileSync(path.join(to, 'index.js'), 'utf8'), 'entry');
  assert.equal(fs.existsSync(path.join(to, 'secret')), false);
  assert.equal(fs.existsSync(path.join(to, 'drop.js')), false);
  assert.equal(fs.existsSync(path.join(to, 'node_modules', 'peer', 'index.js')), !dropNestedModules);
  assert.deepEqual(inspected.filter(entry => entry.path === path.join(source, 'secret')), [{ path: path.join(source, 'secret'), directory: true }]);
  assert.deepEqual(inspected.filter(entry => entry.path === path.join(source, 'drop.js')), [{ path: path.join(source, 'drop.js'), directory: false }]);
  assert.equal(fs.readFileSync(path.join(source, 'secret', 'token'), 'utf8'), 'secret');
}));
