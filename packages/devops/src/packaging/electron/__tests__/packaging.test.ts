import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'vitest';
import { createRequire } from 'node:module';
import { createNodePackagingFilesystem } from '../node.js';
import { filesUnderPrefixes, verifyAsarAgainstSource, bundledNpmFailures, toArchiveEntryPath } from '../archive.js';
import { stageTransitiveDependencies, missingClosureDependencies } from '../staging.js';
import { undeclaredDistImports } from '../imports.js';
import { createAsarArchiveReader } from '../asar-adapter.js';
import type { ArchiveReaderPort, ImportReaderPort } from '../ports.js';

function fixture(work: (root: string) => void): void {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'packaging-')));
  try { work(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
function write(file: string, body: string): void { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); }
function pkg(directory: string, name: string, dependencies: Record<string, string> = {}): void { write(path.join(directory, 'package.json'), JSON.stringify({ name, version: '1.0.0', dependencies })); }
const filesystem = createNodePackagingFilesystem({});
// Fixtures inject Node resolution just as the host injects its own package resolver.
const resolver = { resolve: ({ fromDirectory, packageName }: { fromDirectory: string; packageName: string }): string | undefined => {
  try { return path.dirname(createRequire(path.join(fromDirectory, 'package.json')).resolve(`${packageName}/package.json`)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error;
    return undefined;
  }
} };

test('archive walk supports file/directory prefixes, excludes links and rejects traversal', () => {
  const headerFiles = { src: { files: { 'a.js': { size: 3 }, nested: { files: { 'b.js': { size: 3 } } }, link: { link: 'a.js' } } }, 'main.js': { size: 3 }, ignored: { size: 3 } };
  assert.deepEqual(filesUnderPrefixes({ headerFiles, prefixes: ['src', 'main.js', 'absent'] }), ['src/a.js', 'src/nested/b.js', 'main.js']);
  assert.throws(() => filesUnderPrefixes({ headerFiles, prefixes: ['../escape'] }), /Unsafe/);
  assert.equal(toArchiveEntryPath({ relPath: 'src/a.js', separator: String.fromCharCode(92) }), String.raw`src\a.js`);
});
test('same-length corruption is caught; missing source/checked prefix and unreadable archive entries fail', () => fixture(root => {
  write(path.join(root, 'src/a.js'), 'AAA'); write(path.join(root, 'src/b.js'), 'BBB');
  const archive: ArchiveReaderPort = {
    header: () => ({ files: { src: { files: { 'a.js': { size: 3 }, 'b.js': { size: 3 }, 'gone.js': { size: 3 } } } } }),
    read: ({ entryPath }) => Buffer.from(entryPath === 'src/a.js' ? 'ZZZ' : 'BBB'),
  };
  const result = verifyAsarAgainstSource({ archivePath: 'fixture.asar', sourceRoot: root, prefixes: ['src', 'dist'], separator: '/', fs: filesystem, archive });
  assert.equal(result.checkedCount, 3);
  assert.deepEqual(result.mismatches.map(x => x.relPath), ['dist', 'src/a.js', 'src/gone.js']);
  assert.match(result.mismatches[1]!.reason, /content differs/);
  archive.read = () => { throw new Error('offset invalid'); };
  assert.match(verifyAsarAgainstSource({ archivePath: 'fixture.asar', sourceRoot: root, prefixes: ['src'], separator: '/', fs: filesystem, archive }).mismatches[0]!.reason, /offset invalid/);
}));
test('clean archive and required npm files pass; empty verification/resources do not', () => fixture(root => {
  write(path.join(root, 'main.js'), 'code');
  const archive: ArchiveReaderPort = { header: () => ({ files: { 'main.js': { size: 4 } } }), read: () => Buffer.from('code') };
  assert.deepEqual(verifyAsarAgainstSource({ archivePath: 'fixture', sourceRoot: root, prefixes: ['main.js'], separator: '/', fs: filesystem, archive }), { checkedCount: 1, mismatches: [] });
  assert.equal(verifyAsarAgainstSource({ archivePath: 'fixture', sourceRoot: root, prefixes: [], separator: '/', fs: filesystem, archive }).mismatches.length, 1);
  assert.equal(bundledNpmFailures({ resourcesDirs: [], requiredFiles: ['npm/bin/npx-cli.js'], fs: filesystem }).length, 1);
  write(path.join(root, 'npm/bin/npx-cli.js'), 'code');
  assert.deepEqual(bundledNpmFailures({ resourcesDirs: [root], requiredFiles: ['npm/bin/npx-cli.js'], fs: filesystem }), []);
}));
test('staging follows a cyclic dependency closure, drops nested modules and catches missing shipped dependencies', () => fixture(root => {
  const a = path.join(root, 'a'); const b = path.join(a, 'node_modules/b'); const c = path.join(a, 'node_modules/c'); const outDir = path.join(root, 'out');
  pkg(a, 'a', { b: '*' }); pkg(b, 'b', { c: '*' }); pkg(c, 'c', { b: '*' });
  write(path.join(b, 'marker'), 'actual-b');
  const required = { roots: [a], outDir, excluded: new Set<string>(), fs: filesystem, resolver };
  assert.equal(stageTransitiveDependencies(required), 2);
  assert.equal(fs.readFileSync(path.join(outDir, 'node_modules/b/marker'), 'utf8'), 'actual-b');
  assert.equal(fs.existsSync(path.join(outDir, 'node_modules/b/node_modules')), false);
  assert.deepEqual(missingClosureDependencies({ outDir, excluded: required.excluded, fs: filesystem }), []);
  fs.rmSync(path.join(outDir, 'node_modules/c'), { recursive: true });
  assert.deepEqual(missingClosureDependencies({ outDir, excluded: required.excluded, fs: filesystem }), ['b -> c']);
}));
test('unresolved dependencies and conflicting package versions fail before any staged copy', () => fixture(root => {
  const a = path.join(root, 'a'); const outDir = path.join(root, 'out'); pkg(a, 'a', { missing: '*' });
  assert.throws(() => stageTransitiveDependencies({ roots: [a], outDir, excluded: new Set(), fs: filesystem, resolver }), /missing/);
  assert.equal(fs.existsSync(outDir), false);
  const b = path.join(root, 'b'); pkg(a, 'a', { shared: '*' }); pkg(b, 'b', { shared: '*' });
  pkg(path.join(a, 'node_modules/shared'), 'shared'); pkg(path.join(b, 'node_modules/shared'), 'shared');
  write(path.join(b, 'node_modules/shared/package.json'), JSON.stringify({ name: 'shared', version: '2.0.0' }));
  assert.throws(() => stageTransitiveDependencies({ roots: [a, b], outDir, excluded: new Set(), fs: filesystem, resolver }), /conflict/);
  assert.equal(fs.existsSync(outDir), false);
}));
test('a transitive package ships its own nested version beside a different hoisted one, as npm laid it out', () => fixture(root => {
  const app = path.join(root, 'app'), modules = path.join(app, 'node_modules'), outDir = path.join(root, 'out');
  pkg(app, 'app', { b: '*', debug: '*' }); pkg(path.join(modules, 'b'), 'b', { debug: '*' });
  write(path.join(modules, 'debug/package.json'), JSON.stringify({ name: 'debug', version: '4.4.3' }));
  write(path.join(modules, 'b/node_modules/debug/package.json'), JSON.stringify({ name: 'debug', version: '2.6.9' }));
  assert.equal(stageTransitiveDependencies({ roots: [app], outDir, excluded: new Set(), fs: filesystem, resolver }), 3);
  const version = (relative: string) => JSON.parse(fs.readFileSync(path.join(outDir, 'node_modules', relative, 'package.json'), 'utf8')).version;
  assert.equal(version('debug'), '4.4.3');
  assert.equal(version('b/node_modules/debug'), '2.6.9');
  assert.deepEqual(missingClosureDependencies({ outDir, excluded: new Set(), fs: filesystem }), []);
}));
test('reachable import walk reports bare/missing imports and follows host aliases without parsing comments itself', () => fixture(root => {
  const entry = path.join(root, 'main.js'); write(entry, 'entry'); write(path.join(root, 'sub.js'), 'sub'); write(path.join(root, 'unreachable.js'), 'unused');
  const imports: ImportReaderPort = { imports: ({ source }) => source === 'entry' ? ['node:fs', 'path', '@vendor/core/sub', '#alias', './gone.js'] : source === 'sub' ? ['dev-only', './main.js'] : ['unused-dev'] };
  const required = { distDir: root, entry, declared: new Set(['@vendor/core']), fs: filesystem, imports, aliases: { resolve: ({ specifier }: { specifier: string }) => specifier === '#alias' ? path.join(root, 'sub.js') : undefined } };
  assert.deepEqual(undeclaredDistImports(required), ['./gone.js (main.js: file not found)', 'dev-only (sub.js)']);
}));
test('archive adapter forwards the exact archive and host separator paths to the maintained SDK', () => {
  const files = { 'main.js': { size: 4 } }; const bytes = Buffer.from('code');
  const archive = createAsarArchiveReader({ asar: {
    getRawHeader(archivePath) { assert.equal(archivePath, '/archive.asar'); return { header: { files } }; },
    extractFile(archivePath, entryPath) { assert.equal(archivePath, '/archive.asar'); assert.equal(entryPath, String.raw`src\main.js`); return bytes; },
  } });
  assert.deepEqual(archive.header({ archivePath: '/archive.asar' }), { files });
  assert.equal(archive.read({ archivePath: '/archive.asar', entryPath: String.raw`src\main.js` }), bytes);
});

test('staging accepts host-selected runtime edges and does not restage a supplied root through a cycle', () => fixture(root => {
  const a = path.join(root, 'a'), b = path.join(a, 'node_modules/b'), outDir = path.join(root, 'out');
  pkg(a, 'a'); pkg(b, 'b');
  fs.mkdirSync(path.join(b, 'node_modules'), { recursive: true });
  fs.symlinkSync(a, path.join(b, 'node_modules/a'));
  const count = stageTransitiveDependencies({ roots: [a], outDir, excluded: new Set(), fs: filesystem, resolver }, {
    dependencies: ({ packageDir }) => [packageDir === a ? 'b' : 'a'],
  });
  assert.equal(count, 1);
  assert.equal(fs.existsSync(path.join(outDir, 'node_modules/b/package.json')), true);
  assert.equal(fs.existsSync(path.join(outDir, 'node_modules/a')), false);
}));

test('declared closure audits nested packages without accepting checkout ancestor dependencies', () => fixture(root => {
  const outDir = path.join(root, 'out');
  pkg(path.join(outDir, 'node_modules/a'), 'a', { '@scope/b': '*' });
  pkg(path.join(outDir, 'node_modules/a/node_modules/@scope/b'), '@scope/b', { missing: '*' });
  pkg(path.join(root, 'node_modules/missing'), 'missing');
  const input = { outDir, excluded: new Set<string>(), fs: filesystem };
  assert.deepEqual(missingClosureDependencies(input), [path.join('a', 'node_modules', '@scope', 'b') + ' -> missing']);
  pkg(path.join(outDir, 'node_modules/missing'), 'missing');
  assert.deepEqual(missingClosureDependencies(input), []);
}));
