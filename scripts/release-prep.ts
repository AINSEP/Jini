/**
 * Prepare a release: bump the lockstep packages, fold changesets into changelogs, advance changed
 * agent plugins, rebuild the bundles and catalogs, then verify. It never commits, tags or publishes.
 *
 * Run on a cloud runner after `pnpm install`: the rebuild compiles the workspace.
 *
 * `--trial` is for a pull request's trial install, in a throwaway checkout: it bumps only the versions
 * to the next patch and rebuilds, so ranges that only break on a release break there. A checkout
 * already carrying an unpublished version is left as it is.
 *
 * Usage:
 *   node --import tsx scripts/release-prep.ts <new version> [--dry-run]
 *   node --import tsx scripts/release-prep.ts --trial
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TABLE_FILE, writeCapabilityTable } from './generate-capability-table.js';
import { agentPluginPackages, AGENT_PLUGINS_ROOT, changesAgentPluginPayload } from './lib/agent-plugin-packages.js';
import { screenKitRequirements } from '../packages/admin/src/core/screen-kit-manifest.js';
import { describeScreenKitChanges, parseScreenKitManifest } from './lib/screen-kit-release.js';
import { isMainModule } from './lib/is-main-module.js';
import { discoverJiniPackages } from './lib/pack-jini-packages.js';
import {
  assertNextVersion, bumpLockfile, bumpManifest, bumpPluginVersion, changedPluginIds, driftedPluginIds, entriesByPackage,
  foldChangelog, parseChangeset, parseManifest, planPluginBumps, selectLockstep, splitChangesets, trialVersion, verifyRelease,
  type CatalogRecord, type Changeset, type Manifest, type PluginState,
} from './lib/release-prep-plan.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LOCKFILE = 'pnpm-lock.yaml';
const PLUGIN_CATALOG = 'packages/plugin-catalog/catalog.json';
const PROVIDER_CATALOG = 'packages/provider-plugins/catalog.json';
/** Its version is the release version. */
const VERSION_SOURCE = 'packages/core/package.json';
const ADMIN_PACKAGE = '@jini-ai/admin';
const SCREEN_KIT_MANIFEST = 'packages/admin/src/core/screen-kit-manifest.ts';

/** Order matters: the builds embed the new plugin versions (the Spreadsheets server bundle among
 * them), and the plugin catalog hashes what they wrote. The provider build also writes its catalog. */
const REBUILD: readonly (readonly string[])[] = [
  ['-r', '--no-bail', '--filter', '@jini-ai/provider-plugins...', '--filter', '@jini-ai/agent-plugins...', 'run', 'build'],
  ['--filter', '@jini-ai/plugin-catalog', 'run', 'generate'],
];

interface FileEdit { path: string; content: string | null; reason: string }

interface Plan {
  current: string;
  next: string;
  /** Commit whose tree is the previous release, for plugin contents and versions. */
  releaseBase: string;
  lockstep: Set<string>;
  others: { name: string; version: string }[];
  manifests: string[];
  folded: Changeset[];
  manual: Changeset[];
  stale: number;
  hostSteps: string[];
  bumps: { id: string; from: string; to: string }[];
  edits: FileEdit[];
}

const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const lines = (text: string): string[] => text.split('\n').filter(Boolean);
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');
const readJson = <T>(path: string): T => JSON.parse(read(path)) as T;
const show = (ref: string, path: string): string | undefined =>
  lines(git('ls-tree', '--name-only', ref, '--', path)).length ? git('show', `${ref}:${path}`) : undefined;

/** The commit that first wrote `version` into `path`. */
function introducedBy(path: string, version: string): string {
  const commit = lines(git('log', '--reverse', '--format=%H', `-S"version": "${version}"`, '--', path))[0];
  if (!commit) throw new Error(`No commit introduces ${version} in ${path}. A release needs the full git history, not a shallow clone.`);
  return commit;
}

function workspaceManifests(): Manifest[] {
  return [...discoverJiniPackages({ workspaceRoot: repoRoot }).values()].map(({ dir }) => {
    const path = relative(repoRoot, join(dir, 'package.json'));
    return { path, text: read(path) };
  });
}

/** Pending changesets are those added since the outgoing version was set. Older files that were never
 * folded are left alone and only counted. */
function pendingChangesets(bumpCommit: string): { pending: Changeset[]; stale: number } {
  const before = new Set(lines(git('ls-tree', '--name-only', bumpCommit, '.changeset/')));
  const parsed = lines(git('ls-files', '.changeset/*.md'))
    .filter(file => existsSync(join(repoRoot, file)))
    .map(file => parseChangeset({ file, text: read(file) }))
    .filter(item => item !== null);
  const pending = parsed.filter(item => !before.has(item.file));
  return { pending, stale: parsed.length - pending.length };
}

function pluginStates(releaseBase: string, changed: ReadonlySet<string>): PluginState[] {
  return agentPluginPackages.map(row => {
    const path = `${row.sourceDir}/plugin.json`;
    const released = show(releaseBase, path);
    return {
      id: row.name, changed: changed.has(row.name), version: readJson<{ version: string }>(path).version,
      baseVersion: released === undefined ? undefined : (JSON.parse(released) as { version: string }).version,
    };
  });
}

function sourceChangedPlugins(releaseBase: string): Set<string> {
  return changedPluginIds({
    changedFiles: lines(git('diff', '--name-only', releaseBase, '--', AGENT_PLUGINS_ROOT)),
    root: AGENT_PLUGINS_ROOT, ids: agentPluginPackages.map(row => row.name), isPublished: changesAgentPluginPayload,
  });
}

function pluginEdits(bumps: Plan['bumps']): FileEdit[] {
  return bumps.flatMap(({ id, from, to }) => lines(git('ls-files', `${AGENT_PLUGINS_ROOT}/${id}`)).flatMap(path => {
    const text = read(path);
    const content = bumpPluginVersion({ text, from, to });
    return content === text ? [] : [{ path, content, reason: `plugin ${id} ${from} -> ${to}` }];
  }));
}

function packageNotes({ current, next, lockstep, others }: Pick<Plan, 'current' | 'next' | 'lockstep' | 'others'>): string[] {
  if (others.length === 0 || lockstep.size === 0) return [];
  const moved = [...lockstep].sort().join(', ');
  const stayed = others.map(({ name, version }) => `${name}@${version}`).sort().join(', ');
  return [`- Moved from ${current} to ${next} because they share the release version: ${moved}.\n` +
    `  Stayed on an independent version because they were outside the ${current} release group: ${stayed}.`];
}

function changelogEdits({ changesets, version, directories, hostSteps, notes }: {
  notes: readonly string[];
  changesets: readonly Changeset[]; version: string; directories: ReadonlyMap<string, string>; hostSteps: readonly string[];
}): FileEdit[] {
  const grouped = entriesByPackage(changesets);
  const core = '@jini-ai/core';
  if (notes.length && directories.has(core)) grouped.set(core, [...(grouped.get(core) ?? []), ...notes]);
  // A host kit change can need release notes even when the package has no pending changeset.
  if (hostSteps.length > 0 && directories.has(ADMIN_PACKAGE)) {
    grouped.set(ADMIN_PACKAGE, [...(grouped.get(ADMIN_PACKAGE) ?? []), ...hostSteps.map(step => `- ${step}`)]);
  }
  return [...grouped].flatMap(([name, entries]) => {
    const path = `${directories.get(name)}/CHANGELOG.md`;
    const text = existsSync(join(repoRoot, path)) ? read(path) : '# Changelog\n';
    const content = foldChangelog({ text, version, entries });
    return content === text ? [] : [{ path, content, reason: 'changelog' }];
  });
}

function bumpEdits(lockstep: readonly Manifest[], bump: { current: string; next: string; lockstep: Set<string> }): FileEdit[] {
  const manifests = lockstep.map(manifest => ({ path: manifest.path, content: bumpManifest(manifest, bump), reason: 'version and ranges' }));
  const lockfile = read(LOCKFILE);
  const content = bumpLockfile(lockfile, bump);
  return content === lockfile ? manifests : [...manifests, { path: LOCKFILE, content, reason: 'specifiers' }];
}

function buildPlan(next: string): Plan {
  const current = readJson<{ version: string }>(VERSION_SOURCE).version;
  assertNextVersion({ current, next });
  const manifests = workspaceManifests();
  const { lockstep: members, others } = selectLockstep({ manifests, current });
  const directories = new Map(members.map(item => [parseManifest(item).name!, dirname(item.path)]));
  const lockstep = new Set(directories.keys());
  const { pending, stale } = pendingChangesets(introducedBy(VERSION_SOURCE, current));
  const { foldable, manual } = splitChangesets({ changesets: pending, lockstep });
  // The provider catalog's version changes only when a release is prepared.
  const releaseBase = introducedBy(PROVIDER_CATALOG, current);
  const bumps = planPluginBumps(pluginStates(releaseBase, sourceChangedPlugins(releaseBase)));
  const previousKit = parseScreenKitManifest(show(releaseBase, SCREEN_KIT_MANIFEST));
  const hostSteps = describeScreenKitChanges(previousKit, screenKitRequirements);
  const notes = packageNotes({ current, next, lockstep, others });
  const edits = [
    ...bumpEdits(members, { current, next, lockstep }),
    ...changelogEdits({ changesets: foldable, version: next, directories, hostSteps, notes }),
    ...foldable.map(item => ({ path: item.file, content: null, reason: 'folded' })),
    ...pluginEdits(bumps),
  ];
  return { current, next, releaseBase, lockstep, others, manifests: manifests.map(item => item.path),
    folded: foldable, manual, stale, hostSteps, bumps, edits };
}

function printPlan(plan: Plan): void {
  console.log(`Release ${plan.current} -> ${plan.next} (previous release at ${plan.releaseBase.slice(0, 10)})`);
  console.log(`Lockstep packages: ${plan.lockstep.size}`);
  console.log(`Left on their own version: ${plan.others.map(item => `${item.name}@${item.version}`).join(', ') || 'none'}`);
  console.log(`Changesets to fold: ${plan.folded.length}; older unfolded files left alone: ${plan.stale}`);
  for (const item of plan.manual) console.log(`MANUAL: ${item.file} names a package outside the lockstep set`);
  console.log(`\nFiles to change (${plan.edits.length}):`);
  for (const edit of plan.edits) console.log(`  ${edit.content === null ? 'delete' : 'edit  '} ${edit.path}  (${edit.reason})`);
  for (const instruction of plan.hostSteps) console.log(instruction);
  console.log('\nThen rebuild, which regenerates:');
  console.log(`  ${PLUGIN_CATALOG}\n  ${PROVIDER_CATALOG}`);
  console.log(`  ${TABLE_FILE} (rows not yet released get ${plan.next})`);
  for (const args of REBUILD) console.log(`  $ pnpm ${args.join(' ')}`);
}

function applyEdits(edits: readonly FileEdit[]): void {
  for (const { path, content } of edits) {
    if (content === null) rmSync(join(repoRoot, path));
    else writeFileSync(join(repoRoot, path), content);
  }
}

function rebuild(): void {
  for (const args of REBUILD) execFileSync('pnpm', [...args], { cwd: repoRoot, stdio: 'inherit' });
}

function releasedCatalog(plan: Plan): CatalogRecord[] {
  return JSON.parse(show(plan.releaseBase, PLUGIN_CATALOG) ?? '[]') as CatalogRecord[];
}

/** A bundle can change through its dependencies alone, which only the built digests show. */
function changedAfterBuild(plan: Plan): Set<string> {
  const drifted = driftedPluginIds({ released: releasedCatalog(plan), built: readJson<CatalogRecord[]>(PLUGIN_CATALOG) });
  return new Set([...sourceChangedPlugins(plan.releaseBase), ...drifted]);
}

function rebuildAll(plan: Plan): void {
  rebuild();
  const late = planPluginBumps(pluginStates(plan.releaseBase, changedAfterBuild(plan)));
  if (late.length === 0) return;
  console.log(`Built output changed, also advancing: ${late.map(item => `${item.id} ${item.to}`).join(', ')}`);
  applyEdits(pluginEdits(late));
  rebuild();
}

function verify(plan: Plan): void {
  const paths = plan.manifests;
  const problems = verifyRelease({
    current: plan.current, next: plan.next, lockstep: plan.lockstep,
    manifests: paths.map(path => ({ path, text: read(path) })),
    lockfile: read(LOCKFILE),
    pendingChangesets: plan.folded.map(item => item.file).filter(file => existsSync(join(repoRoot, file))),
    plugins: pluginStates(plan.releaseBase, changedAfterBuild(plan)),
    pluginCatalog: readJson<CatalogRecord[]>(PLUGIN_CATALOG),
    providerCatalog: readJson<CatalogRecord[]>(PROVIDER_CATALOG),
  });
  if (problems.length) throw new Error(`Release ${plan.next} is out of step:\n${problems.join('\n')}`);
  console.log(`Release ${plan.next} verified. Review the diff, then commit.`);
}

function isPublished(specifier: string): boolean {
  try {
    return execFileSync('npm', ['view', specifier, 'version', '--json'], { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe' }).trim() !== '';
  } catch (error) {
    if (/\bE404\b/.test(String((error as { stderr?: unknown }).stderr))) return false;
    throw error;
  }
}

function bumpForTrial(): void {
  const current = readJson<{ version: string }>(VERSION_SOURCE).version;
  const next = trialVersion({ current, published: isPublished(`@jini-ai/core@${current}`) });
  if (next === undefined) {
    console.log(`${current} is not on npm yet; trying the install at that version.`);
    return;
  }
  const { lockstep: members } = selectLockstep({ manifests: workspaceManifests(), current });
  const lockstep = new Set(members.map(item => parseManifest(item).name!));
  applyEdits(bumpEdits(members, { current, next, lockstep }));
  console.log(`Trying the install as release ${next} (${members.length} packages).`);
  rebuild();
}

export function main(argv: readonly string[] = process.argv.slice(2)): void {
  if (argv.length === 1 && argv[0] === '--trial') return bumpForTrial();
  const dryRun = argv.includes('--dry-run');
  const [next, ...extra] = argv.filter(arg => arg !== '--dry-run');
  if (!next || extra.length || next.startsWith('-')) throw new Error('Usage: release-prep <new version> [--dry-run] | --trial');
  if (!dryRun && git('status', '--porcelain').trim()) {
    throw new Error('The working tree has uncommitted or untracked files. Commit or stash them first, or use --dry-run.');
  }
  const plan = buildPlan(next);
  printPlan(plan);
  if (dryRun) return;
  applyEdits(plan.edits);
  rebuildAll(plan);
  writeCapabilityTable(repoRoot, { release: plan.next });
  verify(plan);
}

if (isMainModule({ moduleUrl: import.meta.url, entryPath: process.argv[1] })) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
