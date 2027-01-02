import { resolve } from 'node:path';
import semver from 'semver';
import { parse } from 'yaml';
import type { PackedInstallManifest } from './packed-install-policy.js';
import { PackedInstallFailure } from './packed-install-diagnostics.js';

type InstallField = 'dependencies' | 'optionalDependencies' | 'peerDependencies';
const installFields: readonly InstallField[] = ['dependencies', 'optionalDependencies', 'peerDependencies'];
type Sibling = { readonly archive: string; readonly version: string };
export type WorkspaceManifest = PackedInstallManifest & { optionalDependencies?: Record<string, string> };

function isOptionalPeer(
  { field, manifest, name }: { field: InstallField; manifest: WorkspaceManifest; name: string },
): boolean {
  return field === 'peerDependencies' && manifest.peerDependenciesMeta?.[name]?.optional === true;
}

function versionRange({ range, version }: { range: string; version: string }): string {
  const spec = range.replace(/^workspace:/u, '');
  if (spec === '*') return version;
  if (spec === '^' || spec === '~') return spec + version;
  return spec;
}

function localSpecifier(
  { field, name, range, manifest, siblings }: {
    field: InstallField; name: string; range: string; manifest: WorkspaceManifest; siblings: ReadonlyMap<string, Sibling>;
  },
): string {
  const sibling = siblings.get(name);
  if (!sibling) {
    if (!range.startsWith('workspace:')) return range;
    throw new PackedInstallFailure({ code: 'WORKSPACE_ARCHIVE_MISSING', detail: name });
  }
  const requested = versionRange({ range, version: sibling.version });
  // Keep optional peer declarations as peer ranges. A file dependency here would admit the peer.
  if (isOptionalPeer({ field, manifest, name })) return range.startsWith('workspace:') ? requested : range;
  if (!semver.satisfies(sibling.version, requested)) {
    throw new PackedInstallFailure({ code: 'WORKSPACE_VERSION_MISMATCH', detail: name });
  }
  return `file:${sibling.archive}`;
}

/** Rewrite locators, never promote a peer or add an undeclared install edge. */
export function rewritePackedDependencies(
  { manifest, siblings }: { manifest: WorkspaceManifest; siblings: ReadonlyMap<string, Sibling> },
): WorkspaceManifest {
  const rewritten = { ...manifest };
  for (const field of installFields) {
    const declared = manifest[field];
    if (!declared) continue;
    rewritten[field] = Object.fromEntries(Object.entries(declared).map(([name, range]) =>
      [name, localSpecifier({ field, name, range, manifest, siblings })]));
  }
  return rewritten;
}

function subpathPeerRange(
  { manifest, name, subpath }: { manifest: PackedInstallManifest; name: string; subpath: string | undefined },
): string {
  const range = manifest.peerDependencies?.[name];
  if (!range) throw new PackedInstallFailure({ code: 'PEER_RANGE_MISSING', detail: name });
  const narrowed = subpath === undefined ? undefined : manifest.jini?.optionalPeerRanges?.[subpath]?.[name];
  if (narrowed === undefined) return range;
  return checkedSubpathRange({ name, range, narrowed });
}

function checkedSubpathRange(
  { name, range, narrowed }: { name: string; range: string; narrowed: string },
): string {
  // Subpaths can document a more restrictive host requirement, never install outside the published peer range.
  if (!semver.validRange(narrowed) || !semver.validRange(range) || !semver.subset(narrowed, range)) {
    throw new PackedInstallFailure({ code: 'INVALID_SUBPATH_PEER_RANGE', detail: name });
  }
  return narrowed;
}

/** The retry uses published ranges or their verified local sibling archives.
 * A declared subpath may narrow a range inside the package-wide peer contract.
 */
export function packedRetryDependencies(
  { manifest, peers, siblings }: {
    manifest: PackedInstallManifest; peers: readonly string[]; siblings: ReadonlyMap<string, Sibling>;
  }, { subpath }: { subpath?: string } = {},
): Record<string, string> {
  return Object.fromEntries(peers.map(name => {
    const range = subpathPeerRange({ manifest, name, subpath });
    return [name, localSpecifier({ field: 'dependencies', name, range, manifest, siblings })];
  }));
}

function declaredSiblings({ manifest }: { manifest: WorkspaceManifest }): string[] {
  return installFields.flatMap(field => Object.keys(manifest[field] ?? {})
    .filter(name => !isOptionalPeer({ field, manifest, name })));
}

/** A focused install must still have real archives for all of its required local dependencies. */
export function packedSiblingClosure(
  { selected, manifests }: { selected: readonly string[]; manifests: ReadonlyMap<string, WorkspaceManifest> },
): string[] {
  const seen = new Set<string>();
  function visit({ name }: { name: string }): void {
    const manifest = manifests.get(name);
    if (!manifest || seen.has(name)) return;
    seen.add(name);
    for (const sibling of declaredSiblings({ manifest })) visit({ name: sibling });
  }
  for (const name of selected) {
    visit({ name });
    for (const peer of Object.keys(manifests.get(name)?.jini?.optionalPeerEntries ?? {})) visit({ name: peer });
  }
  return [...seen];
}

/** npm's installed lock is the evidence for transitive resolution, not just the rewritten manifest. */
export function assertLocalPackedSiblings(
  { consumer, installed, archives }: {
    consumer: string; installed: Readonly<Record<string, { resolved?: string }>>;
    archives: ReadonlyMap<string, Pick<Sibling, 'archive'>>;
  },
): void {
  for (const [path, entry] of Object.entries(installed)) {
    const name = /(?:^|\/)node_modules\/(@jini-ai\/[\w.-]+)$/u.exec(path)?.[1] ?? '';
    const sibling = archives.get(name);
    if (!sibling) continue;
    const locator = entry.resolved;
    if (!locator?.startsWith('file:') || resolve(consumer, locator.slice('file:'.length)) !== sibling.archive) {
      throw new PackedInstallFailure({ code: 'NONLOCAL_WORKSPACE_ARCHIVE', detail: name });
    }
  }
}

type PnpmLock = { packages?: Record<string, { resolution?: { tarball?: string } }> } | null;

/** pnpm's lock in the shape of npm's: its keys are `name@version`, and only a file locator keeps a tarball there. */
export function pnpmInstalledPackages({ lock }: { lock: string }): Record<string, { resolved?: string }> {
  const { packages } = (parse(lock) as PnpmLock) ?? {};
  if (!packages) throw new PackedInstallFailure({ code: 'MISSING_INSTALL_INVENTORY' });
  return Object.fromEntries(Object.entries(packages).map(([key, { resolution }]) => {
    const name = key.slice(0, key.indexOf('@', 1));
    return [`${key}/node_modules/${name}`, resolution?.tarball === undefined ? {} : { resolved: resolution.tarball }];
  }));
}
