/**
 * The staged closure starts at every shipped dist module, including private siblings of exports.
 * Read the publish inventory after the build so package file exclusions and bundling are honored.
 */
import { readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { packlist } from '@pnpm/fs.packlist';
import ts from 'typescript';
import {
  optionalPeerClassification, type OptionalPeerManifest,
} from '../packages/devops/src/packaging/electron/optional-peers.js';
import { packageName } from '../packages/devops/src/packaging/electron/package-name.js';
import { createTypeScriptImportReader } from '../packages/devops/src/packaging/electron/typescript.js';
import type { Violation } from './check-engine-boundaries.js';
import { discoverJiniPackages, type JiniPackageEntry } from './lib/pack-jini-packages.js';

type Manifest = OptionalPeerManifest & { optionalDependencies?: Record<string, string> };
const reader = createTypeScriptImportReader({ compiler: ts });
const rule = 'undeclared-runtime-import';

function isPackageReference(specifier: string): boolean {
  return !specifier.startsWith('.') && !specifier.startsWith('#') && !isAbsolute(specifier) && !isBuiltin(specifier);
}

function declaresRuntimePackage({ manifest, name }: { manifest: Manifest; name: string }): boolean {
  if (manifest.name === name || manifest.dependencies?.[name] || manifest.optionalDependencies?.[name]) return true;
  if (manifest.peerDependenciesMeta?.[name]?.optional) return Boolean(optionalPeerClassification({ manifest, name }));
  return Boolean(manifest.peerDependencies?.[name]);
}

function scanFile({ file, source, manifest }: { file: string; source: string; manifest: Manifest }): Violation[] {
  return reader.references!({ file, source }).filter(({ specifier }) => isPackageReference(specifier))
    .filter(({ specifier }) => !declaresRuntimePackage({ manifest, name: packageName({ specifier }) }))
    .map(({ line, specifier }) => ({
      rule, file: `${file}:${line}`,
      reason: `${manifest.name} loads "${specifier}" without a production dependency, required peer, or classified optional peer`,
    }));
}

function isRuntimeModule(file: string): boolean {
  // Skills ship code samples to copy into a consumer project, where that project's manifest applies.
  const sample = /(?:^|\/)skills\/[^/]+\/examples\//.test(file);
  return !sample && /\.[cm]?[jt]sx?$/.test(file) && !/\.d\.[cm]?ts$/.test(file);
}

function packedManifests({ directory, paths, root }: {
  directory: string; paths: string[]; root: Manifest;
}): Map<string, Manifest> {
  const manifests = new Map([['.', root]]);
  for (const path of paths.filter(path => path.endsWith('/package.json'))) {
    const manifest: Manifest = JSON.parse(readFileSync(join(directory, path), 'utf8'));
    // Some vendored tools ship as separate installable projects. A nameless manifest just sets module type.
    if (manifest.name) manifests.set(dirname(path), manifest);
  }
  return manifests;
}

function packageOwner({ path, manifests }: { path: string; manifests: Map<string, Manifest> }): Manifest {
  let directory = dirname(path);
  while (!manifests.has(directory)) directory = dirname(directory);
  return manifests.get(directory)!;
}

async function checkPackage({ entry, repoRoot }: { entry: JiniPackageEntry; repoRoot: string }): Promise<Violation[]> {
  const { dir, pkg } = entry;
  const paths = await packlist(dir);
  const code = paths.filter(isRuntimeModule);
  const expectsDist = Array.isArray(pkg.files) && pkg.files.some(path => typeof path === 'string' && /^dist(?:\/|$)/.test(path));
  if (expectsDist && !code.some(path => path.startsWith('dist/'))) {
    throw new Error('No packed dist modules. Build the workspace before running the guard.');
  }
  const manifests = packedManifests({ directory: dir, paths, root: pkg as Manifest });
  return code.flatMap(path => {
    const absolute = join(dir, path);
    return scanFile({ file: relative(repoRoot, absolute), source: readFileSync(absolute, 'utf8'),
      manifest: packageOwner({ path, manifests }) });
  });
}

export async function checkPublishedRuntimeImports({ repoRoot }: { repoRoot: string }): Promise<Violation[]> {
  const violations: Violation[] = [];
  for (const entry of discoverJiniPackages({ workspaceRoot: repoRoot }).values()) {
    if (entry.pkg.private === true) continue;
    try {
      violations.push(...await checkPackage({ entry, repoRoot }));
    } catch (error) {
      violations.push({ rule, file: relative(repoRoot, join(entry.dir, 'package.json')),
        reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return violations;
}
