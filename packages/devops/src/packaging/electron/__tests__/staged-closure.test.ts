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

test('rejects an import reader without runtime references before scanning or resolving', () => {
  const fs = memoryFs({ files: { '/stage/main.js': 'import "missing";' } });
  assert.throws(() => auditStagedClosure({ root: '/stage', scan: ['/stage/main.js'], fs,
    imports: { imports: () => ['missing'] },
    resolver: { resolve() { throw new Error('unexpected resolution'); } },
  }), { message: 'staged closure requires an AST runtime-reference reader' });
  assert.deepEqual(fs.calls, []);
});

test('refuses a scan symlink escaping the root before reading its code', () => {
  const fs = memoryFs({ files: { '/stage/entry.js': 'import "outside";' } }, {
    realpaths: { '/stage/entry.js': '/elsewhere/entry.js' },
  });
  assert.throws(() => auditStagedClosure({ root: '/stage', scan: ['/stage/entry.js'], fs,
    imports: createTypeScriptImportReader({ compiler: ts }),
    resolver: { resolve() { throw new Error('unexpected resolution'); } },
  }), { message: 'staged scan escapes root: /stage/entry.js' });
  assert.deepEqual(fs.calls, []);
});

test('refuses a package symlink escaping the stage even when no host code imports it', () => {
  const directory = '/stage/node_modules/@jini-ai/runtime';
  const fs = memoryFs({ files: { [join(directory, 'dist/main.js')]: 'export const value = 1;' } }, {
    realpaths: { [directory]: '/elsewhere/runtime' },
  });
  assert.throws(() => auditStagedClosure({ root: '/stage', scan: [], fs,
    imports: createTypeScriptImportReader({ compiler: ts }),
    resolver: { resolve() { throw new Error('unexpected resolution'); } },
  }), { message: `staged package escapes root: ${directory}` });
  assert.deepEqual(fs.calls, []);
});

test.each([undefined, '{}', '{"name":"host"}'])('missing peers remain errors with root manifest %s and never inherit an ancestor opt-in', manifest => {
  const file = '/stage/main.js';
  const files: Record<string, string> = { [file]: 'import "optional-peer";',
    '/package.json': JSON.stringify({ name: '@jini-ai/ancestor', peerDependencies: { 'optional-peer': '*' },
      peerDependenciesMeta: { 'optional-peer': { optional: true } },
      jini: { optionalPeers: { 'optional-peer': 'opt-in: Forms — Install optional-peer.' } } }),
  };
  if (manifest !== undefined) files['/stage/package.json'] = manifest;
  const fs = memoryFs({ files });
  const requests: { fromFile: string; specifier: string; kind: string }[] = [];
  const result = auditStagedClosure({ root: '/stage', scan: [file], fs,
    imports: createTypeScriptImportReader({ compiler: ts }),
    resolver: { resolve(request) { requests.push(request); throw new Error('peer not installed'); } },
  });
  assert.deepEqual(result, { checked: 1, optIns: [], problems: ['main.js:1 -> optional-peer: peer not installed'] });
  assert.deepEqual(requests, [{ fromFile: file, specifier: 'optional-peer', kind: 'import' }]);
  assert.deepEqual(fs.calls.filter(call => call.op === 'read').map(call => call.path),
    manifest === undefined ? [file] : [file, '/stage/package.json']);
});

test('an absolute missing import is reported without consulting a malformed peer manifest', () => {
  const file = '/stage/main.js';
  const fs = memoryFs({ files: { [file]: 'import "/missing.js";',
    '/stage/package.json': '{ invalid JSON',
  } });
  const result = auditStagedClosure({ root: '/stage', scan: [file], fs,
    imports: createTypeScriptImportReader({ compiler: ts }),
    resolver: { resolve() { throw 'absolute target missing'; } },
  });
  assert.deepEqual(result, { checked: 1, optIns: [], problems: ['main.js:1 -> /missing.js: absolute target missing'] });
  assert.deepEqual(fs.calls, [{ op: 'read', path: file }]);
});

test('follows local runtime code once but leaves JSON assets and third-party optional internals unscanned', () => {
  const main = '/stage/dist/main.js';
  const lazy = '/stage/dist/lazy.js';
  const data = '/stage/dist/data.json';
  const vendor = '/stage/node_modules/vendor/index.js';
  const fs = memoryFs({ files: {
    [main]: 'import "vendor";\nimport "./data.json";\nimport "./lazy.js";',
    [lazy]: 'import "./main.js";', [data]: '{"label":"asset"}', [vendor]: 'import "vendor-optional";',
  } });
  const targets = new Map([
    [`${main} -> vendor`, vendor], [`${main} -> ./data.json`, data],
    [`${main} -> ./lazy.js`, lazy], [`${lazy} -> ./main.js`, main],
  ]);
  const requests: { fromFile: string; specifier: string; kind: string }[] = [];
  const result = auditStagedClosure({ root: '/stage', scan: [main], fs,
    imports: createTypeScriptImportReader({ compiler: ts }),
    resolver: { resolve(request) {
      requests.push(request);
      const target = targets.get(`${request.fromFile} -> ${request.specifier}`);
      if (target === undefined) throw new Error(`Unexpected import: ${request.specifier}`);
      return target;
    } },
  });
  assert.deepEqual(result, { checked: 2, problems: [], optIns: [] });
  assert.deepEqual(requests, [
    { fromFile: main, specifier: 'vendor', kind: 'import' },
    { fromFile: main, specifier: './data.json', kind: 'import' },
    { fromFile: main, specifier: './lazy.js', kind: 'import' },
    { fromFile: lazy, specifier: './main.js', kind: 'import' },
  ]);
  assert.deepEqual(fs.calls, [{ op: 'read', path: main }, { op: 'read', path: lazy }]);
});
