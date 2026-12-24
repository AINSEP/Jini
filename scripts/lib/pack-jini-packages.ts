/**
 * scripts/lib/pack-jini-packages.ts
 *
 * Shared core behind `scripts/health-boot.ts` and `scripts/pack-for-external-use.ts`: discover
 * every real `@jini-ai/*` workspace package, compute a dependency-first build/pack order for some
 * root set of them, build each, and `pnpm pack` + rewrite each tarball's own `package.json` so its
 * `@jini-ai/*` dependencies point at sibling tarballs by `file:` path instead of the plain resolved
 * semver `pnpm pack` bakes in for a `workspace:*` dependency — unresolvable against the real npm
 * registry, since these packages are never actually published there from a `workspace:*` pin.
 *
 * Extracted from `health-boot.ts` (2026-07-23) rather than duplicated, once a second caller
 * (`pack-for-external-use.ts`) needed the identical build/pack/rewrite behavior against a
 * persistent output directory instead of a scratch one that gets deleted after boot-proving.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface PackageJson {
  readonly name?: string;
  readonly version?: string;
  readonly dependencies?: Record<string, string>;
  readonly scripts?: Record<string, string>;
  readonly [key: string]: unknown;
}

export interface JiniPackageEntry {
  readonly dir: string;
  readonly pkg: PackageJson;
}

/** Refuse retired per-plugin packages before any pack, build, registry or publish effects.
 * The metadata-only catalog is a library, not a plugin payload package.
 * @param required Package identity from its manifest.
 * @returns Nothing when the package is an allowed library or distribution.
 * @throws TypeError for a standalone plugin wrapper.
 * @example assertJiniPackagePublicationAllowed({ name: '@jini-ai/agent-plugins' });
 * @complexity O(n) in the package name; no effects.
 * @overallScore 100
 */
export function assertJiniPackagePublicationAllowed(
  required: { name: string }, _options: Record<string, never> = {},
): void {
  if (required.name.startsWith('@jini-ai/plugin-') && required.name !== '@jini-ai/plugin-catalog') {
    throw new TypeError(`${required.name}: standalone plugin packages are retired; use @jini-ai/agent-plugins or @jini-ai/provider-plugins subpaths`);
  }
}

export function readPackageJson({ dir }: { dir: string }, _optional: Record<string, never> = {}): PackageJson {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as PackageJson;
}

export function jiniDependencyNames(pkg: PackageJson, _optional: Record<string, never> = {}): string[] {
  return Object.keys(pkg.dependencies ?? {}).filter((name) => name.startsWith('@jini-ai/'));
}

/** The exact filename `npm pack`/`pnpm pack` produce for a scoped package: `@jini-ai/core@0.0.0` -> `jini-core-0.0.0.tgz`. */
export function tarballFileName({ name, version }: { name: string; version: string }, _optional: Record<string, never> = {}): string {
  return `${name.replace(/^@/, '').replace(/\//g, '-')}-${version}.tgz`;
}

/** Guards also inspect packages outside the release selection. Only the root archives can be uploaded. */
export function stagedCheckArchive(directory: string, identity: { name: string; version: string }): string {
  const filename = tarballFileName(identity);
  const pending = join(directory, filename);
  return existsSync(pending) ? pending : join(directory, 'check-only', filename);
}

/**
 * The `packages:` globs of `pnpm-workspace.yaml`, the one list of what is a workspace package.
 * Only the two shapes the file uses are supported — `dir/*` (one level) and a literal path — and
 * anything else throws, so a new glob shape can't silently drop packages from publishing.
 */
export function workspacePackageGlobs({ workspaceRoot }: { workspaceRoot: string }, _optional: Record<string, never> = {}): string[] {
  const lines = readFileSync(join(workspaceRoot, 'pnpm-workspace.yaml'), 'utf8').split('\n');
  const start = lines.findIndex((line) => /^packages:\s*$/.test(line));
  if (start === -1) throw new Error('pack-jini-packages: pnpm-workspace.yaml has no top-level "packages:" list');
  const globs: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const item = /^\s+-\s+(.+?)\s*$/.exec(line);
    if (!item) break;
    globs.push(item[1]!.replace(/^(['"])(.*)\1$/, '$2'));
  }
  return globs;
}

function isSupportedWorkspaceGlob(glob: string): boolean {
  return !glob.startsWith('!') && !/[*?{[]/.test(glob.replace(/\/\*$/, ''));
}

function workspacePackageDirectories(workspaceRoot: string): string[] {
  const dirs: string[] = [];
  for (const glob of workspacePackageGlobs({ workspaceRoot })) {
    if (!isSupportedWorkspaceGlob(glob)) {
      throw new Error(`pack-jini-packages: unsupported pnpm-workspace.yaml glob "${glob}" — only "dir/*" and literal paths`);
    }
    if (!glob.endsWith('/*')) {
      dirs.push(join(workspaceRoot, glob));
      continue;
    }
    const parent = join(workspaceRoot, glob.slice(0, -2));
    if (!existsSync(parent)) continue;
    dirs.push(...readdirSync(parent, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => join(parent, entry.name)));
  }
  return dirs;
}

/**
 * Discovers every real `@jini-ai/*` package in the workspace from `pnpm-workspace.yaml`'s globs —
 * never a hardcoded list. Nested members such as `packages/<family>/<domain>` are found because the
 * workspace file lists them; a one-level `packages/*` scan never saw them, so they never published.
 * Private packages are included (dependency closures need them); publish paths filter them out.
 */
export function discoverJiniPackages({ workspaceRoot }: { workspaceRoot: string }, _optional: Record<string, never> = {}): Map<string, JiniPackageEntry> {
  const dirs = workspacePackageDirectories(workspaceRoot);
  const registry = new Map<string, JiniPackageEntry>();
  for (const dir of dirs) {
    if (!existsSync(join(dir, 'package.json'))) continue;
    const pkg = readPackageJson({ dir });
    if (pkg.name && pkg.private !== true) assertJiniPackagePublicationAllowed({ name: pkg.name });
    if (pkg.name?.startsWith('@jini-ai/')) registry.set(pkg.name, { dir, pkg });
  }
  return registry;
}

/**
 * Walks the transitive `@jini-ai/*` dependency closure starting from `rootNames`, reading each
 * dependency's own `package.json` `"dependencies"` field (never a guessed/hardcoded list). Returns
 * packages in dependency-first (topological) order, since building a dependent's TypeScript
 * project requires its `@jini-ai/*` dependencies' `dist/` to already exist.
 */
export function computeClosure({ registry, rootNames }: { registry: Map<string, JiniPackageEntry>; rootNames: readonly string[] }, _optional: Record<string, never> = {}): string[] {
  const order: string[] = [];
  const visited = new Set<string>();

  function visit(name: string, chain: readonly string[]): void {
    if (visited.has(name)) return;
    if (chain.includes(name)) {
      throw new Error(`pack-jini-packages: cyclic @jini-ai/* dependency detected: ${[...chain, name].join(' -> ')}`);
    }
    const entry = registry.get(name);
    if (!entry) {
      throw new Error(`pack-jini-packages: "${name}" is a @jini-ai/* dependency but no matching workspace package was found`);
    }
    for (const dep of jiniDependencyNames(entry.pkg)) visit(dep, [...chain, name]);
    visited.add(name);
    order.push(name);
  }

  for (const name of rootNames) visit(name, []);
  return order;
}

export function catalogPublicationDependencies(name: string): readonly string[] {
  // Catalog consumers need the payload versions it lists to be available when the catalog appears.
  return name === '@jini-ai/plugin-catalog' ? ['@jini-ai/agent-plugins', '@jini-ai/provider-plugins'] : [];
}

export function publicationDependencies(registry: ReadonlyMap<string, JiniPackageEntry>, name: string): string[] {
  const { pkg } = registry.get(name)!;
  const peers = pkg.peerDependencies as Record<string, string> | undefined;
  const optional = pkg.optionalDependencies as Record<string, string> | undefined;
  const dependencies = Object.keys({ ...pkg.dependencies, ...optional, ...peers }).filter(dep => registry.has(dep));
  return [...new Set([...dependencies, ...catalogPublicationDependencies(name)])];
}

/**
 * Dependency-first over `dependencies` AND `peerDependencies`. `computeClosure` follows only
 * `dependencies` (all a build needs), which put admin ahead of the ui/cms versions it peers on and
 * chat ahead of protocol/ui: between those uploads, or for good if the run stops part-way, npm
 * would serve a package whose peer range nothing satisfies.
 */
export function publishOrder({ registry, names }: { registry: ReadonlyMap<string, JiniPackageEntry>; names: readonly string[] }): string[] {
  const order: string[] = [];
  const visited = new Set<string>();
  const visit = (name: string, chain: readonly string[]): void => {
    if (visited.has(name)) return;
    if (chain.includes(name)) throw new Error(`publish order: cyclic @jini-ai/* dependency/peer: ${[...chain, name].join(' -> ')}`);
    for (const dep of publicationDependencies(registry, name)) visit(dep, [...chain, name]);
    visited.add(name);
    order.push(name);
  };
  for (const name of names) visit(name, []);
  return order;
}

/**
 * Reads `pnpm pack --json` stdout for one package. pnpm runs the package's own `prepack`/`prepare`
 * scripts first and prints their `> @jini-ai/x prepack …` banners and output on the same stdout,
 * ahead of the JSON (e.g. `@jini-ai/plugin-catalog` regenerates its catalog on prepack). The JSON
 * itself is pretty-printed, so its opening brace is the last line that is exactly `{`; everything
 * before that line is lifecycle output and is dropped.
 */
export function parsePnpmPackJson({ stdout }: { stdout: string }, _optional: Record<string, never> = {}): { readonly filename: string } {
  const lines = stdout.split(/\r?\n/);
  const start = lines.lastIndexOf('{');
  const json = start === -1 ? stdout : lines.slice(start).join('\n');
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error(`pack-jini-packages: pnpm pack --json printed no readable JSON object. Its output began: ${JSON.stringify(stdout.slice(0, 200))}`);
  }
  const filename = (parsed as { filename?: unknown } | null)?.filename;
  if (typeof filename !== 'string') {
    throw new Error(`pack-jini-packages: pnpm pack --json printed an object with no "filename" naming the tarball: ${JSON.stringify(json.slice(0, 200))}`);
  }
  return { filename };
}

/**
 * `pnpm pack`s one package into `destDir`, then rewrites the tarball's own `package.json` so every
 * `@jini-ai/*` dependency points at its sibling tarball's file path (`file:<abs path>.tgz`). This is
 * what lets `npm install` build a real, self-contained dependency tree entirely from local
 * tarballs, with no workspace link and no dependency on any registry actually hosting `@jini-ai/*`.
 */
export function packAndRewrite(
  { name, dir, destDir, tarballPathByName }: { name: string; dir: string; destDir: string; tarballPathByName: ReadonlyMap<string, string> }, _optional: Record<string, never> = {},
): string {
  assertJiniPackagePublicationAllowed({ name });
  assertJiniPackagePublicationAllowed({ name: readPackageJson({ dir }).name ?? name });
  const raw = execFileSync('pnpm', ['pack', '--json', '--pack-destination', destDir], {
    cwd: dir,
    encoding: 'utf8',
  });
  const packed = parsePnpmPackJson({ stdout: raw });
  const expected = tarballPathByName.get(name);
  if (expected && expected !== packed.filename) {
    throw new Error(
      `pack-jini-packages: tarball filename mismatch for ${name} — expected "${expected}", pnpm produced "${packed.filename}". ` +
      'The precomputed tarball-path map is out of sync with pnpm pack\'s own naming.',
    );
  }
  const tarballPath = packed.filename;

  const stagingParent = mkdtempSync(join(tmpdir(), 'jini-pack-rewrite-'));
  try {
    const stagingPackageDir = join(stagingParent, 'package');
    execFileSync('tar', ['-xzf', tarballPath, '-C', stagingParent]);

    const packedPkgJsonPath = join(stagingPackageDir, 'package.json');
    const packedPkg = JSON.parse(readFileSync(packedPkgJsonPath, 'utf8')) as PackageJson;
    const rewrittenDeps: Record<string, string> = { ...(packedPkg.dependencies ?? {}) };
    for (const depName of Object.keys(rewrittenDeps)) {
      if (!depName.startsWith('@jini-ai/')) continue;
      const depTarball = tarballPathByName.get(depName);
      if (!depTarball) {
        throw new Error(`pack-jini-packages: ${name}'s packed dependency "${depName}" has no known tarball path`);
      }
      rewrittenDeps[depName] = `file:${depTarball}`;
    }
    writeFileSync(packedPkgJsonPath, JSON.stringify({ ...packedPkg, dependencies: rewrittenDeps }, null, 2));

    // Re-tar in place, replacing pnpm's original (workspace-version-baked) tarball.
    execFileSync('tar', ['-czf', tarballPath, '-C', stagingParent, 'package']);
  } finally {
    rmSync(stagingParent, { recursive: true, force: true });
  }

  return tarballPath;
}

function ensureClosureBuilt(
  repoRoot: string, registry: ReadonlyMap<string, JiniPackageEntry>, closure: readonly string[], builtSha?: string,
): void {
  // The hosted boot test already has this exact build. Keep local builds and every
  // prepack hook, isolated install and boot assertion on their normal paths.
  if (builtSha !== undefined && builtSha !== execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim()) {
    throw new Error('Workspace build commit mismatch');
  }
  // Build each package's TypeScript project, producing the dist/ its own "files" field packs.
  for (const name of closure) {
    const entry = registry.get(name)!;
    if (!entry.pkg.scripts?.build) continue;
    if (builtSha === undefined) execFileSync('pnpm', ['--filter', name, 'run', 'build'], { cwd: repoRoot, stdio: 'inherit' });
    else if (!existsSync(join(entry.dir, 'dist'))) throw new Error(`Missing workspace build for ${name}`);
  }
}

/**
 * Builds and packs every package in `rootNames`'s transitive `@jini-ai/*` closure into `destDir`,
 * each tarball's own dependencies rewritten to `file:` sibling paths. Returns the closure (in
 * dependency-first order) alongside each package's real tarball path — callers decide what to do
 * with the tarballs (boot-prove them and delete, as `health-boot.ts` does; or leave them in place
 * for external consumption, as `pack-for-external-use.ts` does).
 */
export function buildAndPackClosure(
  { repoRoot, rootNames, destDir }: { repoRoot: string; rootNames: readonly string[]; destDir: string },
  { builtSha }: { builtSha?: string | undefined } = {},
): { readonly closure: readonly string[]; readonly tarballPathByName: ReadonlyMap<string, string> } {
  const registry = discoverJiniPackages({ workspaceRoot: repoRoot });
  const closure = computeClosure({ registry, rootNames });

  ensureClosureBuilt(repoRoot, registry, closure, builtSha);

  // computeClosure validated every name against this private registry; these synchronous
  // build/pack loops never mutate the map, so both lookups below must succeed.
  const tarballPathByName = new Map<string, string>();
  for (const name of closure) {
    const entry = registry.get(name)!;
    const version = entry.pkg.version ?? '0.0.0';
    tarballPathByName.set(name, join(destDir, tarballFileName({ name, version })));
  }

  for (const name of closure) {
    const entry = registry.get(name)!;
    packAndRewrite({ name, dir: entry.dir, destDir, tarballPathByName });
  }

  return { closure, tarballPathByName };
}
