/**
 * Chooses what a pull request must test: every workspace package the change touches, plus every
 * package that depends on one of them, directly or transitively. Prints the GitHub Actions matrix.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** A change to one of these can alter any package's test run, so it selects the whole workspace. */
const workspaceWide = [
  /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|vitest[^/]*\.config\.[cm]?[jt]s|tsconfig[^/]*\.json)$/,
  /^\.github\/(workflows\/(ci|workspace-build)\.yml|actions\/(restore-build|save-build|restore-or-build)\/)/,
  /^scripts\/ci-affected\.mjs$/,
  // Helpers that package suites import.
  /^scripts\/(lib\/(exports-map|npm-pack-json)\.|testing\/)/,
];

/** Suites that read the source of packages they do not depend on. */
const sourceReaders = {
  'packages/http-kit': ['agent-runtime', 'chat', 'cms', 'core', 'daemon', 'db', 'mcp', 'plugins', 'server', 'ui']
    .map(name => `packages/${name}`),
};

/** Suites slow enough to get a runner of their own; the rest share runners in small groups. */
const solo = new Set(['packages/admin', 'packages/chat', 'packages/cms', 'packages/core', 'packages/daemon', 'packages/ui']);
const groupSize = 6;

function manifest(root, dir) {
  return JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
}

/** Mirrors the globs in pnpm-workspace.yaml. */
export function workspacePackages({ root }) {
  const children = parent => readdirSync(join(root, parent), { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => `${parent}/${entry.name}`);
  return [...children('packages'), 'packages/cms/forms', ...children('examples')]
    .filter(dir => existsSync(join(root, dir, 'package.json')))
    .sort()
    .map(dir => ({ dir, manifest: manifest(root, dir) }));
}

/** The longest matching directory owns a file, so a nested package does not also select its parent. */
function owner(file, packages) {
  return packages.filter(({ dir }) => file.startsWith(`${dir}/`))
    .sort((a, b) => b.dir.length - a.dir.length)[0]?.dir;
}

function dependencyNames({ dependencies, devDependencies, peerDependencies, optionalDependencies }) {
  return Object.keys({ ...dependencies, ...devDependencies, ...peerDependencies, ...optionalDependencies });
}

/** `files === null` means the base is unknown: everything is tested and nothing counts as changed. */
export function select({ packages, files }) {
  const everything = files === null || files.some(file => workspaceWide.some(pattern => pattern.test(file)));
  const changed = new Set((files ?? []).map(file => owner(file, packages)).filter(Boolean));
  const affected = new Set(everything ? packages.map(({ dir }) => dir) : changed);
  const names = new Map(packages.map(({ dir, manifest }) => [dir, manifest.name]));
  let grew = true;
  while (grew) {
    grew = false;
    const wanted = new Set([...affected].map(dir => names.get(dir)));
    for (const { dir, manifest } of packages) {
      if (affected.has(dir) || !dependencyNames(manifest).some(name => wanted.has(name))) continue;
      affected.add(dir);
      grew = true;
    }
  }
  // Added last: reading a source tree does not make the reader's own dependents affected.
  for (const [reader, read] of Object.entries(sourceReaders)) {
    if (names.has(reader) && read.some(dir => changed.has(dir))) affected.add(reader);
  }
  return { affected: [...affected].sort(), changed: [...changed].sort() };
}

/** True when a failing coverage run fails the job and runs exactly what `test` runs. */
function coverageRunsTests({ dir, manifest }, belowThreshold) {
  const { test, 'test:coverage': coverage } = manifest.scripts ?? {};
  return coverage === `${test} --coverage` && !belowThreshold.has(dir);
}

/**
 * Always returns at least one entry: an empty matrix would show as a skipped job, which the merge
 * candidate check treats as a failure.
 */
export function matrix({ packages, files, belowThreshold = new Set() }) {
  const { affected, changed } = select({ packages, files });
  const testable = new Set(packages.filter(({ manifest }) => manifest.scripts?.test).map(({ dir }) => dir));
  const selected = affected.filter(dir => testable.has(dir));
  const covered = new Set(packages.filter(entry => changed.includes(entry.dir) && coverageRunsTests(entry, belowThreshold))
    .map(({ dir }) => dir));
  const groups = selected.filter(dir => solo.has(dir)).map(dir => [dir]);
  const shared = selected.filter(dir => !solo.has(dir));
  for (let start = 0; start < shared.length; start += groupSize) groups.push(shared.slice(start, start + groupSize));
  if (!groups.length) groups.push([]);
  return {
    include: groups.map((dirs, index) => ({
      id: `${index + 1}-of-${groups.length}`,
      packages: dirs,
      tests: dirs.filter(dir => !covered.has(dir)),
      changed: dirs.filter(dir => changed.includes(dir)),
    })),
  };
}

function changedFiles({ root, base }) {
  if (!base || /^0+$/.test(base)) return null;
  return execFileSync('git', ['diff', '--name-only', '--no-renames', `${base}...HEAD`], { cwd: root, encoding: 'utf8' })
    .split('\n').filter(Boolean);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const files = changedFiles({ root, base: process.env.BASE_SHA });
  const belowThreshold = new Set(JSON.parse(readFileSync(join(root, 'scripts/coverage-below-threshold.json'), 'utf8')).packages);
  process.stdout.write(`matrix=${JSON.stringify(matrix({ packages: workspacePackages({ root }), files, belowThreshold }))}\n`);
}
