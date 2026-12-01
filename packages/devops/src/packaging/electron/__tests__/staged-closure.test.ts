import { onTestFinished, test, type TestContext } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { StagedClosureAudit } from '../staged-closure.js';
import ts from "typescript";
import { auditStagedClosure } from "../staged-closure.js";
import { createNodeRuntimeResolver } from "../staged-closure-node.js";
import { createTypeScriptImportReader } from "../typescript.js";
import { memoryFs } from "./memory-fs.js";

/** Each audit spawns a tsx-loaded Node (15 s cap each); a test running several needs more than the 5 s default. */
const SUBPROCESS_TEST_TIMEOUT_MS = 45_000;

/** Native Node must own import.meta.resolve: Vite's SSR import.meta omits it. */
function audit(input: { root: string; scan: string[]; packageRoots?: string[] }): StagedClosureAudit {
  const directory = fileURLToPath(new URL('..', import.meta.url));
  const script = `
    import ts from 'typescript';
    import { auditStagedClosure } from ${JSON.stringify(new URL('../staged-closure.ts', import.meta.url).href)};
    import { createNodePackagingFilesystem } from ${JSON.stringify(new URL('../node.ts', import.meta.url).href)};
    import { createNodeRuntimeResolver } from ${JSON.stringify(new URL('../staged-closure-node.ts', import.meta.url).href)};
    import { createTypeScriptImportReader } from ${JSON.stringify(new URL('../typescript.ts', import.meta.url).href)};
    const input = JSON.parse(process.argv[1]);
    console.log(JSON.stringify(auditStagedClosure({ ...input, fs: createNodePackagingFilesystem({}), imports: createTypeScriptImportReader({ compiler: ts }), resolver: createNodeRuntimeResolver({}) })));
  `;
  const result = spawnSync(process.execPath, ['--experimental-import-meta-resolve', '--import', 'tsx', '--input-type=module', '--eval', script, JSON.stringify(input)], { cwd: directory, encoding: 'utf8', timeout: 15_000 });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
function fixture(_t: TestContext) {
  const parent = mkdtempSync(join(tmpdir(), 'jini-staged-'));
  onTestFinished(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(realpathSync(parent), 'stage');
  function write(file: string, content: unknown) { const target = join(parent, file); mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, typeof content === 'string' ? content : JSON.stringify(content)); }
  write('stage/package.json', { name: 'host', type: 'module' });
  write('stage/dist/server.js', "import '@jini-ai/daemon';");
  write('stage/node_modules/@jini-ai/daemon/package.json', { name: '@jini-ai/daemon', type: 'module', exports: './dist/index.js' });
  write('stage/node_modules/@jini-ai/daemon/dist/index.js', "import { createRequire } from 'node:module'; const parse = () => createRequire(import.meta.url)('smol-toml');");
  return { root, write, audit: () => audit({ root, scan: [join(root, 'dist')] }) };
}
test('staged closure rejects missing smol-toml even when an ancestor has it', t => {
  const f = fixture(t); f.write('node_modules/smol-toml/package.json', { name: 'smol-toml', main: 'index.js' }); f.write('node_modules/smol-toml/index.js', 'exports.parse = () => ({});');
  assert.match(f.audit().problems.join('\n'), /smol-toml/);
});
test('staged closure passes when smol-toml is actually present', t => {
  const f = fixture(t); f.write('stage/node_modules/smol-toml/package.json', { name: 'smol-toml', main: 'index.js' }); f.write('stage/node_modules/smol-toml/index.js', 'exports.parse = () => ({});');
  assert.deepEqual(f.audit().problems, []);
});
test('only an owning Jini optional peer classification exempts a miss', t => {
  const f = fixture(t);
  f.write('stage/node_modules/@jini-ai/daemon/package.json', { name: '@jini-ai/daemon', exports: './dist/index.js', peerDependencies: { 'smol-toml': '*' }, peerDependenciesMeta: { 'smol-toml': { optional: true } }, jini: { optionalPeers: { 'smol-toml': 'opt-in: terminal — This feature needs smol-toml.' } } });
  assert.deepEqual(f.audit().problems, []);
  assert.equal(f.audit().optIns.length, 1);
}, SUBPROCESS_TEST_TIMEOUT_MS);
test('uses import and require export conditions and detects missing relative targets', t => {
  const f = fixture(t);
  f.write('stage/node_modules/@jini-ai/daemon/dist/index.js', 'import "driver"; require("driver");');
  f.write('stage/node_modules/driver/package.json', { name: 'driver', type: 'module', exports: { import: './esm.js', require: './common.cjs' } });
  f.write('stage/node_modules/driver/esm.js', 'export const ok = true;');
  assert.match(f.audit().problems.join('\n'), /driver/);
  f.write('stage/node_modules/driver/common.cjs', 'exports.ok = true;');
  assert.deepEqual(f.audit().problems, []);
  f.write('stage/node_modules/@jini-ai/daemon/dist/index.js', 'import "./gone.js";');
  assert.match(f.audit().problems.join('\n'), /gone.js/);
}, SUBPROCESS_TEST_TIMEOUT_MS);
test('scans unreferenced Jini dist modules but does not audit third-party optional implementations', t => {
  const f = fixture(t);
  f.write('stage/node_modules/@jini-ai/daemon/dist/index.js', 'import "driver";');
  f.write('stage/node_modules/driver/package.json', { name: 'driver', main: 'index.js' });
  f.write('stage/node_modules/driver/index.js', 'try { require("third-party-optional"); } catch {}');
  assert.deepEqual(f.audit().problems, []);
  f.write('stage/node_modules/@jini-ai/daemon/dist/deferred.js', 'export const run = () => require.resolve("missing-deferred");');
  assert.match(f.audit().problems.join('\n'), /missing-deferred/);
}, SUBPROCESS_TEST_TIMEOUT_MS);
test('the asar resource layout checks Jini inside app and resolves sibling website files', t => {
  const f = fixture(t);
  f.write('resources/app/package.json', { name: 'shell', type: 'module' });
  f.write('resources/app/main.ts', 'import "../website/shared.js";');
  f.write('resources/website/shared.js', 'export const shared = true;');
  f.write('resources/app/node_modules/@jini-ai/daemon/package.json', { name: '@jini-ai/daemon', exports: './dist/index.js' });
  f.write('resources/app/node_modules/@jini-ai/daemon/dist/index.js', 'export const parse = () => require("smol-toml");');
  const resources = join(f.root, '..', 'resources');
  const app = join(resources, 'app');
  const result = audit({ root: resources, packageRoots: [app], scan: [join(app, 'main.ts')] });
  assert.equal(result.checked, 3);
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0]!, /smol-toml/);
});
test('a third-party package nested under Jini retains third-party ownership', t => {
  const f = fixture(t);
  f.write('stage/node_modules/@jini-ai/daemon/dist/index.js', 'export const ok = true;');
  f.write('stage/node_modules/@jini-ai/daemon/node_modules/vendor/package.json', { name: 'vendor', main: 'dist/index.js' });
  f.write('stage/node_modules/@jini-ai/daemon/node_modules/vendor/dist/index.js', 'try { require("vendor-optional"); } catch {}');
  assert.deepEqual(f.audit().problems, []);
});
test('a nameless dist/cjs type marker does not hide the owning optional-peer opt-in', t => {
  const f = fixture(t);
  // Dual builds write dist/cjs/package.json = {"type":"commonjs"}; the named package.json above it owns the contract.
  f.write('stage/node_modules/@jini-ai/daemon/package.json', { name: '@jini-ai/daemon', exports: './dist/index.js', peerDependencies: { 'smol-toml': '*' }, peerDependenciesMeta: { 'smol-toml': { optional: true } }, jini: { optionalPeers: { 'smol-toml': 'opt-in: terminal — This feature needs smol-toml.' } } });
  f.write('stage/node_modules/@jini-ai/daemon/dist/index.js', 'export const ok = true;');
  f.write('stage/node_modules/@jini-ai/daemon/dist/cjs/package.json', { type: 'commonjs' });
  f.write('stage/node_modules/@jini-ai/daemon/dist/cjs/index.js', 'exports.parse = () => require("smol-toml");');
  const result = f.audit();
  assert.deepEqual(result.problems, []);
  assert.equal(result.optIns.length, 1);
  assert.match(result.optIns[0]!, /dist[\\/]cjs[\\/]index\.js/);
});

test('native runtime resolver refuses startup without importer-relative resolution enabled', () => {
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', `
    import { createNodeRuntimeResolver } from ${JSON.stringify(new URL('../staged-closure-node.ts', import.meta.url).href)};
    try {
      createNodeRuntimeResolver({});
      process.stdout.write('incorrectly started');
    } catch (err) {
      process.stdout.write(err.message);
    }
  `], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', timeout: 15_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'staged closure needs node --experimental-import-meta-resolve to resolve from each staged importer');
});

test('rejects a scanned symlink to code outside the staged tree', t => {
  const f = fixture(t);
  f.write('outside.js', 'export const outside = true;');
  const link = join(f.root, 'dist', 'outside.js');
  symlinkSync(join(f.root, '..', 'outside.js'), link, 'file');
  assert.throws(f.audit, { message: new RegExp(`staged scan escapes root: .*outside\\.js`) });
});

test('reports absent and directory import targets, but excludes declarations and specs from roots', t => {
  const f = fixture(t);
  f.write('stage/dist/server.js', 'import "./missing.js";\nimport "./folder";');
  f.write('stage/dist/folder/README.md', 'not a module');
  f.write('stage/dist/types.d.ts', 'export type { T } from "type-only";');
  f.write('stage/dist/local.spec.js', 'import "test-only";');
  f.write('stage/node_modules/@jini-ai/daemon/dist/index.js', 'export const ready = true;');
  const result = f.audit();
  assert.equal(result.checked, 2);
  assert.deepEqual(result.optIns, []);
  assert.equal(result.problems.length, 2);
  assert.match(result.problems[0]!, /server\.js:1 -> \.\/missing\.js: resolved target does not exist$/);
  // A directory is never a loadable target. The tsx-loaded harness maps the bare directory specifier to a
  // file inside it that does not exist; the native 'is not a file' branch is pinned with memoryFs below.
  assert.match(result.problems[1]!, /server\.js:2 -> \.\/folder: resolved target does not exist$/);
});

test('checks resolved file containment and ignores only builtins and registered host modules', () => {
  const root = '/staged-closure-logical';
  const { fs, scan, files } = (() => {
    const scan = join(root, 'dist', 'server.js');
    const badLink = join(root, 'dist', 'escape.js');
    const directory = join(root, 'dist', 'directory');
    const good = join(root, 'dist', 'good.js');
    const files = { badLink, directory, good, missing: join(root, 'dist', 'missing.js'), outside: join(root, '..', 'outside.js') };
    const fs = memoryFs({ files: {
      [scan]: ['import "node:fs";', 'import "electron";', 'import "./escape.js";', 'import "./directory";', 'import "./missing.js";',
        'import "../outside.js";', 'import "./good.js";', 'export * from "./good.js";'].join('\n'),
      [badLink]: '', [good]: 'import "./server.js";',
    } }, { realpaths: { [badLink]: files.outside }, dirs: [directory] });
    return { fs, scan, files };
  })();
  const expected = new Map([
    ['./escape.js', files.badLink], ['./directory', files.directory], ['./missing.js', files.missing], ['../outside.js', files.outside],
    ['./good.js', files.good], ['./server.js', scan],
  ]);
  const reads: { fromFile: string; specifier: string; kind: string }[] = [];
  const result = auditStagedClosure({ root, scan: [scan, scan], fs, imports: createTypeScriptImportReader({ compiler: ts }), hostModules: new Set(['electron']),
    resolver: { resolve({ fromFile, specifier, kind }) {
      reads.push({ fromFile, specifier, kind });
      const candidate = expected.get(specifier);
      if (!candidate) throw new Error(`Unexpected runtime lookup: ${specifier}`);
      return candidate;
    } },
  });
  assert.deepEqual(reads, ['./escape.js', './directory', './missing.js', '../outside.js', './good.js', './good.js', './server.js'].map(specifier => ({
    specifier, kind: 'import', fromFile: specifier === './server.js' ? files.good : scan,
  })));
  const relativeFile = join('dist', 'server.js');
  assert.deepEqual(result, { checked: 2, optIns: [], problems: [
    `${relativeFile}:3 -> ./escape.js: resolved symlink escapes the staged tree`,
    `${relativeFile}:4 -> ./directory: resolved target is not a file`,
    `${relativeFile}:5 -> ./missing.js: resolved target does not exist`,
    `${relativeFile}:6 -> ../outside.js: resolved outside the staged tree`,
  ] });
});

test('uses the nearest named Jini manifest for peer exemptions even in a nested package tree', () => {
  const root = '/stage';
  const owner = join(root, 'node_modules/vendor/node_modules/@jini-ai/runtime');
  const file = join(owner, 'dist/cjs/main.cjs');
  const fs = memoryFs({ files: {
    [join(owner, 'package.json')]: JSON.stringify({ name: '@jini-ai/runtime', peerDependencies: { 'optional-receiver': '*' },
      peerDependenciesMeta: { 'optional-receiver': { optional: true } },
      jini: { optionalPeers: { 'optional-receiver': 'opt-in: Forms — Install optional-receiver to receive forms.' } } }),
    [join(owner, 'dist/cjs/package.json')]: '{"type":"commonjs"}',
    [file]: 'require("optional-receiver/feature");\nrequire("./missing.cjs");\nrequire("#declared-alias");',
  } });
  const runtimeFile = join('node_modules/vendor/node_modules/@jini-ai/runtime/dist/cjs/main.cjs');
  assert.deepEqual(auditStagedClosure({ root, scan: [join(root, 'nonexistent')], fs, imports: createTypeScriptImportReader({ compiler: ts }),
    resolver: { resolve({ specifier }) { throw `unavailable: ${specifier}`; } },
  }), {
    checked: 1,
    optIns: [`${runtimeFile}:1 -> optional-receiver/feature (opt-in: Forms — Install optional-receiver to receive forms.)`],
    problems: [`${runtimeFile}:2 -> ./missing.cjs: unavailable: ./missing.cjs`, `${runtimeFile}:3 -> #declared-alias: unavailable: #declared-alias`],
  });
});

test('in-process: the native resolver refuses to start without the flag, and resolves require edges from the importer', t => {
  const flag = '--experimental-import-meta-resolve';
  const original = [...process.execArgv];
  assert.throws(() => createNodeRuntimeResolver({}), { message: 'staged closure needs node --experimental-import-meta-resolve to resolve from each staged importer' });
  const f = fixture(t);
  f.write('stage/node_modules/driver/package.json', { name: 'driver', main: 'main.cjs' });
  f.write('stage/node_modules/driver/main.cjs', 'exports.ok = true;');
  process.execArgv.push(flag);
  try {
    const resolver = createNodeRuntimeResolver({});
    assert.equal(resolver.resolve({ fromFile: join(f.root, 'dist', 'server.js'), specifier: 'driver', kind: 'require' }), join(f.root, 'node_modules', 'driver', 'main.cjs'));
  } finally {
    process.execArgv.splice(0, process.execArgv.length, ...original);
  }
});

test('a host without a named manifest reports absolute and bare missing imports without exemptions', () => {
  const root = '/stage';
  const file = '/stage/dist/main.js';
  const fs = memoryFs({ files: {
    [file]: 'import "missing-host-peer";\nimport "/absent.js";',
    '/stage/package.json': '{"type":"module"}',
    '/stage/node_modules/.cache/ignored.js': 'import "ignored";',
  } });
  assert.deepEqual(auditStagedClosure({ root, scan: [file], fs,
    imports: createTypeScriptImportReader({ compiler: ts }),
    resolver: { resolve({ specifier }) { throw new Error(`missing ${specifier}`); } },
  }), { checked: 1, optIns: [], problems: [
    'dist/main.js:1 -> missing-host-peer: missing missing-host-peer',
    'dist/main.js:2 -> /absent.js: missing /absent.js',
  ] });
});

test('refuses a package symlink escaping the stage before reading its code', () => {
  const fs = memoryFs({ files: { '/stage/node_modules/@jini-ai/core/dist/index.js': '' } }, {
    realpaths: { '/stage/node_modules/@jini-ai/core': '/external/core' },
  });
  assert.throws(() => auditStagedClosure({ root: '/stage', scan: [], fs,
    imports: createTypeScriptImportReader({ compiler: ts }),
    resolver: { resolve() { throw new Error('no imports should be resolved'); } },
  }), { message: 'staged package escapes root: /stage/node_modules/@jini-ai/core' });
  assert.deepEqual(fs.calls, []);
});

test('a scoped optional peer subpath uses its two-segment package name for the owning opt-in', () => {
  const fs = memoryFs({ files: {
    '/stage/package.json': JSON.stringify({ name: '@jini-ai/runtime', peerDependencies: { '@vendor/receiver': '*' },
      peerDependenciesMeta: { '@vendor/receiver': { optional: true } },
      jini: { optionalPeers: { '@vendor/receiver': 'opt-in: Forms — Install @vendor/receiver to receive forms.' } } }),
    '/stage/main.js': 'import "@vendor/receiver/feature";',
  } });
  assert.deepEqual(auditStagedClosure({ root: '/stage', scan: ['/stage/main.js'], fs,
    imports: createTypeScriptImportReader({ compiler: ts }),
    resolver: { resolve() { throw new Error('receiver is not installed'); } },
  }), { checked: 1, problems: [], optIns: [
    'main.js:1 -> @vendor/receiver/feature (opt-in: Forms — Install @vendor/receiver to receive forms.)',
  ] });
});

test('accepts the stage root itself as a scan directory and ignores non-runtime files', () => {
  const fs = memoryFs({ files: {
    '/stage/main.js': 'export const ready = true;', '/stage/README.md': 'documentation',
    '/stage/api.d.ts': 'export type Value = string;', '/stage/main.spec.js': 'import "test-only";',
  } });
  assert.deepEqual(auditStagedClosure({ root: '/stage', scan: ['/stage'], fs,
    imports: createTypeScriptImportReader({ compiler: ts }),
    resolver: { resolve() { throw new Error('no runtime imports'); } },
  }), { checked: 1, problems: [], optIns: [] });
  assert.deepEqual(fs.calls, [{ op: 'read', path: '/stage/main.js' }]);
});

test('refuses an escaping scanned file before reading or resolving it', () => {
  const fs = memoryFs({ files: { '/stage/main.js': 'import "secret";' } }, { realpaths: { '/stage/main.js': '/stage-other/main.js' } });
  assert.throws(() => auditStagedClosure({ root: '/stage', scan: ['/stage/main.js'], fs,
    imports: createTypeScriptImportReader({ compiler: ts }),
    resolver: { resolve() { throw new Error('must not resolve escaped code'); } },
  }), { name: 'Error', message: 'staged scan escapes root: /stage/main.js' });
  assert.deepEqual(fs.calls, []);
});

test('refuses an import-only reader before accessing the stage', () => {
  const fs = memoryFs({ files: {} });
  assert.throws(() => auditStagedClosure({ root: '/stage', scan: ['/stage/main.js'], fs,
    imports: { imports: () => [] },
    resolver: { resolve() { throw new Error('must not resolve without a reference reader'); } },
  }), { name: 'Error', message: 'staged closure requires an AST runtime-reference reader' });
  assert.deepEqual(fs.calls, []);
});

test('follows resolved Jini dist imports but leaves third-party implementations and data opaque', () => {
  const fs = memoryFs({ files: {
    '/stage/main.js': 'import "@jini-ai/core";\nimport "vendor";\nimport "./payload.json";',
    '/stage/node_modules/@jini-ai/core/dist/index.js': 'import "missing-core-runtime";',
    '/stage/node_modules/vendor/main.js': 'import "missing-vendor-optional";',
    '/stage/payload.json': '{"note":"data is not code"}',
  } });
  const targets = new Map([
    ['@jini-ai/core', '/stage/node_modules/@jini-ai/core/dist/index.js'],
    ['vendor', '/stage/node_modules/vendor/main.js'], ['./payload.json', '/stage/payload.json'],
  ]);
  // Without automatic package roots, only following the host's import can audit the Jini target.
  const result = auditStagedClosure({ root: '/stage', scan: ['/stage/main.js'], packageRoots: [], fs,
    imports: createTypeScriptImportReader({ compiler: ts }),
    resolver: { resolve({ specifier }) {
      const target = targets.get(specifier);
      if (target === undefined) throw new Error(`missing ${specifier}`);
      return target;
    } },
  });
  assert.deepEqual(result, { checked: 2, optIns: [], problems: [
    'node_modules/@jini-ai/core/dist/index.js:1 -> missing-core-runtime: missing missing-core-runtime',
  ] });
  assert.deepEqual(fs.calls, [
    { op: 'read', path: '/stage/main.js' }, { op: 'read', path: '/stage/node_modules/@jini-ai/core/dist/index.js' },
  ]);
});
