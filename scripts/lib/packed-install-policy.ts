import type { OptionalPeerManifest } from '../../packages/devops/src/packaging/electron/optional-peers.js';
import { PackedInstallFailure } from './packed-install-diagnostics.js';

export type PackedInstallManifest = OptionalPeerManifest & {
  readonly name: string;
  readonly main?: string;
  readonly exports?: unknown;
  readonly jini?: NonNullable<OptionalPeerManifest['jini']> & {
    readonly kind?: string;
    readonly entries?: Readonly<Record<string, string>>;
    readonly packedBrowserAssets?: readonly string[];
    readonly optionalPeerEntries?: Readonly<Record<string, readonly string[]>>;
    readonly optionalPeerRanges?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  };
};

function runtimeTargets({ value }: { value: unknown }): string[] {
  if (typeof value === 'string') return /\.d\.[cm]?ts$/u.test(value) ? [] : [value];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, target]) => key === 'types' ? [] : runtimeTargets({ value: target }));
}

function exportEntries({ value }: { value: unknown }): [string, unknown][] {
  if (value && typeof value === 'object' && Object.keys(value).some(key => key.startsWith('.'))) {
    return Object.entries(value);
  }
  return [['.', value]];
}

function escapeRegex({ text }: { text: string }): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function wildcardSuffixes({ targets, paths }: { targets: readonly string[]; paths: readonly string[] }): string[] {
  return targets.flatMap(target => {
    if (!target.includes('*')) return [];
    const [first, ...rest] = target.split('*').map(text => escapeRegex({ text }));
    const pattern = new RegExp(`^${first}(.*)${rest.join('\\1')}$`, 'u');
    return paths.flatMap(path => {
      const suffix = pattern.exec(path)?.[1];
      return suffix ? [suffix] : [];
    });
  });
}

function matchingPattern(
  { entries, specifier }: { entries: [string, unknown][]; specifier: string },
): [string, unknown] | undefined {
  const ranked = entries.filter(([key]) => key.includes('*')).sort(([a], [b]) =>
    b.indexOf('*') - a.indexOf('*') || b.length - a.length);
  return ranked.find(([key]) => {
    const [prefix, suffix] = key.split('*') as [string, string];
    return specifier.length >= prefix.length + suffix.length && specifier.startsWith(prefix) && specifier.endsWith(suffix);
  });
}

function runtimeExportEntries({ manifest }: { manifest: PackedInstallManifest }): [string, unknown][] {
  return exportEntries({ value: manifest.exports === undefined ? manifest.main ?? './index.js' : manifest.exports });
}

/** Expand public patterns from the archive, not from the checkout's source or build tree. */
export function packedImportPaths(
  { manifest, packedPaths }: { manifest: PackedInstallManifest; packedPaths: readonly string[] },
): string[] {
  const paths = packedPaths.filter(path => !path.endsWith('/')).map(path => path.replace(/^package\//u, './'));
  const entries = runtimeExportEntries({ manifest });
  const exact = new Map(entries.filter(([key]) => !key.includes('*')));
  const result = new Set<string>();
  for (const [key, value] of entries) {
    const targets = runtimeTargets({ value });
    if (!targets.length) continue;
    if (!key.includes('*')) result.add(key);
    for (const suffix of wildcardSuffixes({ targets, paths })) {
      const subpath = key.replace('*', suffix);
      if (!exact.has(subpath) && matchingPattern({ entries, specifier: subpath })?.[0] === key) result.add(subpath);
    }
  }
  if (manifest.exports !== undefined && result.size === 0) {
    throw new PackedInstallFailure({ code: 'NO_PACKED_EXPORT_ENTRIES', detail: 'The exports map produced no runtime or asset probes' });
  }
  return [...result];
}

function entryForSubpath(
  { manifest, subpath }: { manifest: PackedInstallManifest; subpath: string },
): [string, unknown] | undefined {
  const entries = exportEntries({ value: manifest.exports });
  return entries.find(([key]) => key === subpath) ?? matchingPattern({ entries, specifier: subpath });
}

/** Probe the CommonJS condition as well when a package explicitly publishes it. */
export function hasRequireExport(
  { manifest, subpath }: { manifest: PackedInstallManifest; subpath: string },
): boolean {
  const value = entryForSubpath({ manifest, subpath })?.[1];
  return value !== null && typeof value === 'object' && Object.hasOwn(value, 'require');
}

/** Payload folder mappings expose portable files to a host, not callable library entry points. */
export function isPackedPayloadAsset(
  { manifest, subpath }: { manifest: PackedInstallManifest; subpath: string },
): boolean {
  if (manifest.jini?.kind !== 'plugin-packaging') return false;
  const [key, value] = entryForSubpath({ manifest, subpath }) ?? [];
  return key?.endsWith('/*') === true && typeof value === 'string' && value.endsWith('/*');
}

/** Served browser scripts are checked as files. Browser-facing library modules still get imported. */
export function isPackedBrowserAsset(
  { manifest, subpath }: { manifest: PackedInstallManifest; subpath: string },
): boolean {
  if (subpath === '.' || !manifest.jini?.packedBrowserAssets?.includes(subpath)) return false;
  const [key, target] = entryForSubpath({ manifest, subpath }) ?? [];
  return key === subpath && typeof target === 'string' && /\.[cm]?js$/u.test(target);
}

function hasSingleHostTarget(
  { manifest, subpath, condition }: {
    manifest: PackedInstallManifest; subpath: string; condition: 'browser' | 'electron' | 'react-native';
  },
): boolean {
  const value = entryForSubpath({ manifest, subpath })?.[1];
  if (!value || typeof value !== 'object' || !(condition in value)) return false;
  const target = (value as Record<string, unknown>)[condition];
  // An alternate host implementation does not make the regular Node entry host-only.
  return typeof target === 'string' && runtimeTargets({ value }).every(path => path === target);
}

/** An explicit Electron-only implementation is resolved and checked without running a host preload in Node. */
export function isPackedElectronAsset(
  { manifest, subpath }: { manifest: PackedInstallManifest; subpath: string },
): boolean {
  return allowsMissingPackedPeer({ manifest, subpath, peer: 'electron' })
    && hasSingleHostTarget({ manifest, subpath, condition: 'electron' });
}

/** Exactly one runtime condition, the host's own. Any `default`/`import` alias would let Node
 * resolve and execute the entry too, which is precisely what a native-only subpath forbids. */
function hasExactHostCondition(
  { manifest, subpath, condition }: {
    manifest: PackedInstallManifest; subpath: string; condition: 'react-native';
  },
): boolean {
  const value = entryForSubpath({ manifest, subpath })?.[1];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const runtimeKeys = Object.keys(value).filter(key => key !== 'types');
  const record = value as Record<string, unknown>;
  return runtimeKeys.length === 1 && runtimeKeys[0] === condition && typeof record[condition] === 'string';
}

/** A React Native-only implementation is resolved with the `react-native` condition and checked as a
 * host file. Node must never execute its JSX/Flow graph, so it is never imported by the probe. */
export function isPackedNativeAsset(
  { manifest, subpath }: { manifest: PackedInstallManifest; subpath: string },
): boolean {
  return subpath !== '.' && manifest.jini?.entries?.[subpath] === 'react-native'
    && allowsMissingPackedPeer({ manifest, subpath, peer: 'react-native' })
    && hasExactHostCondition({ manifest, subpath, condition: 'react-native' });
}

/** A browser-only implementation must link and bundle against the consumer's own installed dependencies. */
export function isPackedBrowserModule(
  { manifest, subpath }: { manifest: PackedInstallManifest; subpath: string },
): boolean {
  return subpath !== '.' && manifest.jini?.entries?.[subpath] === 'browser'
    && hasSingleHostTarget({ manifest, subpath, condition: 'browser' });
}

function matchesOptInEntry({ pattern, subpath }: { pattern: string; subpath: string }): boolean {
  // A different entry in the same feature is not an exemption. Documentation must name this one.
  // For the probe, that means a manifest declaration for the entry or its explicit family.
  if (!pattern.endsWith('/*')) return pattern === subpath;
  const prefix = pattern.slice(0, -1);
  return subpath.startsWith(prefix) && subpath.length > prefix.length;
}

function declaresOptionalPeer({ manifest, peer }: { manifest: PackedInstallManifest; peer: string }): boolean {
  return Boolean(manifest.peerDependencies?.[peer]) && manifest.peerDependenciesMeta?.[peer]?.optional === true;
}

/** A missing optional dependency is exempt only for the exact, documented public opt-in entry.
 * The exemption is from the first probe only. The entry must import successfully with its declared peers.
 */
export function allowsMissingPackedPeer(
  { manifest, subpath, peer, present = false }: {
    manifest: PackedInstallManifest; subpath: string; peer: string; present?: boolean;
  },
): boolean {
  if (subpath === '.' || present || manifest.dependencies?.[peer]) return false;
  if (!declaresOptionalPeer({ manifest, peer })) return false;
  const patterns = manifest.jini?.optionalPeerEntries?.[peer] ?? [];
  return patterns.some(pattern => matchesOptInEntry({ pattern, subpath }));
}


/** A transitive dependency can supply an optional peer, but only a retry may admit it. */
export function blockedPackedPeers(
  { manifest, peers }: { manifest: PackedInstallManifest; peers: readonly string[] },
): string[] {
  return Object.keys(manifest.peerDependencies ?? {}).filter(peer => manifest.peerDependenciesMeta?.[peer]?.optional === true && !peers.includes(peer));
}
