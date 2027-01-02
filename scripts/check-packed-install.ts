/** CI-only consumer probe. The checkout supplies archives, never links or installs into a consumer. */
import { execFile, type ExecFileException } from 'node:child_process';
import { forEachLimited } from './lib/for-each-limited.js';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { discoverJiniPackages, stagedCheckArchive, tarballFileName, type JiniPackageEntry } from './lib/pack-jini-packages.js';
import { parseNpmPackJson } from './lib/npm-pack-json.js';
import ts from 'typescript';
import { runtimeImportReferences } from '../packages/devops/src/packaging/electron/typescript.js';
import { assertPackedExports, PackedExportsError } from './lib/packed-exports.js';
import {
  allowsMissingPackedPeer, blockedPackedPeers, hasRequireExport, isPackedBrowserAsset, isPackedBrowserModule, isPackedElectronAsset, isPackedNativeAsset, isPackedPayloadAsset, packedImportPaths, type PackedInstallManifest,
} from './lib/packed-install-policy.js';
import {
  assertLocalPackedSiblings, packedRetryDependencies, packedSiblingClosure, pnpmInstalledPackages, rewritePackedDependencies, type WorkspaceManifest,
} from './lib/packed-install-dependencies.js';
import {
  isolatedNpmArgs, npmFailure, PackedInstallFailure, pnpmEnv, pnpmFailure, probeFailureDescription, safeExport, type ProbeFailure,
} from './lib/packed-install-diagnostics.js';

import { packedUses, pnpmInstallArgs } from './lib/packed-use.js';
import { probePackedBrowserImport } from './lib/packed-browser-import.js';
import { describeErrorForLog } from '../packages/core/src/model-facing-tool-errors.js';

type Published = { entry: JiniPackageEntry; name: string; version: string; archive: string };
type Packed = Published & { manifest: PackedInstallManifest; paths: string[] };
type Phase = 'pack' | 'install' | 'probe' | 'use';
type Npm = { args: string[]; scratch: string; config: { user: string; global: string } };
type AuditCandidate = { packed: Packed; npm: Npm; packages: ReadonlyMap<string, Published> };
const probe = fileURLToPath(new URL('./lib/packed-install-probe.mjs', import.meta.url));

function commandAction({ executable, args }: { executable: string; args: string[] }): string {
  if (executable === 'npm' || executable === 'pnpm') return `${executable} ${args[0]}`;
  return executable === 'tar' ? 'tar archive operation' : 'node probe';
}

function managerFailure({ executable, stdout, stderr }: { executable: string; stdout: string; stderr: string }) {
  if (executable === 'pnpm') return pnpmFailure({ output: `${stderr}\n${stdout}` });
  return npmFailure({ output: executable === 'npm' ? stderr : '' });
}

function commandFailure(
  { executable, args, error, stdout, stderr }: { executable: string; args: string[]; error: ExecFileException; stdout: string; stderr: string },
): PackedInstallFailure {
  const spawnCode = typeof error.code === 'string' ? error.code : undefined;
  // Lifecycle and dependency output can contain environment details. Print only the phase and exit status.
  // This is the fallback when no structured npm code or public package specifier can be extracted.
  const npm = managerFailure({ executable, stdout, stderr });
  const code = npm.code ?? spawnCode ?? error.signal ?? `EXIT_${error.code ?? 'UNKNOWN'}`;
  const detail = [commandAction({ executable, args }), npm.conflict ?? npm.specifier].filter(Boolean).join(' ');
  return new PackedInstallFailure({ code, detail });
}

function command(
  { executable, args, cwd }: { executable: string; args: string[]; cwd: string }, { extraEnv = {} }: { extraEnv?: Record<string, string> } = {},
): Promise<string> {
  const env = { ...process.env, ...extraEnv };
  for (const key of ['NODE_PATH', 'NODE_OPTIONS', 'NPM_CONFIG_PREFIX', 'npm_config_prefix']) delete env[key];
  return new Promise((resolve, reject) => {
    execFile(executable, args, { cwd, env, encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) reject(commandFailure({ executable, args, error, stdout, stderr }));
        else resolve(stdout);
      });
  });
}

function publishedPackages({ root, archiveDir }: { root: string; archiveDir: string }): Map<string, Published> {
  return new Map([...discoverJiniPackages({ workspaceRoot: root })].flatMap(([name, entry]) => {
    if (entry.pkg.private === true) return [];
    const { version } = entry.pkg;
    if (!version) throw new PackedInstallFailure({ code: 'PUBLISHED_VERSION_MISSING', detail: name });
    return [[name, { entry, name, version, archive: join(archiveDir, tarballFileName({ name, version })) }] as const];
  }));
}

function declaredImports({ manifest }: { manifest: WorkspaceManifest }): ReadonlySet<string> {
  return new Set([manifest.name, ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})]);
}

function undeclaredSibling(
  { file, source, declared }: { file: string; source: string; declared: ReadonlySet<string> },
): string | undefined {
  if (!source.includes('@jini-ai/')) return undefined;
  for (const ref of runtimeImportReferences({ compiler: ts, file, source })) {
    if (ref.typeOnly) continue;
    const name = /^(@jini-ai\/[\w.-]+)(?:\/|$)/u.exec(ref.specifier)?.[1];
    if (name && !declared.has(name)) return name;
  }
  return undefined;
}

/** Check the importing archive's declarations before npm hoisting can hide a missing dependency. */
export function assertPackedSiblingImports(
  { manifest, packedPaths, readSource }: {
    manifest: WorkspaceManifest; packedPaths: readonly string[]; readSource: (file: string) => string;
  },
): void {
  const declared = declaredImports({ manifest });
  for (const file of packedPaths) {
    if (!file.startsWith('package/') || !/\.[cm]?js$/u.test(file)) continue;
    const missing = undeclaredSibling({ file, source: readSource(file), declared });
    if (!missing) continue;
    const detail = `${safeExport({ value: './' + file.slice('package/'.length) })} imports ${missing} without a direct dependency or peer`;
    throw new PackedInstallFailure({ code: 'UNDECLARED_SIBLING_IMPORT', detail });
  }
}

async function repack(
  { published, packages, scratch, raw }: {
    published: Published; packages: ReadonlyMap<string, Published>; scratch: string; raw: string;
  },
): Promise<Packed> {
  const staging = mkdtempSync(join(scratch, 'archive-'));
  try {
    await command({ executable: 'tar', args: ['-xzf', raw, '-C', staging], cwd: scratch });
    const manifestFile = join(staging, 'package/package.json');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as WorkspaceManifest;
    const paths = (await command({ executable: 'tar', args: ['-tzf', raw], cwd: scratch })).trim().split('\n');
    assertPackedExports({ manifest, packedPaths: paths });
    assertPackedSiblingImports({ manifest, packedPaths: paths, readSource: file => readFileSync(join(staging, file), 'utf8') });
    writeFileSync(manifestFile, JSON.stringify(rewritePackedDependencies({ manifest, siblings: packages })));
    await command({ executable: 'tar', args: ['-czf', published.archive, '-C', staging, 'package'], cwd: scratch });
    return { ...published, manifest, paths };
  } finally { rmSync(staging, { recursive: true, force: true }); }
}

async function pack(
  { published, packages, npm }: {
    published: Published; packages: ReadonlyMap<string, Published>; npm: Npm;
  },
  { staged }: { staged?: string } = {},
): Promise<Packed> {
  const { scratch } = npm;
  if (staged !== undefined) {
    const raw = stagedCheckArchive(staged, published);
    return repack({ published, packages, scratch, raw });
  }
  const args = ['pack', '--offline', '--ignore-scripts', '--json', ...npm.args, '--pack-destination', scratch];
  const { filename } = parseNpmPackJson({ stdout: await command({ executable: 'npm', args, cwd: published.entry.dir }) });
  // npm pack retains workspace protocols. Rewrite only their install locators, never the set of declared dependencies.
  const raw = join(scratch, filename);
  try { return await repack({ published, packages, scratch, raw }); }
  finally { rmSync(raw, { force: true }); }
}

function assertNoAncestorModules({ consumer }: { consumer: string }): void {
  let parent = dirname(realpathSync(consumer));
  for (;;) {
    if (existsSync(join(parent, 'node_modules'))) {
      throw new PackedInstallFailure({ code: 'ANCESTOR_NODE_MODULES', detail: 'Packed consumers must not inherit a parent node_modules' });
    }
    if (parent === parse(parent).root) return;
    parent = dirname(parent);
  }
}

async function install(
  { packed, consumer, packages, npm, peers, subpath }: AuditCandidate & {
    consumer: string; peers: readonly string[]; subpath: string | undefined;
  },
): Promise<void> {
  assertNoAncestorModules({ consumer });
  const dependencies = packedRetryDependencies({ manifest: packed.manifest, peers, siblings: packages }, subpath === undefined ? {} : { subpath });
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module', dependencies }));
  // On the first pass: only this archive is a root request. npm resolves required peers and dependencies on their merits,
  // with no optional peers requested and no test/dev dependencies or package lifecycle hooks.
  // A declared React host is no longer the only possible additional root request. Retries supply the entry's documented peers.
  const args = ['install', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts', '--legacy-peer-deps=false', '--package-lock=true',
    ...npm.args, packed.archive];
  await command({ executable: 'npm', args, cwd: consumer });
  const lock = JSON.parse(readFileSync(join(consumer, 'package-lock.json'), 'utf8')) as { packages?: Record<string, { resolved?: string }> };
  if (!lock.packages) throw new PackedInstallFailure({ code: 'MISSING_INSTALL_INVENTORY' });
  assertLocalPackedSiblings({ consumer, installed: lock.packages, archives: packages });
}

async function probeNodeExports(
  { consumer, packed, peers, subpaths }: { consumer: string; packed: Packed; peers: readonly string[]; subpaths: readonly string[] },
): Promise<ProbeFailure[]> {
  cpSync(probe, join(consumer, 'probe.mjs'));
  const { manifest } = packed;
  const entries = subpaths.map(subpath => {
    const electron = isPackedElectronAsset({ manifest, subpath });
    const native = isPackedNativeAsset({ manifest, subpath });
    return { subpath, require: hasRequireExport({ manifest, subpath }), electron, native,
      asset: electron || native || isPackedBrowserAsset({ manifest, subpath }) || isPackedPayloadAsset({ manifest, subpath }) };
  });
  const blocked = blockedPackedPeers({ manifest, peers });
  writeFileSync(join(consumer, 'probe-input.json'), JSON.stringify({ name: packed.name, entries, blocked }));
  await command({ executable: process.execPath, args: ['--no-global-search-paths', 'probe.mjs'], cwd: consumer });
  const report = join(consumer, 'probe-result.json');
  if (!existsSync(report)) throw new PackedInstallFailure({ code: 'INCOMPLETE_IMPORT_PROBE' });
  return JSON.parse(readFileSync(report, 'utf8')) as ProbeFailure[];
}

async function probeExports(
  { consumer, packed, peers, subpaths }: { consumer: string; packed: Packed; peers: readonly string[]; subpaths: readonly string[] },
): Promise<ProbeFailure[]> {
  const browser: string[] = [];
  const node: string[] = [];
  for (const subpath of subpaths) {
    const group = isPackedBrowserModule({ manifest: packed.manifest, subpath }) ? browser : node;
    group.push(subpath);
  }
  const failures = node.length ? await probeNodeExports({ consumer, packed, peers, subpaths: node }) : [];
  const blocked = blockedPackedPeers({ manifest: packed.manifest, peers });
  for (const subpath of browser) {
    writeFileSync(join(consumer, 'probe-active.txt'), subpath);
    failures.push(...probePackedBrowserImport({ consumer, name: packed.name, subpath }, { blocked }));
  }
  return failures;
}

function probeLocation({ consumer }: { consumer: string }): string {
  const path = join(consumer, 'probe-active.txt');
  if (!existsSync(path)) return '(bootstrap)';
  return safeExport({ value: readFileSync(path, 'utf8').trim() });
}

function reportFailure(
  { name, phase, entry, err }: { name: string; phase: Phase; entry: string; err: unknown },
): void {
  if (err instanceof PackedExportsError) {
    const targets = err.targets.slice(0, 5).map(value => safeExport({ value })).join(', ');
    console.error(`${name} [${phase}] ${err.problem}: ${targets}`);
    return;
  }
  const label = describeErrorForLog({ err });
  const details = err instanceof PackedInstallFailure ? [`[${err.code}]`, err.detail].filter(Boolean).join(' ') : '';
  console.error([`${name} [${phase}] ${entry}: ${label}`, details].filter(Boolean).join(' '));
}

async function probeConsumer(
  { candidate, group }: { candidate: AuditCandidate; group: PackedProbeRetry },
): Promise<ProbeFailure[] | undefined> {
  const { packed, npm } = candidate;
  const { peers, subpaths } = group;
  const consumer = mkdtempSync(join(npm.scratch, 'consumer-'));
  let phase: Phase = 'install';
  try {
    await install({ ...candidate, consumer, peers, subpath: subpaths[0] });
    phase = 'probe';
    return await probeExports({ consumer, packed, peers, subpaths });
  } catch (err) {
    const entry = phase === 'probe' ? probeLocation({ consumer }) : safeExport({ value: peers.length ? subpaths[0] : '.' });
    reportFailure({ name: packed.name, phase, entry, err });
    return undefined;
  } finally { rmSync(consumer, { recursive: true, force: true }); }
}

type PackedProbeRetry = { peers: string[]; subpaths: string[] };

function retryPeers(
  { manifest, subpath }: { manifest: PackedInstallManifest; subpath: string },
): string[] {
  // ESM only reports the first absent import, so install the other peers declared for this same entry too.
  return Object.keys(manifest.jini?.optionalPeerEntries ?? {}).filter(peer => allowsMissingPackedPeer({ manifest, subpath, peer })).sort();
}

export function planPackedProbeRetries(
  { manifest, failures }: { manifest: PackedInstallManifest; failures: readonly ProbeFailure[] },
): { failed: ProbeFailure[]; retries: PackedProbeRetry[] } {
  const failed: ProbeFailure[] = [];
  const groups = new Map<string, PackedProbeRetry>();
  for (const failure of failures) {
    const { subpath, peer, present } = failure;
    if (!peer || !allowsMissingPackedPeer({ manifest, subpath, peer, present: present === true })) {
      failed.push(failure);
      continue;
    }
    const peers = retryPeers({ manifest, subpath });
    const ranges = manifest.jini?.optionalPeerRanges?.[subpath];
    const key = JSON.stringify(peers.map(name => [name, ranges?.[name] ?? manifest.peerDependencies?.[name]]));
    // Reuse a consumer only for identical peer sets, not across unrelated opt-ins.
    // Different declared ranges also require separate consumers, even when the peer names match.
    const group = groups.get(key) ?? { peers, subpaths: [] };
    if (!group.subpaths.includes(subpath)) group.subpaths.push(subpath);
    groups.set(key, group);
  }
  return { failed, retries: [...groups.values()] };
}

export async function verifyPackedProbe(
  { manifest, failures, retry }: {
    manifest: PackedInstallManifest; failures: readonly ProbeFailure[]; retry: (group: PackedProbeRetry) => Promise<ProbeFailure[]>;
  },
): Promise<ProbeFailure[]> {
  const { failed, retries } = planPackedProbeRetries({ manifest, failures });
  // The second probe must pass outright. Another missing peer is not a reason to waive it.
  // Keep retries inside their package's worker so optional peers cannot multiply the install limit.
  for (const group of retries) failed.push(...await retry(group));
  return failed;
}

async function audit(candidate: AuditCandidate): Promise<boolean> {
  const { packed: { name, manifest, paths } } = candidate;
  let subpaths: string[];
  try { subpaths = packedImportPaths({ manifest, packedPaths: paths }); }
  catch (err) { reportFailure({ name, phase: 'probe', entry: '(exports)', err }); return false; }
  const initial = await probeConsumer({ candidate, group: { peers: [], subpaths } });
  if (!initial) return false;
  let retryCompleted = true;
  const failures = await verifyPackedProbe({ manifest, failures: initial, retry: async group => {
    const result = await probeConsumer({ candidate, group });
    if (!result) retryCompleted = false;
    return result ?? [];
  } });
  for (const failure of failures) console.error(`${name} [probe] ${probeFailureDescription(failure)}`);
  return retryCompleted && failures.length === 0;
}

async function installWithPnpm({ packed, packages, npm }: AuditCandidate, consumer: string): Promise<void> {
  assertNoAncestorModules({ consumer });
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  const args = pnpmInstallArgs({ archive: packed.archive, scratch: npm.scratch, ...npm.config });
  await command({ executable: 'pnpm', args, cwd: consumer }, { extraEnv: pnpmEnv({ scratch: npm.scratch }) });
  const installed = pnpmInstalledPackages({ lock: readFileSync(join(consumer, 'pnpm-lock.yaml'), 'utf8') });
  assertLocalPackedSiblings({ consumer, installed, archives: packages });
}

/** Use the archive as an app would, from a fresh folder for each package manager. */
async function auditUse(candidate: AuditCandidate): Promise<boolean> {
  const { packed: { name, manifest }, npm } = candidate;
  const use = packedUses.get(name);
  if (!use) return true;
  let passed = true;
  for (const manager of ['npm', 'pnpm'] as const) {
    const consumer = mkdtempSync(join(npm.scratch, `${manager}-use-`));
    let phase: Phase = 'install';
    try {
      if (manager === 'npm') await install({ ...candidate, consumer, peers: [], subpath: undefined });
      else await installWithPnpm(candidate, consumer);
      phase = 'use';
      await use({ consumer, dependencies: manifest.dependencies ?? {} },
        { runNode: args => command({ executable: process.execPath, args: ['--no-global-search-paths', ...args], cwd: consumer }) });
    } catch (err) {
      reportFailure({ name, phase, entry: `(${manager} consumer)`, err });
      passed = false;
    } finally { rmSync(consumer, { recursive: true, force: true }); }
  }
  return passed;
}

function npmConfig({ scratch }: { scratch: string }): Npm {
  const user = join(scratch, 'user.npmrc');
  const global = join(scratch, 'global.npmrc');
  for (const path of [user, global]) writeFileSync(path, '');
  // A fresh tree and lock can still resolve missing registry content from a shared npm cache.
  return { scratch, config: { user, global }, args: [...isolatedNpmArgs({ user, global }), '--cache', join(scratch, 'npm-cache')] };
}

async function packCandidates(
  { names, packages, npm }: { names: readonly string[]; packages: ReadonlyMap<string, Published>; npm: Npm },
  options: { staged?: string } = {},
): Promise<Map<string, Packed>> {
  const packed = new Map<string, Packed>();
  await forEachLimited(names, 3, async name => {
    try { packed.set(name, await pack({ published: packages.get(name)!, packages, npm }, options)); }
    catch (err) { reportFailure({ name, phase: 'pack', entry: '(archive)', err }); }
  });
  return packed;
}

/** Pass package names to probe just those consumers while still staging their required local closure. */
export async function checkPackedInstall(
  { root, names }: { root: string; names: readonly string[] },
  options: { staged?: string } = {},
): Promise<boolean> {
  // Do not trust TMPDIR here: it may point at a workspace with hoisted dependencies.
  const scratch = mkdtempSync('/tmp/jini-packed-install-');
  try {
    const archiveDir = join(scratch, 'archives');
    mkdirSync(archiveDir);
    const packages = publishedPackages({ root, archiveDir });
    const selected = names.length ? [...new Set(names)] : [...packages.keys()];
    const manifests = new Map([...packages].map(([name, { entry }]) =>
      [name, { ...entry.pkg, name } as WorkspaceManifest] as const));
    if (!selected.length || selected.some(name => !packages.has(name))) {
      throw new PackedInstallFailure({ code: 'UNKNOWN_PACKAGE_SELECTION', detail: 'Use a publishable workspace package name' });
    }
    const npm = npmConfig({ scratch });
    const closure = packedSiblingClosure({ selected, manifests });
    // Finish the whole closure once before any consumer resolves a sibling archive.
    const packed = await packCandidates({ names: closure, packages, npm }, options);
    let passed = packed.size === closure.length;
    await forEachLimited(selected, 3, async name => {
      const packageInfo = packed.get(name);
      if (!packageInfo) { passed = false; return; }
      const candidate = { packed: packageInfo, npm, packages };
      if (!await audit(candidate)) passed = false;
      if (!await auditUse(candidate)) passed = false;
    });
    return passed;
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

async function main(): Promise<void> {
  try {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const staged = process.env.RELEASE_ARCHIVES;
    if (!await checkPackedInstall({ root, names: process.argv.slice(2) }, staged === undefined ? {} : { staged })) {
      process.exitCode = 1;
    }
  } catch (err) {
    reportFailure({ name: 'packed-install', phase: 'pack', entry: '(harness setup)', err });
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) void main();
