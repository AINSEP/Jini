import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { matrix, select, workspacePackages } from '../ci-affected.mjs';

const pkg = (dir: string, name: string, deps: string[] = []) => ({
  dir,
  manifest: { name, scripts: { test: 'vitest run' }, devDependencies: Object.fromEntries(deps.map(dep => [dep, '*'])) },
});
const packages = [pkg('packages/a', 'a'), pkg('packages/b', 'b', ['a']), pkg('packages/c', 'c', ['b']),
  pkg('packages/c/nested', 'nested'), pkg('packages/d', 'd')];

it('selects a touched package and everything that depends on it, transitively', () => {
  expect(select({ packages, files: ['packages/a/src/index.ts'] })).toEqual({
    affected: ['packages/a', 'packages/b', 'packages/c'], changed: ['packages/a'],
  });
});

it('gives a nested package its own files', () => {
  expect(select({ packages, files: ['packages/c/nested/x.ts'] }).affected).toEqual(['packages/c/nested']);
});

it('selects the whole workspace for a root input or an unknown base', () => {
  expect(select({ packages, files: ['pnpm-lock.yaml'] }).affected).toHaveLength(packages.length);
  expect(select({ packages, files: null }).affected).toHaveLength(packages.length);
});

it('never returns an empty matrix', () => {
  expect(matrix({ packages, files: ['README.md'] }).include).toEqual([{ id: '1-of-1', packages: [], changed: [] }]);
});

it('discovers the real workspace, including nested and example packages', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const dirs = workspacePackages({ root }).map(({ dir }) => dir);
  expect(dirs).toEqual(expect.arrayContaining(['packages/core', 'packages/cms/forms', 'examples/minimal-host']));
  const testable = workspacePackages({ root }).filter(({ manifest }) => manifest.scripts?.test).map(({ dir }) => dir);
  expect(matrix({ packages: workspacePackages({ root }), files: null }).include.flatMap(entry => entry.packages).sort())
    .toEqual(testable);
});
