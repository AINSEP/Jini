import { createRequire } from 'node:module';
import type { PackageJson } from './pack-jini-packages.js';

// Reuse the workspace's declared semver dependency without relying on pnpm hoisting it to root.
const semver = createRequire(new URL('../../packages/plugins/package.json', import.meta.url))('semver') as {
  validRange(range: string): string | null;
  intersects(left: string, right: string): boolean;
};

export interface PeerPackageJson extends PackageJson {
  readonly private?: boolean;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

type PeerDeclaration = { name: string; range: string };

function peerConflicts(peer: string, declarations: PeerDeclaration[]): string[] {
  const conflicts: string[] = [];

  for (let left = 0;left < declarations.length;left++) {
    for (let right = left + 1;right < declarations.length;right++) {
      const a = declarations[left]!;
      const b = declarations[right]!;
      if (!semver.intersects(a.range, b.range)) conflicts.push(`${peer}: ${a.name} (${a.range}) and ${b.name} (${b.range}) have no common version`);
    }
  }
  return conflicts;
}

function workspaceVersion({ peer, range, versions }: {
  peer: string; range: string; versions: ReadonlyMap<string, string>;
}): string {
  if (!range.startsWith('workspace:')) return range;
  const version = versions.get(peer);
  // pnpm turns the three shorthand specifications into ranges of the local version at pack time.
  if (!version) return range;
  const spec = range.slice('workspace:'.length);
  if (!spec) return range;
  if (spec === '*') return version;
  if (spec === '^' || spec === '~') return spec + version;
  return spec;
}

/** Reject disjoint peer ranges across public packages, even when both peers are optional.
 * Throws with package names and ranges; never consults the registry or mutates manifests.
 * @complexity O(P + sum(n_peer²)) range comparisons over P peer declarations.
 */
export function assertCompatiblePeerRanges(
  { packages }: { packages: Iterable<PeerPackageJson> },
  _options: Record<string, never> = {},
): void {
  const manifests = [...packages];
  const versions = new Map(manifests.flatMap(({ name, version }) => name && version ? [[name, version] as const] : []));
  const byPeer = new Map<string, PeerDeclaration[]>();
  for (const pkg of manifests) {
    if (pkg.private === true) continue;
    for (const [peer, declared] of Object.entries(pkg.peerDependencies ?? {})) {
      const range = workspaceVersion({ peer, range: declared, versions });
      if (semver.validRange(range) === null) throw new Error(`${pkg.name}: invalid peer range for ${peer}: ${declared}`);
      const declarations = byPeer.get(peer) ?? [];
      declarations.push({ name: pkg.name ?? '(unnamed package)', range });
      byPeer.set(peer, declarations);
    }
  }
  const conflicts = [...byPeer].flatMap(([peer, declarations]) => peerConflicts(peer, declarations));
  if (conflicts.length) throw new Error(`Incompatible public package peers:\n${conflicts.join('\n')}`);
}

/** The provider distribution's `@jini-ai/*` peers name each peer's current release. A version bump leaves
 * a peer range alone while the new version still satisfies it, so publishing checks it here.
 * Throws with the stale ranges and their replacements; never mutates manifests. */
export function assertDistributionPeersCurrent(
  { packages }: { packages: Iterable<PeerPackageJson> },
  _options: Record<string, never> = {},
): void {
  const manifests = [...packages];
  const versions = new Map(manifests.flatMap(({ name, version }) => name && version ? [[name, version] as const] : []));
  const distribution = manifests.find(pkg => pkg.name === '@jini-ai/provider-plugins');
  const stale = Object.entries(distribution?.peerDependencies ?? {}).flatMap(([peer, range]) => {
    const version = versions.get(peer);
    return version && range !== `^${version}` ? [`${peer}: ${range} must be ^${version}`] : [];
  });
  if (stale.length) throw new Error(`Stale peer ranges in packages/provider-plugins/package.json:\n${stale.join('\n')}`);
}
