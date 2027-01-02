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
 * A package is uploaded as soon as npm has accepted what it depends on; a failed upload holds back
 * only its dependents. npm takes minutes to show a new version, so the run waits for that once, at
 * the end, for everything it uploaded.
 * When `GITHUB_STEP_SUMMARY` is set, the outcome per package is written to the job summary.
 *
 * Usage:
 *   tsx scripts/publish-pending.ts                        # publish (CI only)
 *   tsx scripts/publish-pending.ts --only ui,chat         # just these (short or full names)
 *   tsx scripts/publish-pending.ts --plan [--only ...]    # read-only: print what would happen
 *   tsx scripts/publish-pending.ts --dry-run --only canvas # pack and run npm preflight, no upload
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { assertJiniPackagePublicationAllowed, catalogPublicationDependencies, discoverJiniPackages, publicationDependencies, publishOrder, tarballFileName, type JiniPackageEntry } from './lib/pack-jini-packages.js';
import { forEachAfterDependencies } from './lib/for-each-after-dependencies.js';
import { assertPackedExports } from './lib/packed-exports.js';
import { assertCompatiblePeerRanges, assertDistributionPeersCurrent } from './lib/peer-range-compatibility.js';
import { checkPluginReleaseConsistency } from './check-plugin-packages.js';
import { isMainModule } from './lib/is-main-module.js';
import { expandManifest } from './lib/exports-map.mjs';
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

/** A lookup npm could not answer; `code` is npm's error code, or the spawn's when npm was cut off. */
class RegistryReadError extends Error {
  constructor(readonly code: string | undefined) {
    super('Could not read npm publication metadata');
  }
}

// What may well succeed if asked again: network faults, npm's own timeouts, and busy or failing registry answers.
const temporaryRegistryCodes: ReadonlySet<string> = new Set([
  'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'EAI_FAIL', 'ENOTFOUND', 'ERR_SOCKET_TIMEOUT',
  'ECONNECTIONTIMEOUT', 'EIDLETIMEOUT', 'ERESPONSETIMEOUT', 'ETRANSFERTIMEOUT',
  'E408', 'E429', 'E500', 'E502', 'E503', 'E504',
]);

function readRegistryView({ specifier, fields, fresh }: { specifier: string; fields: readonly string[]; fresh?: boolean | undefined }) {
  const args = ['view', specifier, ...fields, '--json'];
  // Visibility must come from the registry, with a bound on each request as well as on retries.
  // The spawn timeout is that bound: npm's own fetch timeout reports FETCH_ERROR, as an unreadable answer does.
  if (fresh) args.push('--prefer-online', '--fetch-retries=0');
  return spawnSync('npm', args, fresh ? { encoding: 'utf8', timeout: 7_000 } : { encoding: 'utf8' });
}

function npmView<T>(
  { specifier, fields }: { specifier: string; fields: readonly string[] },
  { fresh }: { fresh?: boolean } = {},
): T | undefined {
  const result = readRegistryView({ specifier, fields, fresh });
  if (result.status === 0) return result.stdout.trim() ? JSON.parse(result.stdout) as T : undefined;
  const code = /^npm (?:error|ERR!) code ([A-Z][A-Z0-9_]+)\s*$/m.exec(result.stderr ?? '')?.[1];
  if (code === 'E404') return undefined;
  console.error(`npm view ${specifier}: ${code ?? describeErrorForLog({ err: result.error })}`);
  throw new RegistryReadError((result.error as NodeJS.ErrnoException | undefined)?.code ?? code);
}

/** Where `name@version` stands on npm; a 404 on the name means never published, any other failure throws. */
function npmState({ name, pkg, dir, changesets }: { name: string; changesets: readonly string[] } & JiniPackageEntry): NpmState {
  // npm's latest tag is not necessarily the most recently published version (for example, next).
  // A newer `next` prerelease does not define the API stable consumers install.
  const published = npmView<PublishedPackage>({ specifier: `${name}@latest`, fields: ['version', 'versions', 'exports'] });
  const versions = published?.versions ?? npmView<string | string[]>({ specifier: `${name}@next`, fields: ['versions'] });
  if (!versions) return 'never-published';
  if (published) assertDocumentedExportRemovals({ name, published: published.exports, candidate: pkg.exports, expanded: expandManifest(pkg, dir).exports, changesets });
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

type PackedReleaseManifest = JiniPackageEntry['pkg'] & {
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};

function archiveManifest(tarball: string): string {
  return execFileSync('tar', ['-xzOf', tarball, 'package/package.json'], { encoding: 'utf8' });
}

function checkPublishArchive(tarball: string, name: string, version: string | undefined): void {
  const raw = archiveManifest(tarball);
  if (raw.includes('workspace:')) throw new Error(`${name}: packed package.json still has a workspace: range`);
  const manifest = JSON.parse(raw) as PackedReleaseManifest;
  if (manifest.name !== name || manifest.version !== version) {
    throw new Error(`${name}@${version}: archive identity differs from the release plan`);
  }
  const paths = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' }).split('\n');
  assertPackedExports({ manifest, packedPaths: paths });
  const maps = paths.filter((path) => path.endsWith('.map'));
  if (maps.length > 0) throw new Error(`${name}: tarball contains source maps, e.g. ${maps[0]}`);
  // tsrs emits every test under src/ into dist/; each package's "files" must negate them.
  const tests = paths.filter((path) => /\/__tests__\/|\.test\.[^/]+$/.test(path));
  if (tests.length > 0) throw new Error(`${name}: tarball contains compiled tests, e.g. ${tests[0]}`);
}

function packAndCheck(name: string, entry: JiniPackageEntry, prepared?: string): string {
  assertJiniPackagePublicationAllowed({ name });
  assertJiniPackagePublicationAllowed({ name: entry.pkg.name ?? name });
  const outDir = mkdtempSync(join(tmpdir(), 'jini-publish-'));
  try {
    if (prepared !== undefined) {
      // Keep each distribution's extracted manifest and payload in a separate directory.
      const file = tarballFileName({ name, version: entry.pkg.version! });
      const source = join(prepared, file);
      if (!existsSync(source)) throw new Error(`${name}@${entry.pkg.version}: release archive was not staged for upload`);
      copyFileSync(source, join(outDir, file));
    } else {
      execFileSync('pnpm', ['pack', '--pack-destination', outDir], { cwd: entry.dir, stdio: 'inherit' });
    }
    const file = readdirSync(outDir).find((file) => file.endsWith('.tgz'));
    if (!file) throw new Error(`${name}: missing packed archive`);
    const tarball = join(outDir, file);
    checkPublishArchive(tarball, name, entry.pkg.version);
    return tarball;
  } catch (error) {
    rmSync(outDir, { recursive: true, force: true });
    throw error;
  }
}

function writeSummary(rows: ReadonlyArray<readonly [string, string]>): void {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  const lines = ['## npm publish', '', '| Package | Result |', '| --- | --- |', ...rows.map(([pkg, result]) => `| \`${pkg}\` | ${result} |`)];
  lines.push(
    '',
    'Package versions in this table are from the release workspace. Skipped packages keep their registry versions.',
    'Upgrade each `@jini-ai/*` package to its own npm `latest` version and keep one resolved copy of each package in your lockfile.',
  );
  appendFileSync(file, `${lines.join('\n')}\n`);
}

/** Pack before checking: lifecycle hooks finish before the catalog is compared with the exact
 * selected archives and skipped registry versions. No uploads occur here.
 * @returns Prepared package archives to upload without running lifecycle hooks again.
 * @throws Packing, metadata, digest and registry errors before any upload.
 * @complexity O(B + E) payload work, plus one pack per selected pending package. */
export async function preparePluginRelease(required: {
  repoRoot: string; registry: ReadonlyMap<string, JiniPackageEntry>; pending: readonly string[];
}, { prepared }: { prepared?: string } = {}): Promise<Map<string, string>> {
  // Prepare every tarball before validation: prepack may rebuild providers or regenerate the catalog.
  // Upload these exact archives only after the complete plugin release set agrees.
  const { repoRoot, registry, pending } = required;
  const tarballs = new Map(pending.map(name => [name, packAndCheck(name, registry.get(name)!, prepared)]));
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
function publicationStates({ registry, order, changesets, rows }: {
  rows: Array<[string, string]>;
  registry: ReadonlyMap<string, JiniPackageEntry>; order: readonly string[]; changesets: readonly string[];
}): { rows: Array<[string, string]>; pending: string[]; states: Map<string, NpmState> } {
  const pending: string[] = [];
  const states = new Map<string, NpmState>();
  for (const name of order) {
    const { pkg, dir } = registry.get(name)!;
    const { version } = pkg;
    const state = npmState({ name, pkg, dir, changesets });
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
    const state = states.get(name) ?? npmState({ name, ...registry.get(name)!, changesets });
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

type Registry = ReadonlyMap<string, JiniPackageEntry>;

/** The selected packages each selected package must follow.
 * Keep dependency barriers even across a filtered or already published intermediate package. */
export function uploadDependencies(registry: Registry, pending: readonly string[]): Map<string, string[]> {
  const selected = new Set(pending);
  const reached = new Map<string, string[]>();
  const reach = (name: string): string[] => {
    const known = reached.get(name);
    if (known) return known;
    const found = [...new Set(publicationDependencies(registry, name)
      .flatMap(dependency => (selected.has(dependency) ? [dependency] : reach(dependency))))];
    reached.set(name, found);
    return found;
  };
  return new Map(pending.map(name => [name, reach(name)]));
}

type Requirement = { name: string; range: string; pending: boolean };

function requiredPackedRange(pkg: PackedReleaseManifest, name: string): string | undefined {
  // npm lets an optional dependency override a dependency of the same name.
  if (pkg.optionalDependencies?.[name] !== undefined) return undefined;
  return pkg.dependencies?.[name] ?? (pkg.peerDependenciesMeta?.[name]?.optional ? undefined : pkg.peerDependencies?.[name]);
}

function registryWithPackedManifests(registry: Registry, tarballs: ReadonlyMap<string, string>): Registry {
  const packed = new Map(registry);
  // Hooks may change dependency declarations and pnpm converts workspace protocols when it packs.
  for (const [name, archive] of tarballs) {
    packed.set(name, { ...registry.get(name)!, pkg: JSON.parse(archiveManifest(archive)) as PackedReleaseManifest });
  }
  return packed;
}

function packageRequirements(registry: Registry, tarballs: ReadonlyMap<string, string>, name: string): Requirement[] {
  const pkg: PackedReleaseManifest = registry.get(name)!.pkg;
  const catalogDependencies = catalogPublicationDependencies(name);
  return publicationDependencies(registry, name).flatMap(dep => {
    const pending = tarballs.has(dep);
    const range = pending || catalogDependencies.includes(dep) ? registry.get(dep)!.pkg.version : requiredPackedRange(pkg, dep);
    return range === undefined ? [] : [{ name: dep, range, pending }];
  });
}

// npm can take several minutes to show a version it has just accepted.
// It has taken more than 10, which reported a successful publish as failed. The publish job sets no
// timeout of its own, so it keeps the runner default of six hours.
const publishedWaitMs = 30 * 60_000;
// Before any upload there is nothing of ours to wait for; this only rides out a brief registry lag.
const excludedWaitMs = 31_000;
const longestPauseMs = 30_000;

type Missing<T> = { item: T; registryError: string | undefined };

/** Checks every missing item in each round under one deadline, so no package waits for another's turn.
 * A temporary registry error counts as not visible yet for that item in that round.
 * @returns The items still missing when time runs out, with the code if the last lookup of one failed.
 * @throws At once on any other lookup failure. */
async function waitForRegistry<T>(items: readonly T[], isVisible: (item: T) => boolean, timeoutMs: number): Promise<Missing<T>[]> {
  const deadline = Date.now() + timeoutMs;
  let missing: Missing<T>[] = items.map(item => ({ item, registryError: undefined }));
  for (let pause = 1_000; ; pause = Math.min(pause * 2, longestPauseMs)) {
    missing = missing.flatMap(({ item }) => {
      try {
        return isVisible(item) ? [] : [{ item, registryError: undefined }];
      } catch (error) {
        if (!(error instanceof RegistryReadError) || !temporaryRegistryCodes.has(error.code ?? '')) throw error;
        return [{ item, registryError: error.code }];
      }
    });
    const remaining = deadline - Date.now();
    if (missing.length === 0 || remaining <= 0) return missing;
    await delay(Math.min(pause, remaining));
  }
}

function missingName(specifier: string, registryError: string | undefined): string {
  return registryError === undefined ? specifier : `${specifier} (last registry error: ${registryError})`;
}

function notShownAfterPublish(specifiers: readonly string[]): Error {
  return new Error(`npm did not confirm ${specifiers.join(', ')} after ${publishedWaitMs / 60_000} minutes. `
    + 'The publish itself went through, so a rerun is safe: versions already on npm are skipped.');
}

async function requireExcludedVersions(requirements: readonly Requirement[]): Promise<void> {
  const unique = [...new Map(requirements.map(requirement => [`${requirement.name}@${requirement.range}`, requirement.range]))];
  for (const [specifier, range] of unique) {
    if (!semver.validRange(range)) throw new Error(`${specifier}: invalid packed dependency range`);
  }
  const missing = await waitForRegistry(unique, ([specifier, range]) => {
    const versions = npmView<string | string[]>({ specifier, fields: ['version'] }, { fresh: true });
    return [versions].flat().some(version => typeof version === 'string' && semver.satisfies(version, range));
  }, excludedWaitMs);
  if (missing.length === 0) return;
  const specifiers = missing.map(({ item: [specifier], registryError }) => missingName(specifier, registryError));
  throw new Error(`${specifiers.join(', ')}: required publication is not visible in the registry; nothing was uploaded`);
}

// How npm words each refusal that means it already has this version. An error without a code is read as an E403.
// After accepting an upload npm processes it for some time, and refuses a second one as "staged" until then.
const duplicateRefusals: ReadonlyMap<string, RegExp> = new Map([
  ['E403', /\b(?:cannot publish over the previously published versions:|cannot publish over existing version\b)/i],
  ['E409', /\bcannot publish over previously staged version\b/i],
]);

function isDuplicatePublish(output: string): boolean {
  try {
    const error = (JSON.parse(output) as { error?: { code?: string; summary?: string } } | null)?.error;
    if (error?.code === 'EPUBLISHCONFLICT') return true;
    if (!error?.summary) return false;
    return duplicateRefusals.get(error.code ?? 'E403')?.test(error.summary) ?? false;
  } catch { return false; }
}

type Upload = { name: string; version: string; tarball: string };

function upload(name: string, version: string, tarball: string): Promise<'published' | 'duplicate'> {
  return new Promise((resolve, reject) => {
    const child = spawn('npm', [...npmPublishArgs({ tarball, version }), '--json'], { stdio: ['inherit', 'pipe', 'inherit'] });
    let output = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) resolve('published');
      else if (isDuplicatePublish(output)) {
        // npm refused these as already published; accept each only if npm holds this exact archive.
        resolve('duplicate');
      }
      else reject(new Error(`${name}@${version}: npm publish failed (${signal ?? code})`));
    });
  });
}

/** A failed upload can still become visible. Check before retrying the same archive once. */
async function retryFailedPublish(
  attempt: () => Promise<'published' | 'duplicate'>,
  isVersionVisible: () => boolean,
): Promise<'published' | 'duplicate'> {
  try {
    return await attempt();
  } catch {
    if (isVersionVisible()) return 'duplicate';
    return attempt();
  }
}

/** An upload npm accepted, or refused because it already has that version. */
type Accepted = Upload & { result: 'published' | 'duplicate' };

/** @returns Whether npm shows the version yet.
 * @throws If npm holds a different archive for a version it refused as a duplicate. */
function isConfirmed({ name, version, tarball, result }: Accepted): boolean {
  const specifier = `${name}@${version}`;
  if (result === 'published') return npmView<string>({ specifier, fields: ['version'] }, { fresh: true }) === version;
  const published = npmView<{ version?: string; 'dist.integrity'?: string }>(
    { specifier, fields: ['version', 'dist.integrity'] }, { fresh: true },
  );
  if (published === undefined) return false;
  const integrity = `sha512-${createHash('sha512').update(readFileSync(tarball)).digest('base64')}`;
  if (published.version !== version || published['dist.integrity'] !== integrity) {
    throw new DuplicateMismatchError(`${specifier}: duplicate publication does not match the release archive`);
  }
  return true;
}

class DuplicateMismatchError extends Error {}

/** One wait for everything this run uploaded, under one shared deadline. Accepts an existing version
 * only if npm holds this exact archive.
 * @returns One line per problem; each upload's outcome is added to `rows`. */
async function confirmUploads(accepted: readonly Accepted[], rows: Array<[string, string]>): Promise<string[]> {
  const problems: string[] = [];
  const settled = new Set<Accepted>();
  const settle = (item: Accepted, outcome: string) => {
    settled.add(item);
    rows.push([`${item.name}@${item.version}`, outcome]);
  };
  let hidden: string[] = [];
  try {
    const missing = await waitForRegistry(accepted, item => {
      try {
        if (!isConfirmed(item)) return false;
        settle(item, item.result === 'published' ? 'published' : 'skipped: matching version already on npm');
      } catch (error) {
        if (!(error instanceof DuplicateMismatchError)) throw error;
        problems.push(error.message);
        settle(item, 'failed: npm holds a different archive for this version');
      }
      return true;
    }, publishedWaitMs);
    hidden = missing.map(({ item, registryError }) => missingName(`${item.name}@${item.version}`, registryError));
  } catch (error) {
    problems.push(`Could not confirm the uploads: ${(error as Error).message}`);
  }
  if (hidden.length > 0) problems.push(notShownAfterPublish(hidden).message);
  for (const item of accepted) {
    if (!settled.has(item)) settle(item, 'not confirmed: npm accepted it but does not show it yet');
  }
  return problems;
}

async function uploadRelease(workspace: Registry, tarballs: ReadonlyMap<string, string>, rows: Array<[string, string]>) {
  const registry = registryWithPackedManifests(workspace, tarballs);
  const names = [...tarballs.keys()];
  // Resolve excluded dependencies before any upload can leave a partial release.
  await requireExcludedVersions(names.flatMap(name => packageRequirements(registry, tarballs, name))
    .filter(requirement => !requirement.pending));
  const specifier = (name: string) => `${name}@${registry.get(name)!.pkg.version}`;
  const accepted: Accepted[] = [];
  const items = publishOrder({ registry, names }).filter(name => tarballs.has(name));
  const { failures, held } = await forEachAfterDependencies(
    { items, dependencies: uploadDependencies(registry, names), limit: 4 },
    async name => {
      const version = registry.get(name)!.pkg.version!;
      const tarball = tarballs.get(name)!;
      const result = await retryFailedPublish(
        () => upload(name, version, tarball),
        () => npmView<string>({ specifier: specifier(name), fields: ['version'] }, { fresh: true }) === version,
      );
      accepted.push({ name, version, tarball, result });
    },
  );
  const problems: string[] = [];
  for (const [name, error] of failures) {
    const { message } = error as Error;
    problems.push(message.startsWith(specifier(name)) ? message : `${specifier(name)}: ${message}`);
    rows.push([specifier(name), 'failed: upload']);
  }
  for (const [name, needed] of held) {
    const reason = `needs ${needed.map(specifier).join(', ')}, which was not uploaded`;
    problems.push(`${specifier(name)}: held back, ${reason}`);
    rows.push([specifier(name), `held back: ${reason}`]);
  }
  problems.push(...await confirmUploads(accepted, rows));
  if (problems.length > 0) throw new Error(problems.join('\n'));
}

function stagePackages(registry: Registry, pending: readonly string[], destination: string) {
  // Hooks may regenerate the catalog or providers. Keep their dependency-first order.
  const failures: unknown[] = [];
  for (const name of pending) {
    try {
      const entry = registry.get(name)!;
      const file = tarballFileName({ name, version: entry.pkg.version! });
      const archive = packAndCheck(name, entry);
      try { copyFileSync(archive, join(destination, file)); }
      finally { rmSync(dirname(archive), { recursive: true, force: true }); }
    } catch (error) {
      failures.push(error);
      console.error(name, describeErrorForLog({ err: error }));
    }
  }
  return failures;
}

function stageCheckOnlyPackages(registry: Registry, pending: readonly string[], destination: string): void {
  const uploadable = new Set(pending);
  const directories = [...registry].filter(([name, entry]) => entry.pkg.private !== true && !uploadable.has(name))
    .map(([, entry]) => entry.dir);
  if (directories.length === 0) return;
  const checkOnly = join(destination, 'check-only');
  mkdirSync(checkOnly);
  const cache = mkdtempSync(join(tmpdir(), 'jini-pack-cache-'));
  // Preserve coverage of filtered and already published packages without running their prepack hooks.
  try {
    const failures: unknown[] = [];
    for (const directory of directories) {
      try {
        execFileSync('npm', ['pack', '--offline', '--ignore-scripts', '--cache', cache, '--pack-destination', checkOnly, directory],
          { stdio: 'inherit' });
      } catch (error) {
        failures.push(error);
        console.error(directory, describeErrorForLog({ err: error }));
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Could not stage every check-only archive');
  } finally { rmSync(cache, { recursive: true, force: true }); }
}

function stageRelease(registry: Registry, pending: readonly string[], argv: readonly string[]): void {
  const directory = stageDirectory();
  const failures = stagePackages(registry, pending, directory);
  if (argv.includes('--stage-checks')) {
    try { stageCheckOnlyPackages(registry, pending, directory); }
    catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Could not stage every release archive');
}

function stageDirectory(): string {
  const directory = process.env.RELEASE_ARCHIVES;
  if (!directory) throw new Error('Missing release archive directory');
  return directory;
}

function workflowSelection(): string[] {
  const { GITHUB_REF_TYPE, GITHUB_REF_NAME, PACKAGES } = process.env;
  if (GITHUB_REF_TYPE === 'tag' && GITHUB_REF_NAME?.includes('.only.')) {
    const names = GITHUB_REF_NAME.slice(GITHUB_REF_NAME.indexOf('.only.') + '.only.'.length);
    return ['--only', names.replaceAll('.', ',')];
  }
  return ['--only', PACKAGES ?? ''];
}

function selectedPackages(registry: Registry, argv: string[]) {
  const staged = argv.includes('--stage') || argv.includes('--from-stage');
  const publicNames = publishOrder({ registry, names: [...registry.keys()] }).filter(
    (name) => registry.get(name)!.pkg.private !== true,
  );
  const only = parseOnly(staged ? workflowSelection() : argv, new Set(publicNames));
  const order = only ? publicNames.filter((name) => only.has(name)) : publicNames;
  const excluded = only ? publicNames.filter((name) => !only.has(name)) : [];
  return { order, excluded };
}

function recordUnconfirmedPackages({ registry, pending, rows }: {
  registry: Registry; pending: readonly string[]; rows: Array<[string, string]>;
}): void {
  const reported = new Set(rows.map(([specifier]) => specifier));
  for (const name of pending) {
    const specifier = `${name}@${registry.get(name)!.pkg.version}`;
    if (!reported.has(specifier)) rows.push([specifier, 'unconfirmed: release stopped before recording an outcome']);
  }
}

/** Execute the selected release or read-only plan and retain its step summary.
 * @throws Registry, package validation or publication failures after recording a stopped result.
 * @complexity O(p + e) package planning plus one pack/publication per pending package.
 * Registry versions are re-read on every attempt, including retries that reuse the checked archives. */
export async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const planOnly = argv.includes('--plan');
  const registry = discoverJiniPackages({ workspaceRoot: repoRoot });
  const { order, excluded } = selectedPackages(registry, argv);
  const dryRun = argv.includes('--dry-run');
  const rows: Array<[string, string]> = [];
  for (const name of excluded) rows.push([`${name}@${registry.get(name)!.pkg.version}`, 'skipped: outside the release selection']);
  try {
    // Check the full public release set, including already-published and optional peer declarations.
    const packages = [...registry.values()].map(entry => entry.pkg);
    assertCompatiblePeerRanges({ packages });
    assertDistributionPeersCurrent({ packages });
    if (dryRun) return preflight({ registry, order });

    const changesets = readReleaseChangesets({ repoRoot });
    const { rows: publicationRows, pending, states } = publicationStates({ registry, order, changesets, rows });
    console.log(`\n${pending.length} of ${order.length} package(s) to publish.`);
    const blocked = unpublishedDependencies({ registry, pending, states, changesets });
    if (planOnly) {
      publicationRows.push(...planRows({ registry, pending, blocked }));
      return;
    }
    if (blocked.length > 0) throw new Error(`Nothing was published; publish these by hand first, then run again:\n${blocked.join('\n')}`);
    if (argv.includes('--stage')) return stageRelease(registry, pending, argv);
    const options = argv.includes('--from-stage') ? { prepared: stageDirectory() } : {};
    const tarballs = await preparePluginRelease({ repoRoot, registry, pending }, options);
    await uploadRelease(registry, tarballs, publicationRows);
  } catch (error) {
    recordUnconfirmedPackages({ registry, pending: order, rows });
    rows.push(['Release', 'stopped before completion; see the step log']);
    throw error;
  } finally {
    if (!dryRun) writeSummary(rows);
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
