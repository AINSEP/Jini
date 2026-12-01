import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vitest';
import { createNodePackagingFilesystem } from '../node.js';

function fixture(work: (root: string) => void): void {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'packaging-node-')));
  try { work(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
function write(file: string, body: string): void { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); }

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
