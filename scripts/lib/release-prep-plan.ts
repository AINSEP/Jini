/** Pure planning and verification for `scripts/release-prep.ts`: text in, edited text out. */
import semver from 'semver';
import { assertCompatiblePeerRanges, assertDistributionPeersCurrent, type PeerPackageJson } from './peer-range-compatibility.js';

export const DISTRIBUTION = '@jini-ai/provider-plugins';
const RANGE_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;

export interface Manifest {
  /** Repository-relative `package.json` path. */
  readonly path: string;
  readonly text: string;
}

export interface Changeset {
  readonly file: string;
  readonly packages: readonly string[];
  readonly entry: string;
}

export interface PluginState {
  readonly id: string;
  /** `plugin.json` version at the previous release; absent for a new plugin. */
  readonly baseVersion?: string | undefined;
  readonly version: string;
  readonly changed: boolean;
}

interface ParsedManifest extends PeerPackageJson {
  readonly exports?: unknown;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
}

export const parseManifest = (manifest: Manifest): ParsedManifest => JSON.parse(manifest.text) as ParsedManifest;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** @throws When the requested version is not a valid version above the current one. */
export function assertNextVersion({ current, next }: { current: string; next: string }): void {
  if (!semver.valid(next)) throw new Error(`"${next}" is not a version. Pass one such as ${semver.inc(current, 'patch')}.`);
  if (!semver.gt(next, current)) throw new Error(`Version ${next} must be greater than the current release version ${current}.`);
}

/** @returns The next patch to try an install at, or nothing when `current` is itself still unreleased. */
export function trialVersion({ current, published }: { current: string; published: boolean }): string | undefined {
  return published ? semver.inc(current, 'patch')! : undefined;
}

/** Public packages that move together; public packages on any other version are only listed. */
export function selectLockstep({ manifests, current }: { manifests: readonly Manifest[]; current: string }): {
  lockstep: Manifest[]; others: { name: string; version: string }[];
} {
  const open = manifests.filter(manifest => parseManifest(manifest).private !== true);
  const others = open.map(parseManifest).filter(pkg => pkg.version !== current)
    .map(pkg => ({ name: pkg.name ?? '(unnamed)', version: pkg.version ?? '(none)' }));
  return { lockstep: open.filter(manifest => parseManifest(manifest).version === current), others };
}

interface Bump { current: string; next: string; lockstep: ReadonlySet<string> }

/** Ranges naming exactly the outgoing release follow it; older floors such as `^0.7.12` are deliberate and stay. */
function bumpExactRanges(text: string, { current, next, lockstep }: Bump): string {
  const range = new RegExp(`("(@jini-ai/[^"]+)": "[\\^~]?)${escapeRegExp(current)}"`, 'g');
  return text.replace(range, (match, head: string, name: string) => (lockstep.has(name) ? `${head}${next}"` : match));
}

/** The provider distribution's peers name the current release even when they had drifted behind it. */
function bumpDistributionPeers(text: string, { next, lockstep }: Bump): string {
  return text.replace(/"peerDependencies": \{[^}]*\}/, block => block.replace(
    /("(@jini-ai\/[^"]+)": ")[^"]*"/g,
    (match, head: string, name: string) => (lockstep.has(name) ? `${head}^${next}"` : match),
  ));
}

export function bumpManifest(manifest: Manifest, bump: Bump): string {
  const { current, next } = bump;
  const version = new RegExp(`^(  "version": ")${escapeRegExp(current)}"`, 'm');
  const artifactPath = new RegExp(`(\\./plugins/[^/"]+/)${escapeRegExp(current)}/`, 'g');
  const text = bumpExactRanges(manifest.text.replace(version, `$1${next}"`).replace(artifactPath, `$1${next}/`), bump);
  return parseManifest(manifest).name === DISTRIBUTION ? bumpDistributionPeers(text, bump) : text;
}

const lockSpecifier = (current: string): RegExp =>
  new RegExp(`('(@jini-ai/[^']+)':\\n\\s+specifier: [\\^~]?)${escapeRegExp(current)}(?=\\n)`, 'g');

export function bumpLockfile(text: string, { current, next, lockstep }: Bump): string {
  return text.replace(lockSpecifier(current), (match, head: string, name: string) => (lockstep.has(name) ? `${head}${next}` : match));
}

/** @returns Null for a file without changeset front matter (the folder's README). */
export function parseChangeset({ file, text }: { file: string; text: string }): Changeset | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  if (!match) return null;
  const packages = [...match[1]!.matchAll(/^\s*["']?([^"':\s]+)["']?\s*:/gm)].map(found => found[1]!);
  return { file, packages, entry: formatEntry(match[2]!) };
}

/** One bullet per changeset: paragraphs join into one line, nested lists and code keep their lines. */
function formatEntry(body: string): string {
  const trimmed = body.trim();
  if (/^\s*([-*] |\d+\. |```)/m.test(trimmed)) return `- ${trimmed.replace(/\n(?=.)/g, '\n  ')}`;
  return `- ${trimmed.replace(/\s*\n\s*/g, ' ')}`;
}

const squash = (text: string): string => text.replace(/\s+/g, ' ');

/** Add the entries under `## <version>` at the top, taking over an `## Unreleased` section.
 * Entries the changelog already holds are dropped, so a re-run never repeats one. */
export function foldChangelog({ text, version, entries }: { text: string; version: string; entries: readonly string[] }): string {
  const existing = squash(text);
  const fresh = entries.filter(entry => !existing.includes(squash(entry.slice(2))));
  if (fresh.length === 0) return text;
  const block = `## ${version}\n\n${fresh.join('\n\n')}\n\n`;
  const top = /^## (.*)$/m.exec(text);
  if (!top) return `${text.trimEnd()}\n\n${block.trimEnd()}\n`;
  const head = text.slice(0, top.index);
  const rest = text.slice(top.index);
  if (top[1] !== 'Unreleased' && top[1] !== version) return `${head}${block}${rest}`;
  return `${head}${block}${rest.slice(top[0].length).replace(/^\n+/, '')}`;
}

/** Changesets naming a package outside the lockstep set cannot be folded under the release version. */
export function splitChangesets({ changesets, lockstep }: { changesets: readonly Changeset[]; lockstep: ReadonlySet<string> }): {
  foldable: Changeset[]; manual: Changeset[];
} {
  const foldable = changesets.filter(item => item.packages.every(name => lockstep.has(name)));
  return { foldable, manual: changesets.filter(item => !foldable.includes(item)) };
}

/** Entries per package, in changeset file name order. */
export function entriesByPackage(changesets: readonly Changeset[]): Map<string, string[]> {
  const grouped = new Map<string, string[]>();
  for (const changeset of [...changesets].sort((a, b) => (a.file < b.file ? -1 : 1))) {
    for (const name of changeset.packages) grouped.set(name, [...(grouped.get(name) ?? []), changeset.entry]);
  }
  return grouped;
}

/** Plugin ids with at least one changed file that the package actually publishes. */
export function changedPluginIds({ changedFiles, root, ids, isPublished }: {
  changedFiles: readonly string[]; root: string; ids: readonly string[];
  isPublished(input: { path: string; pluginId: string }): boolean;
}): Set<string> {
  const known = new Set(ids);
  const changed = new Set<string>();
  for (const file of changedFiles) {
    if (!file.startsWith(`${root}/`)) continue;
    const [id, ...rest] = file.slice(root.length + 1).split('/');
    if (id && known.has(id) && isPublished({ path: rest.join('/'), pluginId: id })) changed.add(id);
  }
  return changed;
}

const advanced = (state: PluginState): boolean =>
  state.baseVersion === undefined || semver.gt(state.version, state.baseVersion);

/** Changed plugins still carrying the released version, with the patch version each moves to. */
export function planPluginBumps(states: readonly PluginState[]): { id: string; from: string; to: string }[] {
  return states.filter(state => state.changed && !advanced(state))
    .map(state => ({ id: state.id, from: state.version, to: semver.inc(state.version, 'patch')! }));
}

/** Update `plugin.json`, and tests or manifests that restate its version. */
export function bumpPluginVersion({ text, from, to }: { text: string; from: string; to: string }): string {
  const mirror = new RegExp(`((?:"version"|\\bversion): (["']))${escapeRegExp(from)}(?=\\2)`, 'g');
  return text.replace(mirror, `$1${to}`);
}

export interface CatalogRecord {
  readonly id: string;
  readonly kind?: string;
  readonly version: string;
  readonly pluginVersion?: string;
  readonly expectedDigests?: Readonly<Record<string, string>> | null;
}

const sameDigests = (a: CatalogRecord, b: CatalogRecord): boolean => {
  const left = Object.entries(a.expectedDigests ?? {});
  const right = b.expectedDigests ?? {};
  return left.length === Object.keys(right).length && left.every(([file, digest]) => right[file] === digest);
};

/** Agent plugins whose built payload differs from the released one, which covers bundled dependencies. */
export function driftedPluginIds({ released, built }: { released: readonly CatalogRecord[]; built: readonly CatalogRecord[] }): Set<string> {
  const previous = new Map(released.filter(entry => entry.kind === 'agent').map(entry => [entry.id, entry]));
  return new Set(built.filter(entry => {
    const before = previous.get(entry.id);
    return entry.kind === 'agent' && before !== undefined && !sameDigests(before, entry);
  }).map(entry => entry.id));
}

export interface VerifyInput {
  readonly current: string;
  readonly next: string;
  /** Every package manifest as it now stands on disk. */
  readonly manifests: readonly Manifest[];
  /** Names that were on the outgoing version before the bump. */
  readonly lockstep: ReadonlySet<string>;
  readonly lockfile: string;
  readonly pendingChangesets: readonly string[];
  readonly plugins: readonly PluginState[];
  readonly pluginCatalog: readonly CatalogRecord[];
  readonly providerCatalog: readonly CatalogRecord[];
}

const problem = (file: string, field: string, found: string, expected: string): string =>
  `${file}: ${field}: found ${found}, expected ${expected}`;

function versionProblems({ manifests, lockstep, next }: VerifyInput): string[] {
  return manifests.flatMap(manifest => {
    const pkg = parseManifest(manifest);
    if (!lockstep.has(pkg.name ?? '') || pkg.version === next) return [];
    return [problem(manifest.path, 'version', pkg.version ?? '(none)', next)];
  });
}

function rangeProblems(manifest: Manifest, { current, next, lockstep }: VerifyInput): string[] {
  const pkg = parseManifest(manifest);
  const stale = new Set([current, `^${current}`, `~${current}`]);
  return RANGE_FIELDS.flatMap(field => Object.entries(pkg[field] ?? {})
    .filter(([name, range]) => lockstep.has(name) && stale.has(range))
    .map(([name, range]) => problem(manifest.path, `${field}.${name}`, range, range.replace(current, next))));
}

function exportProblems(manifest: Manifest, { current, next }: VerifyInput): string[] {
  const exported = JSON.stringify(parseManifest(manifest).exports ?? {});
  const stale = new RegExp(`\\./plugins/[^/"]+/${escapeRegExp(current)}/[^"]*`, 'g');
  return [...exported.matchAll(stale)].map(([path]) => problem(manifest.path, 'exports', path, path.replace(current, next)));
}

function peerProblems({ manifests }: VerifyInput): string[] {
  const packages = manifests.map(parseManifest);
  return [assertCompatiblePeerRanges, assertDistributionPeersCurrent].flatMap(check => {
    try {
      check({ packages });
      return [];
    } catch (error) {
      // Each check's error is the finding itself; it is reported with the others.
      return [error instanceof Error ? error.message : String(error)];
    }
  });
}

function lockfileProblems({ lockfile, current, next, lockstep }: VerifyInput): string[] {
  return [...lockfile.matchAll(lockSpecifier(current))].filter(match => lockstep.has(match[2]!))
    .map(match => problem('pnpm-lock.yaml', `specifier of ${match[2]}`, current, next));
}

function pluginProblems({ plugins }: VerifyInput): string[] {
  return plugins.filter(state => state.changed && !advanced(state)).map(state => problem(
    `packages/agent-plugins/${state.id}/plugin.json`, 'version (plugin files changed)', state.version, `above ${state.baseVersion}`,
  ));
}

function catalogEntryProblems(file: string, entry: CatalogRecord, { next, plugins }: VerifyInput): string[] {
  const key = `${entry.kind ?? 'provider'}:${entry.id}`;
  const agentVersion = plugins.find(state => state.id === entry.id)?.version;
  const inner = entry.kind === 'agent' ? agentVersion : next;
  const found: string[] = [];
  if (entry.version !== next) found.push(problem(file, `${key}.version`, entry.version, next));
  if (entry.pluginVersion !== undefined && inner !== undefined && entry.pluginVersion !== inner) {
    found.push(problem(file, `${key}.pluginVersion`, entry.pluginVersion, inner));
  }
  return found;
}

/** @returns One message per thing out of step; empty when the release is consistent. */
export function verifyRelease(input: VerifyInput): string[] {
  return [
    ...versionProblems(input),
    ...input.manifests.filter(manifest => input.lockstep.has(parseManifest(manifest).name ?? ''))
      .flatMap(manifest => [...rangeProblems(manifest, input), ...exportProblems(manifest, input)]),
    ...peerProblems(input),
    ...lockfileProblems(input),
    ...input.pendingChangesets.map(file => problem(file, 'changeset', 'still present', 'folded and deleted')),
    ...pluginProblems(input),
    ...input.pluginCatalog.flatMap(entry => catalogEntryProblems('packages/plugin-catalog/catalog.json', entry, input)),
    ...input.providerCatalog.flatMap(entry => catalogEntryProblems('packages/provider-plugins/catalog.json', entry, input)),
  ];
}
