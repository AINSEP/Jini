/**
 * scripts/publish-pending.ts
 *
 * The npm step of `.github/workflows/publish.yml`: publishes every public `@jini-ai/*` package
 * whose package.json version is not on npm yet, dependency-first. Packages already at their
 * version on npm are skipped, so re-running after a partial failure is safe. A package that has
 * never been published is skipped with a warning too: it has no npm settings page yet, so no
 * trusted publisher, and this workflow cannot authenticate for it. If a pending package requires one
 * of those (a dependency or a non-optional peer), the run stops before any upload and names them all.
 * npm is asked on every run, so after they are published by hand a plain rerun continues.
 *
 * Each package is `pnpm pack`ed (which rewrites `workspace:*` to real versions), the tarball is
 * checked for a leftover `workspace:` range, `.map` files and compiled tests, and then `npm publish <tarball>
 * --access public --provenance` uploads it. Authentication is npm trusted publishing (the job's
 * GitHub OIDC token), so there is no token here; the workflow must already have built `dist/`.
 * When `GITHUB_STEP_SUMMARY` is set, the outcome per package is written to the job summary.
 *
 * Usage:
 *   tsx scripts/publish-pending.ts                        # publish (CI only)
 *   tsx scripts/publish-pending.ts --only ui,chat         # just these (short or full names)
 *   tsx scripts/publish-pending.ts --plan [--only ...]    # read-only: print what would happen
 *   tsx scripts/publish-pending.ts --dry-run --only canvas # pack and run npm preflight, no upload
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertJiniPackagePublicationAllowed, discoverJiniPackages, publishOrder, type JiniPackageEntry } from './lib/pack-jini-packages.js';
import { assertPackedExports } from './lib/packed-exports.js';
import { assertCompatiblePeerRanges, assertDistributionPeersCurrent } from './lib/peer-range-compatibility.js';
import { checkPluginReleaseConsistency } from './check-plugin-packages.js';
import { isMainModule } from './lib/is-main-module.js';
import { assertDocumentedExportRemovals } from './lib/release-export-removals.js';
import { describeErrorForLog } from '../packages/core/src/model-facing-tool-errors.js';
import type { CatalogEntry } from '../packages/plugin-catalog/scripts/generate.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

type NpmState = 'on-npm' | 'pending' | 'never-published';

type PublishedPackage = {
  readonly version: string;
  readonly exports?: unknown;
  readonly versions: string | string[];
};

function npmView<T>({ specifier, fields }: { specifier: string; fields: readonly string[] }): T | undefined {
  const result = spawnSync('npm', ['view', specifier, ...fields, '--json'], { encoding: 'utf8' });
  if (result.status === 0) return result.stdout.trim() ? JSON.parse(result.stdout) as T : undefined;
  const code = /^npm (?:error|ERR!) code ([A-Z][A-Z0-9_]+)\s*$/m.exec(result.stderr ?? '')?.[1];
  if (code === 'E404') return undefined;
  console.error(`npm view ${specifier}: ${code ?? describeErrorForLog({ err: result.error })}`);
  throw new Error('Could not read npm publication metadata');
}

/** Where `name@version` stands on npm; a 404 on the name means never published, any other failure throws. */
function npmState({ name, pkg, changesets }: { name: string; pkg: JiniPackageEntry['pkg']; changesets: readonly string[] }): NpmState {
  // npm's latest tag is not necessarily the most recently published version (for example, next).
  // A newer `next` prerelease does not define the API stable consumers install.
  const published = npmView<PublishedPackage>({ specifier: `${name}@latest`, fields: ['version', 'versions', 'exports'] });
  const versions = published?.versions ?? npmView<string | string[]>({ specifier: `${name}@next`, fields: ['versions'] });
  if (!versions) return 'never-published';
  if (published) assertDocumentedExportRemovals({ name, published: published.exports, candidate: pkg.exports, changesets });
  return pkg.version !== undefined && [versions].flat().includes(pkg.version) ? 'on-npm' : 'pending';
}

function readReleaseChangesets({ repoRoot }: { repoRoot: string }): string[] {
  const directory = join(repoRoot, '.changeset');
  return readdirSync(directory).filter(file => file.endsWith('.md')).map(file => readFileSync(join(directory, file), 'utf8'));
}

/** `--only a,b` (short or full names) narrows the run; an unknown name fails before anything is published. */
function parseOnly(argv: readonly string[], known: ReadonlySet<string>): Set<string> | null {
  const idx = argv.indexOf('--only');
  if (idx === -1 || !argv[idx + 1]?.trim()) return null;
  const names = argv[idx + 1]!.split(/[,\s]+/).filter(Boolean).map((n) => (n.startsWith('@') ? n : `@jini-ai/${n}`));
  const unknown = names.filter((n) => !known.has(n));
  if (unknown.length > 0) throw new Error(`--only: not a public @jini-ai package: ${unknown.join(', ')}`);
  return new Set(names);
}

function packAndCheck(name: string, entry: JiniPackageEntry): string {
  assertJiniPackagePublicationAllowed({ name });
  assertJiniPackagePublicationAllowed({ name: entry.pkg.name ?? name });
  const outDir = mkdtempSync(join(tmpdir(), 'jini-publish-'));
  execFileSync('pnpm', ['pack', '--pack-destination', outDir], { cwd: entry.dir, stdio: 'inherit' });
  const tarball = join(outDir, readdirSync(outDir).find((file) => file.endsWith('.tgz'))!);
  const manifest = execFileSync('tar', ['-xzOf', tarball, 'package/package.json'], { encoding: 'utf8' });
  if (manifest.includes('workspace:')) throw new Error(`${name}: packed package.json still has a workspace: range`);
  const paths = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' }).split('\n');
  assertPackedExports({ manifest: JSON.parse(manifest), packedPaths: paths });
  const maps = paths.filter((path) => path.endsWith('.map'));
  if (maps.length > 0) throw new Error(`${name}: tarball contains source maps, e.g. ${maps[0]}`);
  // tsc emits every test under src/ into dist/; each package's "files" must negate them.
  const tests = paths.filter((path) => /\/__tests__\/|\.test\.[^/]+$/.test(path));
  if (tests.length > 0) throw new Error(`${name}: tarball contains compiled tests, e.g. ${tests[0]}`);
  return tarball;
}

function writeSummary(rows: ReadonlyArray<readonly [string, string]>): void {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  const lines = ['## npm publish', '', '| Package | Result |', '| --- | --- |', ...rows.map(([pkg, result]) => `| \`${pkg}\` | ${result} |`)];
  appendFileSync(file, `${lines.join('\n')}\n`);
}

/** Pack before checking: lifecycle hooks finish before the catalog is compared with the exact
 * selected archives and skipped registry versions. No uploads occur here.
 * @returns Prepared package archives to upload without running lifecycle hooks again.
 * @throws Packing, metadata, digest and registry errors before any upload.
 * @complexity O(B + E) payload work, plus one pack per selected pending package. */
export async function preparePluginRelease(required: {
  repoRoot: string; registry: ReadonlyMap<string, JiniPackageEntry>; pending: readonly string[];
}, _optional: Record<string, never> = {}): Promise<Map<string, string>> {
  // Prepare every tarball before validation: prepack may rebuild providers or regenerate the catalog.
  // Upload these exact archives only after the complete plugin release set agrees.
  const { repoRoot, registry, pending } = required;
  const tarballs = new Map(pending.map(name => [name, packAndCheck(name, registry.get(name)!)]));
  const pendingPackages = new Map<string, string>();
  for (const name of ['@jini-ai/provider-plugins', '@jini-ai/agent-plugins']) {
    const archive = tarballs.get(name);
    if (!archive) continue;
    execFileSync('tar', ['-xzf', archive, '-C', dirname(archive)]);
    pendingPackages.set(`${name}@${registry.get(name)!.pkg.version}`, join(dirname(archive), 'package'));
  }
  const catalogArchive = tarballs.get('@jini-ai/plugin-catalog');
  const catalog = catalogArchive ? execFileSync('tar', ['-xzOf', catalogArchive, 'package/catalog.json'], { encoding: 'utf8' })
    : readFileSync(join(repoRoot, 'packages/plugin-catalog/catalog.json'), 'utf8');
  await checkPluginReleaseConsistency({ entries: JSON.parse(catalog) as CatalogEntry[], pendingPackages });
  return tarballs;
}

/** Read one registry state per selected package and retain its plan/skip outcome.
 * @returns Pending package names, the states read and rows for the final step summary.
 * @complexity O(p) registry commands and O(p) retained names/rows for p selected packages. */
function publicationStates({ registry, order, changesets }: {
  registry: ReadonlyMap<string, JiniPackageEntry>; order: readonly string[]; changesets: readonly string[];
}): { rows: Array<[string, string]>; pending: string[]; states: Map<string, NpmState> } {
  const rows: Array<[string, string]> = [];
  const pending: string[] = [];
  const states = new Map<string, NpmState>();
  for (const name of order) {
    const { pkg } = registry.get(name)!;
    const { version } = pkg;
    const state = npmState({ name, pkg, changesets });
    console.log(`${state.padEnd(15)}  ${name}@${version}`);
    states.set(name, state);
    if (state === 'pending') pending.push(name);
    if (state === 'on-npm') rows.push([`${name}@${version}`, 'skipped: already on npm']);
    if (state === 'never-published') {
      console.log(`::warning::${name}@${version} skipped: never published, so npm has no trusted publisher for it yet`);
      rows.push([`${name}@${version}`, 'skipped: never published (no trusted publisher possible yet)']);
    }
  }
  return { rows, pending, states };
}

/** What an install must fetch: dependencies and peers, except peers marked optional. */
function requiredDependencies(pkg: JiniPackageEntry['pkg']): string[] {
  const peers = (pkg['peerDependencies'] ?? {}) as Record<string, string>;
  const meta = (pkg['peerDependenciesMeta'] ?? {}) as Record<string, { optional?: boolean }>;
  return Object.keys({ ...pkg.dependencies, ...peers }).filter(name => pkg.dependencies?.[name] !== undefined || !meta[name]?.optional);
}

/** A package that requires one npm has never seen cannot be installed. Never-published packages'
 * own requirements are followed too, so one run names everything to publish by hand. `--only` can
 * leave a dependency out of the states already read; it is looked up then.
 * @returns One line per never-published package, naming the packages that need it. */
function unpublishedDependencies({ registry, pending, states, changesets }: {
  registry: ReadonlyMap<string, JiniPackageEntry>; pending: readonly string[];
  states: Map<string, NpmState>; changesets: readonly string[];
}): string[] {
  const stateOf = (name: string): NpmState => {
    const state = states.get(name) ?? npmState({ name, pkg: registry.get(name)!.pkg, changesets });
    states.set(name, state);
    return state;
  };
  const neededBy = new Map<string, string[]>();
  const dependents = [...pending];
  // The loop also visits the never-published packages appended while it runs.
  for (const name of dependents) {
    for (const dependency of requiredDependencies(registry.get(name)!.pkg)) {
      if (!registry.has(dependency) || stateOf(dependency) !== 'never-published') continue;
      const needers = neededBy.get(dependency);
      if (needers) {
        needers.push(name);
        continue;
      }
      neededBy.set(dependency, [name]);
      dependents.push(dependency);
    }
  }
  return [...neededBy].map(([dependency, needers]) => `${dependency} has never been published; needed by ${needers.join(', ')}`);
}

/** @returns Summary rows for a read-only plan, including what would stop the real run. */
function planRows({ registry, pending, blocked }: {
  registry: ReadonlyMap<string, JiniPackageEntry>; pending: readonly string[]; blocked: readonly string[];
}): Array<[string, string]> {
  for (const line of blocked) console.log(`::warning::${line}`);
  return [
    ...pending.map((name): [string, string] => [`${name}@${registry.get(name)!.pkg.version}`, 'planned: pending publication']),
    ...blocked.map((line): [string, string] => ['Release', `would stop before any upload: ${line}`]),
  ];
}

/** Execute the selected release or read-only plan and retain its step summary.
 * @throws Registry, package validation or publication failures after recording a stopped result.
 * @complexity O(p + e) package planning plus one pack/publication per pending package. */
/** A prerelease (e.g. `0.7.3-next.1`) goes to the `next` dist-tag; npm 11 refuses one without a tag, and it must never become `latest`. */
export function npmPublishArgs(required: { tarball: string; version: string }, { dryRun = false }: { dryRun?: boolean } = {}): string[] {
  const mode = dryRun ? ['--dry-run', '--ignore-scripts'] : ['--provenance'];
  const args = ['publish', required.tarball, '--access', 'public', ...mode];
  return required.version.includes('-') ? [...args, '--tag', 'next'] : args;
}

function preflight({ registry, order }: { registry: ReadonlyMap<string, JiniPackageEntry>; order: readonly string[] }): void {
  for (const name of order) {
    const entry = registry.get(name)!;
    const tarball = packAndCheck(name, entry);
    // Unlike a publish plan, preflight must exercise packages that have never been on the registry.
    execFileSync('npm', npmPublishArgs({ tarball, version: entry.pkg.version! }, { dryRun: true }), { stdio: 'inherit' });
  }
}

export async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const planOnly = argv.includes('--plan');
  const registry = discoverJiniPackages({ workspaceRoot: repoRoot });
  // Check the full public release set, including already-published and optional peer declarations.
  assertCompatiblePeerRanges({ packages: [...registry.values()].map(entry => entry.pkg) });
  assertDistributionPeersCurrent({ packages: [...registry.values()].map(entry => entry.pkg) });
  const publicNames = publishOrder({ registry, names: [...registry.keys()] }).filter(
    (name) => registry.get(name)!.pkg.private !== true,
  );
  const only = parseOnly(argv, new Set(publicNames));
  const order = only ? publicNames.filter((name) => only.has(name)) : publicNames;

  if (argv.includes('--dry-run')) {
    preflight({ registry, order });
    return;
  }

  const changesets = readReleaseChangesets({ repoRoot });
  const { rows, pending, states } = publicationStates({ registry, order, changesets });
  console.log(`\n${pending.length} of ${order.length} package(s) to publish.`);
  try {
    const blocked = unpublishedDependencies({ registry, pending, states, changesets });
    if (planOnly) {
      rows.push(...planRows({ registry, pending, blocked }));
      return;
    }
    if (blocked.length > 0) throw new Error(`Nothing was published; publish these by hand first, then run again:\n${blocked.join('\n')}`);
    const tarballs = await preparePluginRelease({ repoRoot, registry, pending });
    for (const name of pending) {
      const tarball = tarballs.get(name)!;
      execFileSync('npm', npmPublishArgs({ tarball, version: registry.get(name)!.pkg.version! }), { stdio: 'inherit' });
      rows.push([`${name}@${registry.get(name)!.pkg.version}`, 'published']);
    }
  } catch (error) {
    rows.push(['Release', 'stopped before completion; see the step log']);
    throw error;
  } finally {
    writeSummary(rows);
  }
}

/** Release diagnostics go to the CI log, not the model-facing tool error channel. */
export function formatPublishError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const heading = error.message ? `${error.name}: ${error.message}` : error.name;
  const { stack } = error;
  if (!stack) return heading;
  return stack === heading || stack.startsWith(`${heading}\n`) ? stack : `${heading}\n${stack}`;
}

if (isMainModule({ moduleUrl: import.meta.url, entryPath: process.argv[1] })) {
  main().catch(err => {
    console.error(formatPublishError(err));
    process.exitCode = 1;
  });
}
