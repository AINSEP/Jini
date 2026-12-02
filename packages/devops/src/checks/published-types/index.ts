import { escapeRegExp } from '@jini-ai/core/text';
import path from 'node:path';
import type { CheckLoggerPort, FilesystemPort, PackageInstallerPort, ProcessRequest, ProcessResult, ProcessRunnerPort } from '../ports.js';
export type { FilesystemPort, PackageInstallerPort, ProcessRequest, ProcessResult, ProcessRunnerPort } from '../ports.js';

export interface DependencyManifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  overrides?: Record<string, unknown>;
}

interface ProjectBase { key: string; directory: string; manifestPath: string }
export interface LinksProject extends ProjectBase { mode: 'links' }
export interface CompileProject extends ProjectBase {
  mode: 'drift' | 'published';
  /** Must be a closer source ancestor than the real install; the host owns this assertion. */
  shadowAnchor: string;
  /** Existing writable scratch parent; unique temporary directories prevent run collisions. */
  scratchParent: string;
  prerequisites: readonly ProcessRequest[];
  /** Runs against the real project config; the library never substitutes tsconfig paths. */
  compiler: ProcessRequest;
}
export type PublishedTypesProject = LinksProject | CompileProject;
export type PublishedTypesStatus = 'pass' | 'skipped' | 'linked' | 'drift' | 'install-error' | 'prerequisite-error' | 'typecheck-error' | 'operation-error';
export interface PublishedTypesResult {
  projectKey: string;
  status: PublishedTypesStatus;
  versions: Readonly<Record<string, string>>;
  linkedPackages: readonly string[];
  diagnostics: readonly string[];
  baselineDiagnostics: readonly string[];
  output: string;
}
export interface PublishedTypesReport { ok: boolean; projects: readonly PublishedTypesResult[] }

function validateScope(scope: string): void {
  if (!/^@[a-z0-9][a-z0-9._-]*$/.test(scope)) throw new TypeError('scope must be an npm scope such as @example');
}

function scopedPackagePattern({ scope }: { scope: string }): RegExp {
  return new RegExp(`^${escapeRegExp({ text: scope })}/[a-z0-9][a-z0-9._-]*$`);
}

/** Pins must name packages inside the checked scope; anything else is a caller error, not a project failure. */
function validatePins({ pins, scope }: {
  pins: Readonly<Record<string, string>>;
  scope: string;
}): void {
  const name = scopedPackagePattern({ scope });
  for (const pinned of Object.keys(pins)) if (!name.test(pinned)) throw new TypeError(`pin outside scope ${scope}: ${pinned}`);
}

/** Select registry-resolved dependencies from the required scope; explicit local specs are exempt. */
export function registryDependencies({ manifest, scope }: { manifest: DependencyManifest; scope: string }, _optional: Record<string, never> = {}): Record<string, string> {
  validateScope(scope);
  const dependencies: Record<string, string> = {};
  const pattern = scopedPackagePattern({ scope });
  for (const [name, spec] of Object.entries({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies, ...manifest.devDependencies })) {
    if (!name.startsWith(`${scope}/`) || /^(file:|workspace:|link:)/.test(spec)) continue;
    if (!pattern.test(name)) throw new TypeError(`invalid dependency name: ${name}`);
    dependencies[name] = spec;
  }
  return dependencies;
}

/** Split compiler output into whole diagnostics; wrapped details stay attached to their first line. */
export function parseDiagnosticBlocks({ output }: { output: string }, _optional: Record<string, never> = {}): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  for (const line of output.replace(/\r\n/g, '\n').split('\n')) {
    const startsDiagnostic = /^\S.*\(\d+,\d+\): error TS\d+:/.test(line) || /^error TS\d+:/.test(line);
    if (startsDiagnostic) {
      if (current.length) blocks.push(current.join('\n').trimEnd());
      current = [line];
      continue;
    }
    // Continuation lines belong to the open diagnostic; lines before the first one are dropped.
    if (current.length) current.push(line);
  }
  if (current.length) blocks.push(current.join('\n').trimEnd());
  return blocks;
}

function emptyResult(projectKey: string, status: PublishedTypesStatus, output = ''): PublishedTypesResult {
  return { projectKey, status, output, versions: {}, linkedPackages: [], diagnostics: [], baselineDiagnostics: [] };
}
function combined(result: ProcessResult): string { return `${result.stdout}${result.stderr}`; }

function checkLinks(project: LinksProject, deps: Record<string, string>, fs: FilesystemPort): PublishedTypesResult {
  const linkedPackages = Object.keys(deps).filter((name) => {
    const location = path.join(project.directory, 'node_modules', name);
    // lstat also sees broken symlinks; exists() alone does not.
    try { return fs.isSymbolicLink({ path: location }); }
    catch (error) {
      if (isMissingPath(error)) return false;
      throw error;
    }
  });
  return { ...emptyResult(project.key, linkedPackages.length ? 'linked' : 'pass'), linkedPackages };
}

function isMissingPath(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

/** Acquire ownership before copying. Existing scope directories are never removed or replaced. */
function createShadow(project: CompileProject, source: string, scope: string, fs: FilesystemPort): () => void {
  const nodeModules = path.join(project.shadowAnchor, 'node_modules');
  const scopeDir = path.join(nodeModules, scope);
  const parentExisted = fs.exists({ path: nodeModules });
  if (parentExisted && fs.isSymbolicLink({ path: nodeModules })) throw new Error('shadow node_modules must not be a symlink');
  if (!parentExisted) fs.createDirectory({ path: nodeModules });
  let scopeOwned = false;
  const cleanup = () => {
    if (scopeOwned) fs.removeDirectory({ path: scopeDir });
    // Preserve any entries another process added while the compiler ran.
    if (!parentExisted && fs.readDirectory({ path: nodeModules }).length === 0) fs.removeDirectory({ path: nodeModules });
  };
  try {
    fs.createDirectory({ path: scopeDir });
    scopeOwned = true;
    fs.copyDirectory({ source, destination: scopeDir });
    return cleanup;
  } catch (error) {
    cleanup();
    throw error;
  }
}

function evaluateCompile({ projectKey, mode, registry, baseline, versions }: {
  projectKey: string; mode: CompileProject["mode"]; registry: ProcessResult; baseline: ProcessResult; versions: Record<string, string>;
}): PublishedTypesResult {
  const output = combined(registry);
  const baselineDiagnostics = parseDiagnosticBlocks({ output: combined(baseline) });
  const diagnostics = parseDiagnosticBlocks({ output });
  const base = { ...emptyResult(projectKey, 'pass', output), versions, diagnostics, baselineDiagnostics };
  if (registry.exitCode === 0) return base;
  if (mode === 'published' || registry.exitCode === null || diagnostics.length === 0) return { ...base, status: 'typecheck-error' };
  // A broken baseline is not valid evidence for suppressing registry failures.
  if (baseline.exitCode === null || (baseline.exitCode !== 0 && baselineDiagnostics.length === 0)) return { ...base, status: 'typecheck-error' };
  // Only diagnostics absent from the local run count as registry drift. Diagnostics already present locally represent pre-existing project failures.
  const known = new Set(baselineDiagnostics);
  const drift = diagnostics.filter((block) => !known.has(block));
  return { ...base, status: drift.length ? 'drift' : 'pass', diagnostics: drift };
}

/** Run prerequisites in order; the first failing result stops the sequence. */
async function failedPrerequisite({ project, runner }: { project: CompileProject; runner: ProcessRunnerPort }): Promise<ProcessResult | undefined> {
  for (const command of project.prerequisites) {
    const result = await runner.run(command);
    if (result.exitCode !== 0) return result;
  }
  return undefined;
}

/** A linked scope or scoped package would let local sources masquerade as registry packages. */
function assertUnlinkedScope({ source, fs }: { source: string; fs: FilesystemPort }): void {
  if (fs.isSymbolicLink({ path: source })) throw new Error('installed scope must not be linked');
  for (const entry of fs.readDirectory({ path: source })) {
    if (fs.isSymbolicLink({ path: path.join(source, entry) })) throw new Error(`installed scoped package is linked: ${entry}`);
  }
}

/** Reads the exact installed version of each package from a scratch install, for reporting. */
function installedVersions({ scratch, deps, fs }: { scratch: string; deps: Record<string, string>; fs: FilesystemPort }): Record<string, string> {
  const versions: Record<string, string> = {};
  for (const name of Object.keys(deps)) {
    const pkg = JSON.parse(fs.readText({ path: path.join(scratch, 'node_modules', name, 'package.json') })) as { version: string };
    versions[name] = pkg.version;
  }
  return versions;
}

/** Pins apply to compile projects only: a links project inspects what the host installed. */
function projectDependencies({ project, manifest, scope, pins }: { project: PublishedTypesProject; manifest: DependencyManifest; scope: string; pins: Readonly<Record<string, string>> }): Record<string, string> {
  return { ...registryDependencies({ manifest, scope }), ...(project.mode === 'links' ? {} : pins) };
}

async function checkCompile({ project, manifest, deps, scope, fs, runner, installer, keepScratch }: {
  project: CompileProject;
  manifest: DependencyManifest;
  deps: Record<string, string>;
  scope: string;
  fs: FilesystemPort;
  runner: ProcessRunnerPort;
  installer: PackageInstallerPort;
  keepScratch: boolean;
}): Promise<PublishedTypesResult> {
  if (Object.keys(deps).length === 0) return emptyResult(project.key, 'skipped', 'no registry-resolved scoped dependencies');
  const failed = await failedPrerequisite({ project, runner });
  if (failed) return emptyResult(project.key, 'prerequisite-error', combined(failed));
  const scratch = fs.createTempDirectory({ parent: project.scratchParent, prefix: 'published-types-' });
  try {
    // Keep the project's scoped npm overrides so the scratch install resolves the same graph as the project's own install. The scoped `$` references resolve against the dependencies declared in the scratch manifest.
    const overrides = Object.fromEntries(Object.entries(manifest.overrides ?? {}).filter(([name]) => name.startsWith(`${scope}/`)));
    fs.writeText({ path: path.join(scratch, 'package.json'), text: JSON.stringify({ name: 'published-types-scratch', private: true, dependencies: deps, overrides }, null, 2) });
    const installed = await installer.install({ directory: scratch });
    if (installed.exitCode !== 0) return emptyResult(project.key, 'install-error', combined(installed));
    const source = path.join(scratch, 'node_modules', scope);
    assertUnlinkedScope({ source, fs });
    const versions = installedVersions({ scratch, deps, fs });
    // Run the baseline before creating the shadow so ordinary module resolution sees the project's real install. The second compile then measures the registry install against that baseline.
    const baseline = project.mode === 'drift' ? await runner.run(project.compiler) : { exitCode: 0, stdout: '', stderr: '' };
    // Shadow the whole installed scope so imports of hoisted transitive packages cannot fall through to a linked checkout and produce a mixed registry/local typecheck.
    // Copy the entire installed scope, including hoisted transitive packages.
    const cleanup = createShadow(project, source, scope, fs);
    let registry: ProcessResult;
    try { registry = await runner.run(project.compiler); }
    finally { cleanup(); }
    return evaluateCompile({ projectKey: project.key, mode: project.mode, registry, baseline, versions });
  } finally {
    // Clean up the scratch install on success or failure so the check leaves nothing behind, unless the caller explicitly requests it for debugging.
    if (!keepScratch) fs.removeDirectory({ path: scratch });
  }
}

/**
 * Check projects sequentially so overlapping source trees cannot see each other's shadows.
 * Ports never exit the host process. Operational failures remain failures, including cleanup errors.
 */
export async function check({ projects, scope, fs, runner, installer }: {
  projects: readonly PublishedTypesProject[]; scope: string; fs: FilesystemPort; runner: ProcessRunnerPort; installer: PackageInstallerPort;
}, { logger, pins = {}, keepScratch = false }: {
  logger?: CheckLoggerPort;
  /** Registry specs that add to or replace the manifest's scoped dependencies for compile projects (e.g. to prove the gate fails on a known-bad version). */
  pins?: Readonly<Record<string, string>>;
  /** Leave each scratch install on disk for inspection instead of removing it. */
  keepScratch?: boolean;
} = {}): Promise<PublishedTypesReport> {
  validateScope(scope);
  validatePins({ pins, scope });
  if (projects.length === 0) throw new TypeError('at least one project is required');
  const results: PublishedTypesResult[] = [];
  for (const project of projects) {
    let result: PublishedTypesResult;
    try {
      const manifest = JSON.parse(fs.readText({ path: project.manifestPath })) as DependencyManifest;
      const deps = projectDependencies({ project, manifest, scope, pins });
      result = project.mode === 'links' ? checkLinks(project, deps, fs) : await checkCompile({ project, manifest, deps, scope, fs, runner, installer, keepScratch });
    } catch (error) {
      result = emptyResult(project.key, 'operation-error', error instanceof Error ? error.message : String(error));
    }
    results.push(result);
    logger?.log({ projectKey: project.key, status: result.status, message: result.output });
  }
  return { ok: results.every((result) => result.status === 'pass' || result.status === 'skipped'), projects: results };
}

export interface TypecheckLog extends ProcessResult { projectKey: string }
export interface TypecheckDiagnosis { ok: boolean; failures: readonly (TypecheckLog & { hits: readonly string[] })[] }

/** Diagnose captured CI results for the supplied scope without reading files or running commands. */
export function diagnosePublishedTypes({ scope, logs }: { scope: string; logs: readonly TypecheckLog[] }, _optional: Record<string, never> = {}): TypecheckDiagnosis {
  validateScope(scope);
  const escapedScope = escapeRegExp({ text: scope });
  // tsc wraps a module specifier in its own single quotes around the source's double quotes ('"@scope/pkg"'), so match one or two quote characters on each side.
  const missingExport = new RegExp(`Module ["']{1,2}${escapedScope}/[^"']+["']{1,2} has no exported member ["']([^"']+)["']`, 'g');
  const missingModule = new RegExp(`Cannot find module ["']{1,2}(${escapedScope}/[^"']+)["']{1,2} or its corresponding type declarations`, 'g');
  const failures = logs.filter((log) => log.exitCode !== 0).map((log) => {
    // Scan the raw combined stdout and stderr from each failed `tsc` run. Return a description for every signature hit, including duplicates. Work is linear in the captured output.
    const text = combined(log);
    const hits = [
      ...[...text.matchAll(missingExport)].map((match) => `missing export '${match[1]}'`),
      ...[...text.matchAll(missingModule)].map((match) => `missing module '${match[1]}'`),
    ];
    return { ...log, hits };
  });
  return { ok: failures.length === 0, failures };
}
