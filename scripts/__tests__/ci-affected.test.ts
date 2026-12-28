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
  expect(matrix({ packages, files: ['README.md'] }).include).toEqual([{ id: '1-of-1', packages: [], tests: [], changed: [] }]);
});

it('runs a changed package once when its coverage run is the same suite and can fail the job', () => {
  const scripted = (dir: string, coverage: string) => ({
    dir, manifest: { name: dir, scripts: { test: 'vitest run', 'test:coverage': coverage } },
  });
  const same = scripted('packages/same', 'vitest run --coverage');
  const warnOnly = scripted('packages/warn-only', 'vitest run --coverage');
  const differs = scripted('packages/differs', 'vitest run -c vitest.coverage.config.ts --coverage');
  const suites = [same, warnOnly, differs];
  const files = suites.map(({ dir }) => `${dir}/src/index.ts`);

  const [entry] = matrix({ packages: suites, files, belowThreshold: new Set(['packages/warn-only']) }).include;

  expect(entry!.tests).toEqual(['packages/differs', 'packages/warn-only']);
  expect(entry!.changed).toEqual(['packages/differs', 'packages/same', 'packages/warn-only']);
  // Untouched packages get no coverage run, so their tests always run.
  expect(matrix({ packages: suites, files: ['pnpm-lock.yaml'] }).include[0]!.tests).toHaveLength(3);
});

it('selects a suite that reads the source of a package it does not depend on', () => {
  const real = workspacePackages({ root: fileURLToPath(new URL('../..', import.meta.url)) });
  for (const file of ['packages/core/src/primitives/logger.ts', 'packages/ui/src/index.ts', 'packages/cms/src/index.ts']) {
    expect(select({ packages: real, files: [file] }).affected).toContain('packages/http-kit');
  }
});

it.each(['scripts/lib/exports-map.mjs', 'scripts/testing/authored-examples.mjs'])(
  'selects the whole workspace for %s, which package suites import', file => {
    expect(select({ packages, files: [file] }).affected).toHaveLength(packages.length);
  });

it('discovers the real workspace, including nested and example packages', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const dirs = workspacePackages({ root }).map(({ dir }) => dir);
  expect(dirs).toEqual(expect.arrayContaining(['packages/core', 'packages/cms/forms', 'examples/minimal-host']));
  const testable = workspacePackages({ root }).filter(({ manifest }) => manifest.scripts?.test).map(({ dir }) => dir);
  expect(matrix({ packages: workspacePackages({ root }), files: null }).include.flatMap(entry => entry.packages).sort())
    .toEqual(testable);
});
