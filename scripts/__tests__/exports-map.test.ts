import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkExportMaps } from '../check-export-maps.js';
import { assertDocumentedExportRemovals } from '../lib/release-export-removals.js';
import {
  compressExports, expandExports, exportListProblems, resolveExport, shouldCompress,
} from '../lib/exports-map.mjs';

const entry = (name: string) => ({
  types: `./dist/${name}.d.ts`, import: `./dist/${name}.js`, default: `./dist/${name}.js`,
});
const listOf = (...names: string[]) => Object.fromEntries(names.map(name => [`./${name}`, entry(name)]));

const temporary: string[] = [];
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'exports-map-'));
  temporary.push(root);
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  return root;
}
afterEach(() => { for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true }); });

const modules = new Set([
  'a/one', 'a/two', 'a/three', 'a/four', 'a/five', 'a/secret', 'a/__tests__/one.test', 'b/index', 'b/helper', 'c/index', 'd/index', 'index',
]);
const list = {
  ...listOf('a/one', 'a/two', 'a/three', 'a/four', 'a/five'),
  './b': entry('b/index'), './c': entry('c/index'), './d': entry('d/index'),
  '.': entry('index'), './style.css': './src/style.css',
};

describe('compact exports maps', () => {
  it('resolves exactly the listed subpaths, excluding private and test modules', () => {
    const map = compressExports({ list, modules });
    expect(Object.keys(map).some(key => key.includes('*'))).toBe(true);
    expect(exportListProblems({ map, list, modules })).toEqual([]);
    for (const [subpath, value] of Object.entries(list)) expect(resolveExport(map, subpath)).toEqual(value);
    for (const subpath of ['./a/secret', './a/__tests__/one.test', './b/index', './b/helper']) {
      const value = resolveExport(map, subpath) as ReturnType<typeof entry> | null | undefined;
      expect(value && modules.has(value.import.slice('./dist/'.length, -'.js'.length))).toBeFalsy();
    }
    expect(Object.keys(expandExports({ map, list, modules })).sort()).toEqual(Object.keys(list).sort());
  });

  it('reports a module that a pattern newly exposes, a lost subpath and a changed target', () => {
    const map = compressExports({ list, modules });
    const grown = new Set([...modules, 'a/new']);
    expect(exportListProblems({ map, list, modules: grown })).toEqual(['"./a/new" is importable but not listed']);
    expect(exportListProblems({ map: { ...map, './a/one': null }, list, modules })).toEqual(['listed subpath "./a/one" no longer resolves']);
    expect(exportListProblems({ map: { ...map, './a/one': entry('a/two') }, list, modules }))
      .toEqual(['"./a/one" resolves to different targets than listed']);
  });

  it('agrees with the resolver in Node, including null exclusions', () => {
    const map = compressExports({ list, modules });
    const root = tree(Object.fromEntries([
      ['node_modules/sample/package.json', JSON.stringify({ name: 'sample', type: 'module', exports: map })],
      ['node_modules/sample/src/style.css', ''],
      ...[...modules].map(name => [`node_modules/sample/dist/${name}.js`, '']),
      ['probe.mjs', `import { existsSync } from 'node:fs';
        const importable = JSON.parse(process.argv[2]).filter(name => {
          try { return existsSync(new URL(import.meta.resolve('sample' + name.slice(1)))); } catch { return false; }
        });
        console.log(JSON.stringify(importable));`],
    ]));
    const probes = [...new Set([...Object.keys(list), ...[...modules].map(name => `./${name}`)])];
    const output = execFileSync(process.execPath, [join(root, 'probe.mjs'), JSON.stringify(probes)], { encoding: 'utf8' });
    expect((JSON.parse(output) as string[]).sort()).toEqual(Object.keys(list).sort());
  });

  it('does not report subpaths folded into patterns as removed at release', () => {
    const map = compressExports({ list, modules });
    const release = (candidate: typeof map) => assertDocumentedExportRemovals({
      name: 'sample', published: list, candidate, expanded: expandExports({ map: candidate, list, modules }), changesets: [],
    });
    expect(() => release(map)).not.toThrow();
    expect(() => release({ ...map, './a/one': null })).toThrow('sample/a/one');
  });

  it('asks for a list once an unlisted map is large and repetitive', () => {
    const names = Array.from({ length: 80 }, (_, index) => `part/m${index}`);
    expect(shouldCompress({ map: listOf(...names), modules: new Set(names) })).toBe(true);
    expect(shouldCompress({ map: listOf(...names.slice(0, 10)), modules: new Set(names) })).toBe(false);
  });

  it('fails the guard when explicit keys grow back', () => {
    const names = Array.from({ length: 80 }, (_, index) => `part/m${index}`);
    const root = tree({
      'packages/sample/package.json': JSON.stringify({ name: '@jini-ai/sample', exports: listOf(...names) }),
      'packages/sample/public-exports.json': JSON.stringify(listOf(...names)),
      ...Object.fromEntries(names.map(name => [`packages/sample/src/${name}.ts`, 'export {};'])),
    });
    expect(checkExportMaps({ repoRoot: root }).map(violation => violation.rule)).toEqual(['EXP-size']);
  });
});

describe('the workspace exports maps', () => {
  it('match their public export lists', () => {
    expect(checkExportMaps()).toEqual([]);
  });
});
