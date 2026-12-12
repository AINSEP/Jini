/** Check the release filter without requiring built workspace packages or running lifecycle hooks. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { CatalogEntry } from '../../packages/plugin-catalog/scripts/generate.js';
import type { JiniPackageEntry } from './pack-jini-packages.js';

const catalogName = '@jini-ai/plugin-catalog';

type Selection = {
  repoRoot: string;
  registry: ReadonlyMap<string, JiniPackageEntry>;
  selected: readonly string[];
};

/** Mirror the provider builder's package-license.json bytes, including its final newline.
 * On a clean checkout the catalog retains the manifest's hashes but the license files are ignored. */
function licenseDigest({ name, version, license }: JiniPackageEntry['pkg']): string {
  const bytes = JSON.stringify({ name, version, license }, null, 2) + '\n';
  return 'sha256-' + createHash('sha256').update(bytes).digest('hex');
}

/** A prior local build can reveal new license files before the committed catalog is regenerated.
 * Take the union so a stale local build can never hide a committed dependency. */
function bundlePins(entry: CatalogEntry, distribution: JiniPackageEntry) {
  const root = join(distribution.dir, entry.path);
  const manifest = join(root, entry.kind === 'agent' ? 'plugin.json' : 'jini.plugin.json');
  const built = existsSync(manifest)
    ? (JSON.parse(readFileSync(manifest, 'utf8')) as { integrity?: Record<string, string> }).integrity : undefined;
  const changed = entry.version !== distribution.pkg.version || (built !== undefined && !isDeepStrictEqual(built, entry.expectedDigests));
  return { root, changed, paths: Object.keys({ ...entry.expectedDigests, ...built }) };
}

/** Collect all missing distributions in one diagnostic before any build, pack or registry call.
 * @throws TypeError when the selected packages would leave a bundle or catalog pin behind.
 * @complexity O(S + F) for selected packages and manifest files, plus license metadata reads. */
export function assertPluginReleaseSelection({ repoRoot, registry, selected }: Selection): void {
  const names = new Set(selected);
  const byPath = new Map(selected.map(name => [`licenses/${name.replace(/[^a-z0-9._-]/gi, '_')}/package-license.json`, name]));
  const entries = JSON.parse(readFileSync(join(repoRoot, 'packages/plugin-catalog/catalog.json'), 'utf8')) as CatalogEntry[];
  const causes = new Set<string>();
  const missing = new Set<string>();
  for (const entry of entries) {
    const distribution = registry.get(entry.packageName);
    if (!distribution) continue;
    const pins = bundlePins(entry, distribution);
    if (names.has(entry.packageName) && pins.changed && !names.has(catalogName)) {
      missing.add(catalogName);
      causes.add(entry.packageName);
    }
    for (const path of pins.paths) {
      const dependency = byPath.get(path);
      if (!dependency || dependency === entry.packageName) continue;
      const pkg = registry.get(dependency)!.pkg;
      const file = join(pins.root, path);
      const license = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as { name: string; version: string } : undefined;
      const changed = pins.changed || licenseDigest(pkg) !== entry.expectedDigests?.[path]
        || (license && (license.name !== dependency || license.version !== pkg.version));
      if (!names.has(entry.packageName)) missing.add(entry.packageName);
      if (changed && !names.has(catalogName)) missing.add(catalogName);
      causes.add(dependency);
    }
  }
  if (missing.size) {
    const reminder = missing.has(catalogName) || names.has(catalogName) ? '' : ` Add ${catalogName} if its pins change.`;
    throw new TypeError(`Incomplete plugin release for ${[...causes].join(', ')}: add ${[...missing].join(', ')} to --only to keep bundled licenses and catalog pins in sync.${reminder}`);
  }
}
