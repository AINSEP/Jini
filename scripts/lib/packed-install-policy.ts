import { optionalPeerClassification, type OptionalPeerManifest } from '../../packages/devops/src/packaging/electron/optional-peers.js';

export type PackedInstallManifest = OptionalPeerManifest & {
  readonly name: string;
  readonly main?: string;
  readonly exports?: unknown;
  readonly jini?: NonNullable<OptionalPeerManifest['jini']> & {
    readonly kind?: string;
    readonly packedBrowserAssets?: readonly string[];
  };
};

function runtimeTargets({ value }: { value: unknown }, _optional = {}): string[] {
  if (typeof value === 'string') return /\.d\.[cm]?ts$/u.test(value) ? [] : [value];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, target]) => key === 'types' ? [] : runtimeTargets({ value: target }));
}

function exportEntries({ value }: { value: unknown }, _optional = {}): [string, unknown][] {
  if (value && typeof value === 'object' && Object.keys(value).some(key => key.startsWith('.'))) {
    return Object.entries(value);
  }
  return [['.', value]];
}

function escapeRegex({ text }: { text: string }, _optional = {}): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function wildcardSuffixes({ targets, paths }: { targets: readonly string[]; paths: readonly string[] }, _optional = {}): string[] {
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
  { entries, specifier }: { entries: [string, unknown][]; specifier: string }, _optional = {},
): [string, unknown] | undefined {
  const ranked = entries.filter(([key]) => key.includes('*')).sort(([a], [b]) =>
    b.indexOf('*') - a.indexOf('*') || b.length - a.length);
  return ranked.find(([key]) => {
    const [prefix, suffix] = key.split('*') as [string, string];
    return specifier.length >= prefix.length + suffix.length && specifier.startsWith(prefix) && specifier.endsWith(suffix);
  });
}

/** Expand public patterns from the archive, not from the checkout's source or build tree. */
export function packedImportPaths(
  { manifest, packedPaths }: { manifest: PackedInstallManifest; packedPaths: readonly string[] }, _optional = {},
): string[] {
  const paths = packedPaths.filter(path => !path.endsWith('/')).map(path => path.replace(/^package\//u, './'));
  const entries = exportEntries({ value: manifest.exports === undefined ? manifest.main ?? './index.js' : manifest.exports });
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
  return [...result];
}

function entryForSubpath(
  { manifest, subpath }: { manifest: PackedInstallManifest; subpath: string }, _optional = {},
): [string, unknown] | undefined {
  const entries = exportEntries({ value: manifest.exports });
  return entries.find(([key]) => key === subpath) ?? matchingPattern({ entries, specifier: subpath });
}

/** Probe the CommonJS condition as well when a package explicitly publishes it. */
export function hasRequireExport(
  { manifest, subpath }: { manifest: PackedInstallManifest; subpath: string }, _optional = {},
): boolean {
  const value = entryForSubpath({ manifest, subpath })?.[1];
  return value !== null && typeof value === 'object' && Object.hasOwn(value, 'require');
}

/** Payload folder mappings expose portable files to a host, not callable library entry points. */
export function isPackedPayloadAsset(
  { manifest, subpath }: { manifest: PackedInstallManifest; subpath: string }, _optional = {},
): boolean {
  if (manifest.jini?.kind !== 'plugin-packaging') return false;
  const [key, value] = entryForSubpath({ manifest, subpath }) ?? [];
  return key?.endsWith('/*') === true && typeof value === 'string' && value.endsWith('/*');
}

/** Served browser scripts are checked as files. Browser-facing library modules still get imported. */
export function isPackedBrowserAsset(
  { manifest, subpath }: { manifest: PackedInstallManifest; subpath: string }, _optional = {},
): boolean {
  if (subpath === '.' || !manifest.jini?.packedBrowserAssets?.includes(subpath)) return false;
  const [key, target] = entryForSubpath({ manifest, subpath }) ?? [];
  return key === subpath && typeof target === 'string' && /\.[cm]?js$/u.test(target);
}

function namesToken({ text, token }: { text: string; token: string }, _optional = {}): boolean {
  const value = escapeRegex({ text: token });
  return new RegExp(`(^|[^\\w@/.-])${value}(?=$|[^\\w@/.-]|\\.(?:\\s|$))`, 'u').test(text);
}

function namesReadmeRow(
  { section, name, subpath, peer }: { section: string; name: string; subpath: string; peer: string }, _optional = {},
): boolean {
  const [header = '', ...rows] = section.split('\n');
  // A table of host install requirements can use short subpaths under an explicit package heading.
  if (!header.startsWith('|') || !namesToken({ text: header, token: name }) || !/\b(?:install|add to your app|host peers)\b/iu.test(header)) return false;
  return rows.some(row => row.startsWith('|') && namesToken({ text: row, token: subpath.slice(1) }) && namesToken({ text: row, token: peer }));
}

function namesReadmeOptIn(
  { readme, peer, name, subpath }: { readme: string; peer: string; name: string; subpath: string }, _optional = {},
): boolean {
  const specifier = name + subpath.slice(1);
  return readme.split(/\n\s*\n/u).some(section => namesReadmeRow({ section, peer, name, subpath })
    || (/\b(?:opt-in|optional peers?|install)\b/iu.test(section)
      && namesToken({ text: section, token: specifier }) && namesToken({ text: section, token: peer })));
}

/** A missing optional dependency is exempt only for the exact, documented public opt-in entry. */
export function allowsMissingPackedPeer(
  { manifest, subpath, peer, present = false, readme = '' }: {
    manifest: PackedInstallManifest; subpath: string; peer: string; present?: boolean; readme?: string;
  }, _optional = {},
): boolean {
  if (subpath === '.' || present || manifest.dependencies?.[peer]) return false;
  const classification = optionalPeerClassification({ manifest, name: peer });
  if (!classification) return false;
  const specifier = manifest.name + subpath.slice(1);
  // A different entry in the same feature is not an exemption. Documentation must name this one.
  const [description] = classification.split(/ [—–] /u, 1);
  return namesToken({ text: description ?? '', token: specifier }) || namesReadmeOptIn({ readme, peer, name: manifest.name, subpath });
}
