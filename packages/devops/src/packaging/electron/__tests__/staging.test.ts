import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'vitest';
import {
  missingClosureDependencies, declaredDependencies, diskBytes, isExcluded, stagedPackageDirs, stageTransitiveDependencies,
} from '../staging.js';
import type { PackageResolverPort } from '../ports.js';
import { effects, memoryFs } from './memory-fs.js';

const BACKSLASH = String.fromCharCode(92);
const manifestOf = (name: string, version: string | undefined, dependencies: Record<string, string> = {}) => JSON.stringify({ name, version, dependencies });
/** Resolves `name` from any directory to `/store/<name>` unless `table` overrides it. */
function resolverOf(table: Record<string, string | undefined> = {}): PackageResolverPort & { requests: string[] } {
  const requests: string[] = [];
  return { requests, resolve: ({ fromDirectory, packageName }) => {
    requests.push(`${fromDirectory} -> ${packageName}`);
    const key = `${fromDirectory} -> ${packageName}`;
    return key in table ? table[key] : packageName in table ? table[packageName] : `/store/${packageName}`;
  } };
}

describe('isExcluded / declaredDependencies', () => {
  test('an exact name is excluded', () => { assert.equal(isExcluded({ name: 'electron', excluded: new Set(['electron']) }), true); });
  test('a scoped name is excluded by its scope', () => { assert.equal(isExcluded({ name: '@types/node', excluded: new Set(['@types']) }), true); });
  test('a backslash-joined name is excluded by its first segment', () => { assert.equal(isExcluded({ name: `@types${BACKSLASH}node`, excluded: new Set(['@types']) }), true); });
  test('an unrelated name is not excluded', () => { assert.equal(isExcluded({ name: '@typesx/node', excluded: new Set(['@types', 'node']) }), false); });
  test('a directory without package.json declares nothing', () => { assert.deepEqual(declaredDependencies({ packageDir: '/p', fs: memoryFs({ files: {} }) }), []); });
  test('a manifest without dependencies declares nothing', () => { assert.deepEqual(declaredDependencies({ packageDir: '/p', fs: memoryFs({ files: { '/p/package.json': '{}' } }) }), []); });
  test('declared dependency names come from the manifest', () => { assert.deepEqual(declaredDependencies({ packageDir: '/p', fs: memoryFs({ files: { '/p/package.json': manifestOf('p', '1', { a: '1', '@s/b': '2' }) } }) }), ['a', '@s/b']); });
});

describe('stageTransitiveDependencies', () => {
  const root = '/app';
  const base = { roots: [root], outDir: '/out', excluded: new Set<string>() };
  test('stages the closure once, follows cycles, drops nested node_modules and counts copies', () => {
    const fs = memoryFs({ files: {
      '/app/package.json': manifestOf('app', '1', { a: '1' }), '/store/a/package.json': manifestOf('a', '1', { b: '1' }),
      '/store/b/package.json': manifestOf('b', '1', { a: '1' }), '/store/b/node_modules/x/package.json': manifestOf('x', '1'),
    } });
    assert.equal(stageTransitiveDependencies({ ...base, fs, resolver: resolverOf() }), 2);
    assert.deepEqual(effects(fs), [
      { op: 'copy', from: '/store/a', to: '/out/node_modules/a', dropNestedModules: true, excluding: false },
      { op: 'copy', from: '/store/b', to: '/out/node_modules/b', dropNestedModules: true, excluding: false },
    ]);
  });
  test('roots that share a real path are walked once', () => {
    const fs = memoryFs({ files: { '/real/package.json': manifestOf('app', '1', { a: '1' }), '/store/a/package.json': manifestOf('a', '1') } }, { realpaths: { '/l1': '/real', '/l2': '/real' } });
    const resolver = resolverOf();
    assert.equal(stageTransitiveDependencies({ ...base, roots: ['/l1', '/l2'], fs, resolver }), 1);
    assert.deepEqual(resolver.requests, ['/real -> a']);
  });
  test('the resolved directory is canonicalised before staging', () => {
    const fs = memoryFs({ files: { '/app/package.json': manifestOf('app', '1', { a: '1' }), '/pnpm/a@1/package.json': manifestOf('a', '1') } }, { realpaths: { '/store/a': '/pnpm/a@1' } });
    stageTransitiveDependencies({ ...base, fs, resolver: resolverOf() });
    assert.deepEqual(effects(fs).map(call => call.op === 'copy' && call.from), ['/pnpm/a@1']);
  });
  for (const name of ['../escape', '..', 'a/b', '@scope/../x', '.hidden', '']) {
    test(`an invalid dependency name ${JSON.stringify(name)} is refused before resolution`, () => {
      const fs = memoryFs({ files: { '/app/package.json': JSON.stringify({ dependencies: { [name]: '1' } }) } });
      const resolver = resolverOf();
      assert.throws(() => stageTransitiveDependencies({ ...base, fs, resolver }), { message: `Invalid package name: ${name}` });
      assert.deepEqual(resolver.requests, []);
    });
  }
  test('an excluded dependency is neither resolved nor staged', () => {
    const fs = memoryFs({ files: { '/app/package.json': manifestOf('app', '1', { electron: '1', '@types/node': '1' }) } });
    const resolver = resolverOf();
    assert.equal(stageTransitiveDependencies({ ...base, excluded: new Set(['electron', '@types']), fs, resolver }), 0);
    assert.deepEqual(resolver.requests, []);
  });
  test('an unresolved dependency names both ends and nothing is copied', () => {
    const fs = memoryFs({ files: { '/app/package.json': manifestOf('app', '1', { gone: '1' }) } });
    assert.throws(() => stageTransitiveDependencies({ ...base, fs, resolver: resolverOf({ gone: undefined }) }), { message: 'Unresolved production dependency: /app -> gone' });
    assert.deepEqual(effects(fs), []);
  });
  function twoCopies(versions: { first: string | undefined; second: string | undefined }) {
    return memoryFs({ files: {
      '/app/package.json': manifestOf('app', '1', { a: '1', b: '1' }),
      '/store/a/package.json': manifestOf('a', '1', { shared: '1' }), '/store/b/package.json': manifestOf('b', '1', { shared: '1' }),
      '/one/package.json': manifestOf('shared', versions.first), '/two/package.json': manifestOf('shared', versions.second),
    } });
  }
  const sharedResolver = () => resolverOf({ '/store/a -> shared': '/one', '/store/b -> shared': '/two' });
  for (const versions of [{ first: '1.0.0', second: '2.0.0' }, { first: undefined, second: undefined }]) {
    test(`two different directories (${versions.first ?? 'unversioned'} / ${versions.second ?? 'unversioned'}): the second nests under its dependent`, () => {
      const fs = twoCopies(versions);
      assert.equal(stageTransitiveDependencies({ ...base, fs, resolver: sharedResolver() }), 4);
      assert.deepEqual(effects(fs).filter(call => call.op === 'copy' && call.to.endsWith('/shared')).map(call => call.op === 'copy' && `${call.from} -> ${call.to}`), [
        '/one -> /out/node_modules/shared', '/two -> /out/node_modules/b/node_modules/shared',
      ]);
    });
  }
  test('two different directories with the same version stage the first one only', () => {
    const fs = twoCopies({ first: '1.0.0', second: '1.0.0' });
    assert.equal(stageTransitiveDependencies({ ...base, fs, resolver: sharedResolver() }), 3);
    assert.ok(effects(fs).some(call => call.op === 'copy' && call.from === '/one'));
    assert.ok(!effects(fs).some(call => call.op === 'copy' && call.from === '/two'));
  });
  test('the same unversioned directory reached twice does not conflict', () => {
    const fs = twoCopies({ first: undefined, second: undefined });
    assert.equal(stageTransitiveDependencies({ ...base, fs, resolver: resolverOf({ '/store/a -> shared': '/one', '/store/b -> shared': '/one' }) }), 3);
  });
  test('an already-staged destination with the same version is kept and not recopied', () => {
    const fs = memoryFs({ files: { '/app/package.json': manifestOf('app', '1', { a: '1' }), '/store/a/package.json': manifestOf('a', '1'), '/out/node_modules/a/package.json': manifestOf('a', '1') } });
    assert.equal(stageTransitiveDependencies({ ...base, fs, resolver: resolverOf() }), 0);
    assert.deepEqual(effects(fs), []);
  });
  test('an already-staged destination with the same version still has its own dependencies staged', () => {
    const fs = memoryFs({ files: { '/app/package.json': manifestOf('app', '1', { a: '1' }), '/store/a/package.json': manifestOf('a', '1', { z: '1' }), '/store/z/package.json': manifestOf('z', '1'), '/out/node_modules/a/package.json': manifestOf('a', '1') } });
    assert.equal(stageTransitiveDependencies({ ...base, fs, resolver: resolverOf() }), 1);
    assert.deepEqual(effects(fs).map(call => call.op === 'copy' && call.to), ['/out/node_modules/z']);
  });
  test('an already-staged destination with another version conflicts', () => {
    const fs = memoryFs({ files: { '/app/package.json': manifestOf('app', '1', { a: '1' }), '/store/a/package.json': manifestOf('a', '1'), '/out/node_modules/a/package.json': manifestOf('a', '2') } });
    assert.throws(() => stageTransitiveDependencies({ ...base, fs, resolver: resolverOf() }), { message: /^Package version conflict while flattening a: \/store\/a / });
  });
  test('an already-staged destination without a manifest conflicts', () => {
    const fs = memoryFs({ files: { '/app/package.json': manifestOf('app', '1', { a: '1' }), '/store/a/package.json': manifestOf('a', '1'), '/out/node_modules/a/index.js': '' } });
    assert.throws(() => stageTransitiveDependencies({ ...base, fs, resolver: resolverOf() }), { message: /^Package version conflict while flattening a: \/store\/a / });
  });
  test('an already-staged destination conflicts when the source has no version', () => {
    const fs = memoryFs({ files: { '/app/package.json': manifestOf('app', '1', { a: '1' }), '/store/a/package.json': manifestOf('a', undefined), '/out/node_modules/a/package.json': manifestOf('a', undefined) } });
    assert.throws(() => stageTransitiveDependencies({ ...base, fs, resolver: resolverOf() }), { message: /^Package version conflict while flattening a: \/store\/a / });
  });
  /** npm's layout: /app needs b and debug@4 (hoisted); b keeps its own debug@2 in /store/b/node_modules. */
  function nestedDebug(extra: Record<string, string> = {}) {
    return memoryFs({ files: {
      '/app/package.json': manifestOf('app', '1', { b: '1', debug: '4' }), '/store/b/package.json': manifestOf('b', '1', { debug: '2' }),
      '/store/debug/package.json': manifestOf('debug', '4.4.3'), '/store/b/node_modules/debug/package.json': manifestOf('debug', '2.6.9'), ...extra,
    } });
  }
  const nestedResolver = (table: Record<string, string> = {}) => resolverOf({ '/store/b -> debug': '/store/b/node_modules/debug', ...table });
  test('a transitive package keeps its own conflicting nested version under itself instead of failing', () => {
    const fs = nestedDebug();
    assert.equal(stageTransitiveDependencies({ ...base, fs, resolver: nestedResolver() }), 3);
    assert.deepEqual(effects(fs).map(call => call.op === 'copy' && `${call.from} -> ${call.to}`), [
      '/store/b -> /out/node_modules/b', '/store/debug -> /out/node_modules/debug',
      '/store/b/node_modules/debug -> /out/node_modules/b/node_modules/debug',
    ]);
  });
  test('a nested version also stays nested when the top level was staged before the walk', () => {
    const fs = nestedDebug({ '/app/package.json': manifestOf('app', '1', { b: '1' }), '/out/node_modules/debug/package.json': manifestOf('debug', '4.4.3') });
    assert.equal(stageTransitiveDependencies({ ...base, fs, resolver: nestedResolver() }), 2);
    assert.deepEqual(effects(fs).map(call => call.op === 'copy' && call.to), ['/out/node_modules/b', '/out/node_modules/b/node_modules/debug']);
  });
  test('a nested package resolves its own dependencies from where it is staged', () => {
    const fs = nestedDebug({
      '/store/debug/package.json': manifestOf('debug', '4.4.3', { ms: '2.1' }), '/store/ms/package.json': manifestOf('ms', '2.1.3'),
      '/store/b/node_modules/debug/package.json': manifestOf('debug', '2.6.9', { ms: '2.0' }), '/store/b/node_modules/ms/package.json': manifestOf('ms', '2.0.0'),
    });
    stageTransitiveDependencies({ ...base, fs, resolver: nestedResolver({ '/store/b/node_modules/debug -> ms': '/store/b/node_modules/ms' }) });
    // npm's own layout: b's ms sits beside b's debug, where Node finds it from debug.
    assert.ok(effects(fs).some(call => call.op === 'copy' && call.from === '/store/b/node_modules/ms' && call.to === '/out/node_modules/b/node_modules/ms'));
    assert.deepEqual(missingClosureDependencies({ outDir: '/out', excluded: new Set(), fs }), []);
  });
  test('a nested package already shipped above its dependent is reused, not copied again', () => {
    const fs = nestedDebug({ '/store/b/node_modules/c/package.json': manifestOf('c', '1', { debug: '2' }), '/store/b/package.json': manifestOf('b', '1', { debug: '2', c: '1' }) });
    const resolver = nestedResolver({ '/store/b -> c': '/store/b/node_modules/c', '/store/b/node_modules/c -> debug': '/store/b/node_modules/debug' });
    assert.equal(stageTransitiveDependencies({ ...base, fs, resolver }), 4);
    assert.ok(!effects(fs).some(call => call.op === 'copy' && call.to.endsWith('/c/node_modules/debug')));
  });
  test('conflicting versions that alternate down a dependency cycle are refused instead of nesting forever', () => {
    const fs = memoryFs({ files: {
      '/app/package.json': manifestOf('app', '1', { a: '1', b: '1' }), '/store/a/package.json': manifestOf('a', '1', { b: '1' }), '/store/b/package.json': manifestOf('b', '1', { a: '2' }),
      '/a2/package.json': manifestOf('a', '2', { b: '2' }), '/b2/package.json': manifestOf('b', '2', { a: '1' }),
    } });
    const resolver = resolverOf({ '/store/b -> a': '/a2', '/a2 -> b': '/b2', '/b2 -> a': '/store/a' });
    assert.throws(() => stageTransitiveDependencies({ ...base, fs, resolver }), { message: /^Package version conflict while flattening b: / });
    assert.deepEqual(effects(fs), []);
  });
  test('a scoped dependency is staged under its scope directory', () => {
    const fs = memoryFs({ files: { '/app/package.json': manifestOf('app', '1', { '@s/a': '1' }), '/store/@s/a/package.json': manifestOf('@s/a', '1') } });
    assert.equal(stageTransitiveDependencies({ ...base, fs, resolver: resolverOf() }), 1);
    assert.deepEqual(effects(fs).map(call => call.op === 'copy' && call.to), ['/out/node_modules/@s/a']);
  });
});

describe('stagedPackageDirs', () => {
  test('a missing modules directory has no packages', () => { assert.deepEqual(stagedPackageDirs({ modulesDir: '/m', fs: memoryFs({ files: {} }) }), []); });
  test('hidden entries and manifest-less directories are skipped; scopes are containers', () => {
    const fs = memoryFs({ files: {
      '/m/.bin/tool': '', '/m/plain/package.json': '{}', '/m/nomanifest/index.js': '',
      '/m/@s/one/package.json': '{}', '/m/@s/two/index.js': '', '/m/@empty/.keep/x': '',
    } });
    assert.deepEqual(stagedPackageDirs({ modulesDir: '/m', fs }), ['/m/plain', '/m/@s/one']);
  });
});

describe('missingClosureDependencies', () => {
  const base = { outDir: '/out', excluded: new Set(['excluded']) };
  test('a missing staged tree is refused', () => {
    assert.throws(() => missingClosureDependencies({ ...base, fs: memoryFs({ files: {} }) }), { message: 'staged node_modules tree is missing' });
  });
  test('hoisted, nested and excluded dependencies satisfy the closure', () => {
    const fs = memoryFs({ files: {
      '/out/node_modules/a/package.json': manifestOf('a', '1', { b: '1', c: '1', excluded: '1' }),
      '/out/node_modules/b/package.json': manifestOf('b', '1'), '/out/node_modules/a/node_modules/c/package.json': manifestOf('c', '1'),
    } });
    assert.deepEqual(missingClosureDependencies({ ...base, fs }), []);
  });
  test('every missing dependency is listed relative to the staged tree', () => {
    const fs = memoryFs({ files: { '/out/node_modules/a/package.json': manifestOf('a', '1', { x: '1' }), '/out/node_modules/@s/b/package.json': manifestOf('@s/b', '1', { y: '1' }), '/out/node_modules/x/index.js': '' } });
    assert.deepEqual(missingClosureDependencies({ ...base, fs }), ['a -> x', '@s/b -> y']);
  });
  test('an invalid declared name is refused', () => {
    const fs = memoryFs({ files: { '/out/node_modules/a/package.json': JSON.stringify({ dependencies: { '../up': '1' } }) } });
    assert.throws(() => missingClosureDependencies({ ...base, fs }), { message: 'Invalid package name: ../up' });
  });
  test('two staged directories that resolve to one real package are inspected once', () => {
    const fs = memoryFs(
      { files: { '/out/node_modules/a/package.json': manifestOf('a', '1', { x: '1' }), '/out/node_modules/b/package.json': manifestOf('b', '1', { y: '1' }) } },
      { realpaths: { '/out/node_modules/b': '/out/node_modules/a' } },
    );
    assert.deepEqual(missingClosureDependencies({ ...base, fs }), ['a -> x']);
  });
});

describe('diskBytes', () => {
  test('diskBytes sums files recursively', () => { assert.equal(diskBytes({ absolutePath: '/d', fs: memoryFs({ files: { '/d/a': '', '/d/e/b': '', '/d/e/c': '' } }, { diskBytes: 4 }) }), 12); });
  test('diskBytes of a file is its own size', () => { assert.equal(diskBytes({ absolutePath: '/d/a', fs: memoryFs({ files: { '/d/a': '' } }, { diskBytes: 4 }) }), 4); });
});

test('packaged siblings keep the dependency version they resolved before a later sibling is staged', () => {
  const fs = memoryFs({ files: {
    '/app/package.json': manifestOf('app', '1', { b: '1', shared: '1' }),
    '/store/shared/package.json': manifestOf('shared', '1'),
    '/store/b/package.json': manifestOf('b', '1', { inner: '1', a: '1', c: '1' }),
    // Force b's children to stay nested, as in an ordinary npm tree with version conflicts.
    '/out/node_modules/inner/package.json': manifestOf('inner', '2'),
    '/out/node_modules/a/package.json': manifestOf('a', '2'),
    '/out/node_modules/c/package.json': manifestOf('c', '2'),
    '/store/b/node_modules/inner/package.json': manifestOf('inner', '1', { shared: '1' }),
    '/store/b/node_modules/a/package.json': manifestOf('a', '1', { shared: '1' }),
    '/store/b/node_modules/c/package.json': manifestOf('c', '1', { shared: '2' }),
    '/store/b/node_modules/shared/package.json': manifestOf('shared', '2'),
  } });
  const resolver = resolverOf({
    '/store/b -> inner': '/store/b/node_modules/inner',
    '/store/b -> a': '/store/b/node_modules/a',
    '/store/b -> c': '/store/b/node_modules/c',
    '/store/b/node_modules/inner -> shared': '/store/shared',
    '/store/b/node_modules/a -> shared': '/store/shared',
    '/store/b/node_modules/c -> shared': '/store/b/node_modules/shared',
  });
  stageTransitiveDependencies({ roots: ['/app'], outDir: '/out', excluded: new Set(), fs, resolver });
  // Resolve the shipped tree by Node's ancestor rule, not just its planned copy inventory.
  const versionSeenFrom = (directory: string): string | undefined => {
    for (let current = directory; current.startsWith('/out'); current = path.dirname(current)) {
      const file = path.join(current, 'node_modules/shared/package.json');
      if (fs.exists({ path: file })) return (JSON.parse(Buffer.from(fs.read({ path: file })).toString('utf8')) as { version: string }).version;
    }
    return undefined;
  };
  assert.equal(versionSeenFrom('/out/node_modules/b/node_modules/inner'), '1');
  assert.equal(versionSeenFrom('/out/node_modules/b/node_modules/a'), '1');
  assert.equal(versionSeenFrom('/out/node_modules/b/node_modules/c'), '2');
});

test('closure checking refuses a dependency symlink that resolves to the checkout rather than the payload', () => {
  const fs = memoryFs({
    files: {
      '/out/node_modules/main/package.json': manifestOf('main', '1', { 'worker': '2' }),
      '/out/node_modules/worker/package.json': manifestOf('worker', '2'),
    },
  }, { realpaths: { '/out/node_modules/worker': '/checkout/node_modules/worker' } });
  assert.deepEqual(missingClosureDependencies({ outDir: '/out', fs, excluded: new Set() }), ['main -> worker']);
});
