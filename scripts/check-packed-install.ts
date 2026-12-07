/** CI-only consumer probe. The checkout supplies archives, never links or installs into a consumer. */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverJiniPackages, tarballFileName, type JiniPackageEntry } from './lib/pack-jini-packages.js';
import { parseNpmPackJson } from './lib/npm-pack-json.js';
import { assertPackedExports } from './lib/packed-exports.js';
import { allowsMissingPackedPeer, hasRequireExport, isPackedPayloadAsset, packedImportPaths, type PackedInstallManifest } from './lib/packed-install-policy.js';

type Published = { entry: JiniPackageEntry; name: string; version: string; archive: string };
type Packed = Published & { manifest: PackedInstallManifest; paths: string[]; readme: string };
type ProbeFailure = { subpath: string; code: string; peer?: string; present?: boolean };
type WorkspaceManifest = PackedInstallManifest & { optionalDependencies?: Record<string, string> };
type InstallField = 'dependencies' | 'optionalDependencies' | 'peerDependencies';
const installFields: readonly InstallField[] = ['dependencies', 'optionalDependencies', 'peerDependencies'];
const probe = fileURLToPath(new URL('./lib/packed-install-probe.mjs', import.meta.url));

function command({ executable, args, cwd }: { executable: string; args: string[]; cwd: string }, _optional = {}): string {
  const env = { ...process.env };
  for (const key of ['NODE_PATH', 'NODE_OPTIONS', 'NPM_CONFIG_PREFIX', 'npm_config_prefix']) delete env[key];
  const result = spawnSync(executable, args, { cwd, env, encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
  if (result.status === 0) return result.stdout;
  const spawnCode = (result.error as NodeJS.ErrnoException | undefined)?.code;
  const code = /^\w{1,60}$/u.test(spawnCode ?? '') ? spawnCode : result.status ?? 'terminated';
  // Lifecycle and dependency output can contain environment details. Print only the phase and exit status.
  throw new Error(`${executable} ${args[0]} failed (${code})`);
}

function publishedPackages({ root, archiveDir }: { root: string; archiveDir: string }, _optional = {}): Map<string, Published> {
  return new Map([...discoverJiniPackages({ workspaceRoot: root })].flatMap(([name, entry]) => {
    if (entry.pkg.private === true) return [];
    const { version } = entry.pkg;
    if (!version) throw new Error(`${name} has no published version`);
    return [[name, { entry, name, version, archive: join(archiveDir, tarballFileName({ name, version })) }] as const];
  }));
}

function registryRange({ specifier, version }: { specifier: string; version: string }, _optional = {}): string {
  const range = specifier.slice('workspace:'.length);
  if (range === '*' || range === '^' || range === '~') return (range === '*' ? '' : range) + version;
  return range;
}

function workspaceSpecifier(
  { field, dependency, specifier, manifest, packages }: {
    field: InstallField; dependency: string; specifier: string; manifest: PackedInstallManifest; packages: ReadonlyMap<string, Published>;
  }, _optional = {},
): string {
  if (!specifier.startsWith('workspace:')) return specifier;
  const sibling = packages.get(dependency);
  if (!sibling) throw new Error(`${manifest.name} declares unpublished workspace dependency ${dependency}`);
  // Keep optional peer declarations as peer ranges. A file dependency here would admit the peer.
  return field === 'peerDependencies' && manifest.peerDependenciesMeta?.[dependency]?.optional
    ? registryRange({ specifier, version: sibling.version }) : `file:${sibling.archive}`;
}

function rewriteWorkspaceRanges(
  { manifest, packages }: { manifest: PackedInstallManifest; packages: ReadonlyMap<string, Published> }, _optional = {},
): PackedInstallManifest {
  const source = manifest as WorkspaceManifest;
  const rewritten = { ...source };
  for (const field of installFields) {
    if (!source[field]) continue;
    rewritten[field] = Object.fromEntries(Object.entries(source[field]).map(([dependency, specifier]) =>
      [dependency, workspaceSpecifier({ field, dependency, specifier, manifest, packages })]));
  }
  return rewritten;
}

function repack(
  { published, packages, scratch, raw }: {
    published: Published; packages: ReadonlyMap<string, Published>; scratch: string; raw: string;
  }, _optional = {},
): Packed {
  const staging = mkdtempSync(join(scratch, 'archive-'));
  try {
    command({ executable: 'tar', args: ['-xzf', raw, '-C', staging], cwd: scratch });
    const manifestFile = join(staging, 'package/package.json');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as PackedInstallManifest;
    const paths = command({ executable: 'tar', args: ['-tzf', raw], cwd: scratch }).trim().split('\n');
    assertPackedExports({ manifest, packedPaths: paths });
    const readmePath = join(staging, 'package/README.md');
    const readme = existsSync(readmePath) ? readFileSync(readmePath, 'utf8') : '';
    writeFileSync(manifestFile, JSON.stringify(rewriteWorkspaceRanges({ manifest, packages })));
    command({ executable: 'tar', args: ['-czf', published.archive, '-C', staging, 'package'], cwd: scratch });
    return { ...published, manifest, paths, readme };
  } finally { rmSync(staging, { recursive: true, force: true }); }
}

function pack(
  { published, packages, scratch }: {
    published: Published; packages: ReadonlyMap<string, Published>; scratch: string;
  }, _optional = {},
): Packed {
  const args = ['pack', '--offline', '--ignore-scripts', '--json', '--cache', join(scratch, 'npm-cache'), '--pack-destination', scratch];
  const { filename } = parseNpmPackJson({ stdout: command({ executable: 'npm', args, cwd: published.entry.dir }) });
  // npm pack retains workspace protocols. Rewrite only their install locators, never the set of declared dependencies.
  const raw = join(scratch, filename);
  try { return repack({ published, packages, scratch, raw }); }
  finally { rmSync(raw, { force: true }); }
}

function assertNoAncestorModules({ consumer }: { consumer: string }, _optional = {}): void {
  let parent = dirname(realpathSync(consumer));
  for (;;) {
    if (existsSync(join(parent, 'node_modules'))) throw new Error('Packed consumers must not inherit a parent node_modules');
    if (parent === parse(parent).root) return;
    parent = dirname(parent);
  }
}

function install({ packed, consumer, scratch }: { packed: Packed; consumer: string; scratch: string }, _optional = {}): void {
  assertNoAncestorModules({ consumer });
  writeFileSync(join(consumer, 'package.json'), '{"private":true,"type":"module"}\n');
  // Only this archive is a root request. npm resolves required peers and dependencies on their merits,
  // with no optional peers requested and no test/dev dependencies or package lifecycle hooks.
  const args = ['install', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts', '--legacy-peer-deps=false',
    '--userconfig=/dev/null', '--globalconfig=/dev/null', '--cache', join(scratch, 'npm-cache'), packed.archive];
  command({ executable: 'npm', args, cwd: consumer });
}

function probeExports({ consumer, packed }: { consumer: string; packed: Packed }, _optional = {}): ProbeFailure[] {
  cpSync(probe, join(consumer, 'probe.mjs'));
  const { manifest } = packed;
  const entries = packedImportPaths({ manifest, packedPaths: packed.paths }).map(subpath =>
    ({ subpath, require: hasRequireExport({ manifest, subpath }), asset: isPackedPayloadAsset({ manifest, subpath }) }));
  writeFileSync(join(consumer, 'probe-input.json'), JSON.stringify({ name: packed.name, entries }));
  command({ executable: process.execPath, args: ['--no-global-search-paths', 'probe.mjs'], cwd: consumer });
  const report = join(consumer, 'probe-result.json');
  if (!existsSync(report)) return [{ subpath: '(all)', code: 'INCOMPLETE_IMPORT_PROBE' }];
  const failures = JSON.parse(readFileSync(report, 'utf8')) as ProbeFailure[];
  return failures.filter(({ subpath, peer, present }) => !peer || !allowsMissingPackedPeer(
    { manifest: packed.manifest, subpath, peer, present: present === true, readme: packed.readme }));
}

function audit({ packed, scratch }: { packed: Packed; scratch: string }, _optional = {}): boolean {
  const consumer = mkdtempSync(join(scratch, 'consumer-'));
  try {
    install({ packed, consumer, scratch });
    const failures = probeExports({ consumer, packed });
    for (const { subpath, code, peer } of failures) {
      console.error(`${packed.name} ${subpath}: ${code}${peer ? ` (${peer})` : ''}`);
    }
    return failures.length === 0;
  } catch {
    console.error(`${packed.name}: standalone npm installation or export probe did not complete`);
    return false;
  } finally { rmSync(consumer, { recursive: true, force: true }); }
}

function check({ root }: { root: string }, _optional = {}): boolean {
  // Do not trust TMPDIR here: it may point at a workspace with hoisted dependencies.
  const scratch = mkdtempSync('/tmp/jini-packed-install-');
  try {
    const archiveDir = join(scratch, 'archives');
    mkdirSync(archiveDir);
    const packages = publishedPackages({ root, archiveDir });
    const packed = [...packages.values()].map(published => {
      try { return pack({ published, packages, scratch }); }
      catch (error) {
        console.error(`${published.name}: npm pack, archive inventory or workspace locator rewrite failed`);
        throw error;
      }
    });
    return packed.map(packageInfo => audit({ packed: packageInfo, scratch })).every(Boolean);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

try {
  if (!check({ root: fileURLToPath(new URL('..', import.meta.url)) })) process.exitCode = 1;
} catch {
  console.error('Could not create the standalone npm archives or verify their declared exports.');
  process.exitCode = 1;
}
