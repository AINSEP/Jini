import path from 'node:path';
import type { PackagingFilesystemPort, PackageResolverPort } from './ports.js';

const PACKAGE_JSON = 'package.json';

interface Manifest { name?: string; version?: string; dependencies?: Record<string, string> }
function manifest(directory: string, fs: PackagingFilesystemPort): Manifest {
  const file = path.join(directory, PACKAGE_JSON);
  return fs.exists({ path: file }) ? JSON.parse(Buffer.from(fs.read({ path: file })).toString('utf8')) as Manifest : {};
}
function safePackageName(name: string): void {
  // The bare segment starts alphanumerically, so dot-only names and traversal already fail here.
  if (!/^(?:@[a-zA-Z0-9._-]+\/)?[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) throw new Error(`Invalid package name: ${name}`);
}
export function isExcluded({ name, excluded }: { name: string; excluded: ReadonlySet<string> }, _optional: Record<string, never> = {}): boolean {
  return excluded.has(name) || excluded.has(name.replace(/\\/g, '/').split('/')[0]!);
}
export function declaredDependencies({ packageDir, fs }: { packageDir: string; fs: PackagingFilesystemPort }): string[] {
  return Object.keys(manifest(packageDir, fs).dependencies ?? {});
}
/** Host policy selects runtime edges; the planner still owns resolution/version safety. */
interface DependencyOptions {
  dependencies?: (required: { packageDir: string; fs: PackagingFilesystemPort }) => readonly string[];
}
/** Staging options: dependency policy plus where the caller already staged each supplied root. */
interface StageOptions extends DependencyOptions {
  /**
   * Root (as passed, or its real path) → the staged directory the caller copied it to. A root with an
   * entry can keep a conflicting dependency nested under that directory; a root without one has no
   * known position, so a conflict on its edges still fails closed.
   */
  rootDestinations?: ReadonlyMap<string, string>;
}
type PlannedPackage = { directory: string; version: string | undefined };
/** A root carries a destination only when the caller says where it staged it; otherwise its edges can only land at the top level. */
type QueuedPackage = { directory: string; destination?: string };
function stagedPath(outDir: string, name: string): string { return path.join(outDir, 'node_modules', name); }
function resolveDependency(required: { from: string; name: string; fs: PackagingFilesystemPort; resolver: PackageResolverPort }): string {
  const { from, name, fs, resolver } = required;
  const resolved = resolver.resolve({ fromDirectory: from, packageName: name });
  if (!resolved) throw new Error(`Unresolved production dependency: ${from} -> ${name}`);
  return fs.realpath({ path: resolved });
}
interface ClosurePlan {
  outDir: string; excluded: ReadonlySet<string>; fs: PackagingFilesystemPort; resolver: PackageResolverPort;
  /** Planned copies keyed by staged destination; one source may be planned at several destinations. */
  staged: Map<string, PlannedPackage>;
  /** Empty slots on earlier dependents' lookup paths must not acquire a conflicting version. */
  bindings: Map<string, PlannedPackage>; roots: ReadonlySet<string>; queue: QueuedPackage[];
}
/** Staged package directories from `destination` up to (excluding) the modules root, nearest first. */
function stagedAncestors(required: { outDir: string; destination: string | undefined }): string[] {
  const { outDir, destination } = required;
  const modulesDir = path.join(outDir, 'node_modules'), ancestors: string[] = [];
  for (let current = destination ?? modulesDir; current.startsWith(modulesDir + path.sep); current = path.dirname(current)) {
    if (path.basename(current) !== 'node_modules') ancestors.push(current);
  }
  return ancestors;
}
/** Where Node looks for `name` from a package staged at `destination`, nearest first, ending at the top level. */
function resolutionPath(required: { outDir: string; name: string; destination: string | undefined }): string[] {
  const { outDir, name, destination } = required;
  return [...stagedAncestors({ outDir, destination }).map(directory => path.join(directory, 'node_modules', name)), stagedPath(outDir, name)];
}
/** A planned copy, or a destination already on disk (which carries no source directory). */
function occupantAt(plan: ClosurePlan, required: { destination: string }): PlannedPackage | undefined {
  const { destination } = required;
  const planned = plan.staged.get(destination);
  if (planned || !plan.fs.exists({ path: destination })) return planned;
  return { directory: destination, version: plan.fs.exists({ path: path.join(destination, PACKAGE_JSON) }) ? manifest(destination, plan.fs).version : undefined };
}
/**
 * Flattening `name` from `directory` conflicts with an already planned copy from another directory
 * unless both carry the same known version, and with an already staged destination unless that
 * destination carries the same known version. Unversioned packages never count as the same.
 */
function compatible(required: { occupant: PlannedPackage; planned: PlannedPackage }): boolean {
  const { occupant, planned } = required;
  return occupant.directory === planned.directory || (planned.version !== undefined && occupant.version === planned.version);
}
/** npm's own position for `directory`: inside the source tree of a package staged on the dependent's path. */
function sourceLayoutPosition(plan: ClosurePlan, required: { from: QueuedPackage; directory: string }): string | undefined {
  for (const ancestor of stagedAncestors({ outDir: plan.outDir, destination: required.from.destination })) {
    const source = plan.staged.get(ancestor)?.directory;
    if (source && required.directory.startsWith(path.join(source, 'node_modules') + path.sep)) return ancestor + required.directory.slice(source.length);
  }
  return undefined;
}
function conflictError(required: { name: string; planned: PlannedPackage; from: QueuedPackage }): Error {
  const { name, planned, from } = required;
  return new Error(`Package version conflict while flattening ${name}: ${planned.directory} (${planned.version ?? 'unversioned'}) needed by ${from.directory}`);
}
/**
 * Choose where `planned` ships so Node resolves it from the dependent, or nothing when an existing
 * copy already serves it. A version that conflicts with the hoisted copy stays nested under its
 * dependent, preferring npm's own position, instead of failing or silently picking first-wins.
 * A supplied root without a caller-declared destination has no known position, so a conflict on its edges still throws.
 */
function placeDependency(plan: ClosurePlan, required: { from: QueuedPackage; name: string; planned: PlannedPackage }): string | undefined {
  const { from, name, planned } = required;
  const candidates = resolutionPath({ outDir: plan.outDir, name, destination: from.destination });
  const index = candidates.findIndex(candidate => occupantAt(plan, { destination: candidate }));
  const occupant = index < 0 ? undefined : occupantAt(plan, { destination: candidates[index]! });
  if (occupant && compatible({ occupant, planned })) {
    bindResolution(plan, { candidates, destination: candidates[index]!, planned });
    return plan.staged.has(candidates[index]!) ? undefined : candidates[index];
  }
  // Only positions nearer than the occupant are seen by Node; with no occupant, hoist like npm does.
  const open = (index < 0 ? candidates : candidates.slice(0, index)).filter(candidate => {
    const binding = plan.bindings.get(candidate);
    return !binding || compatible({ occupant: binding, planned });
  });
  const position = openPosition({ open, layout: sourceLayoutPosition(plan, { from, directory: planned.directory }), hoist: index < 0 });
  // A source already staged above the chosen spot means conflicting versions alternate down a cycle.
  if (!position || stagedAncestors({ outDir: plan.outDir, destination: path.dirname(position) }).some(ancestor => plan.staged.get(ancestor)?.directory === planned.directory)) throw conflictError({ name, planned, from });
  bindResolution(plan, { candidates, destination: position, planned });
  return position;
}
/** Record the resolved edge before later siblings can fill an empty ancestor and shadow it. */
function bindResolution(plan: ClosurePlan, required: { candidates: readonly string[]; destination: string; planned: PlannedPackage }): void {
  for (const candidate of required.candidates) {
    plan.bindings.set(candidate, required.planned);
    if (candidate === required.destination) break;
  }
}
/** npm's position when Node can see it from the dependent; otherwise the top level (`hoist`) or the dependent's own node_modules. */
function openPosition(required: { open: readonly string[]; layout: string | undefined; hoist: boolean }): string | undefined {
  const { open, layout, hoist } = required;
  if (layout && open.includes(layout)) return layout;
  return hoist ? open.at(-1) : open[0];
}
/** Add one declared dependency of `from` to the plan (validated, resolved, placed) and queue each new destination once. */
function planDependency(plan: ClosurePlan, required: { from: QueuedPackage; name: string }): void {
  const { from, name } = required;
  safePackageName(name);
  if (isExcluded({ name, excluded: plan.excluded })) return;
  const directory = resolveDependency({ from: from.directory, name, fs: plan.fs, resolver: plan.resolver });
  if (plan.roots.has(directory)) return;
  const planned = { directory, version: manifest(directory, plan.fs).version };
  const destination = placeDependency(plan, { from, name, planned });
  if (!destination) return;
  plan.staged.set(destination, planned);
  plan.queue.push({ directory, destination });
}
/** One queue entry per real root directory, carrying the caller-declared staged destination when known. O(roots). */
function rootQueue(
  { roots, fs }: { roots: readonly string[]; fs: PackagingFilesystemPort },
  { rootDestinations }: { rootDestinations?: ReadonlyMap<string, string> | undefined } = {},
): QueuedPackage[] {
  const byDirectory = new Map<string, QueuedPackage>();
  for (const root of roots) {
    const directory = fs.realpath({ path: root });
    const destination = rootDestinations?.get(root) ?? rootDestinations?.get(directory) ?? byDirectory.get(directory)?.destination;
    byDirectory.set(directory, destination === undefined ? { directory } : { directory, destination });
  }
  return [...byDirectory.values()];
}
/** Plan selected runtime edges before copying; unresolved/irreconcilable versions throw atomically.
 * Supplied roots are already owned by the caller and are never copied through a back edge.
 * A version that conflicts with the hoisted copy is staged nested under its dependent, so every
 * staged package still resolves its declared dependencies from where it sits.
 * @complexity O(packages × nesting depth + edges × ancestor depth) filesystem reads, O(packages + edges × ancestor depth) plan memory.
 * @example stageTransitiveDependencies({ roots, outDir, excluded, fs, resolver }, { rootDestinations: new Map([[root, stagedRoot]]) });
 */
export function stageTransitiveDependencies(required: {
  roots: readonly string[]; outDir: string; excluded: ReadonlySet<string>; fs: PackagingFilesystemPort; resolver: PackageResolverPort;
}, optional: StageOptions = {}): number {
  const { fs } = required;
  const queue = rootQueue({ roots: required.roots, fs }, { rootDestinations: optional.rootDestinations });
  const plan: ClosurePlan = { ...required, staged: new Map(), bindings: new Map(), roots: new Set(queue.map(entry => entry.directory)), queue };
  for (let index = 0; index < plan.queue.length; index++) {
    const from = plan.queue[index]!;
    for (const name of (optional.dependencies ?? declaredDependencies)({ packageDir: from.directory, fs })) planDependency(plan, { from, name });
  }
  let count = 0;
  // Insertion order puts every dependent before the packages nested under it.
  for (const [destination, entry] of plan.staged) {
    if (fs.exists({ path: destination })) continue;
    fs.copy({ from: entry.directory, to: destination }, { dropNestedModules: true });
    count++;
  }
  return count;
}
/** Enumerate real package roots, treating scoped directories as containers. */
export function stagedPackageDirs({ modulesDir, fs }: { modulesDir: string; fs: PackagingFilesystemPort }, _optional: Record<string, never> = {}): string[] {
  if (!fs.exists({ path: modulesDir })) return [];
  return fs.entries({ path: modulesDir }).filter(entry => !entry.startsWith('.')).flatMap(entry => {
    const full = path.join(modulesDir, entry);
    if (!entry.startsWith('@')) return fs.exists({ path: path.join(full, PACKAGE_JSON) }) ? [full] : [];
    return fs.entries({ path: full }).map(scoped => path.join(full, scoped)).filter(dir => fs.exists({ path: path.join(dir, PACKAGE_JSON) }));
  });
}
/** Resolve a dependency using Node's ancestor search, bounded to the shipped modules tree.
 * Symlinks escaping the payload cannot satisfy an edge. O(ancestor depth) filesystem probes.
 */
function shippedDependency({ directory, name, modulesDir, fs }: { directory: string; name: string; modulesDir: string; fs: PackagingFilesystemPort }, _optional = {}): boolean {
  const candidates: string[] = [];
  for (let current = directory; current.startsWith(modulesDir + path.sep); current = path.dirname(current)) candidates.push(path.join(current, 'node_modules', name));
  const found = [...candidates, path.join(modulesDir, name)].find(candidate => fs.exists({ path: path.join(candidate, PACKAGE_JSON) }));
  if (!found) return false;
  const relative = path.relative(fs.realpath({ path: modulesDir }), fs.realpath({ path: found }));
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

/** Inventory every staged package, including nested scopes, and report missing declared edges.
 * Hosts may select peers/optionals through the same policy seam as the staging planner.
 * @returns Ordered package-to-dependency diagnostics, suitable for host-specific refusal messages.
 * @throws Error if the staged modules tree is missing.
 * @complexity O(packages + edges × ancestor depth) filesystem probes; O(packages + gaps) memory.
 * @example missingClosureDependencies({ outDir, excluded, fs });
 */
export function missingClosureDependencies(required: { outDir: string; excluded: ReadonlySet<string>; fs: PackagingFilesystemPort }, optional: DependencyOptions = {}): string[] {
  const { outDir, excluded, fs } = required;
  const modulesDir = path.join(outDir, 'node_modules');
  if (!fs.exists({ path: modulesDir })) throw new Error('staged node_modules tree is missing');
  const packages = stagedPackageDirs({ modulesDir, fs });
  const missing: string[] = [], visited = new Set<string>();
  // Inventory nested packages even when no top-level dependency happens to reference them.
  for (const directory of packages) {
    const real = fs.realpath({ path: directory });
    if (visited.has(real)) continue;
    visited.add(real);
    packages.push(...stagedPackageDirs({ modulesDir: path.join(directory, 'node_modules'), fs }));
    for (const name of (optional.dependencies ?? declaredDependencies)({ packageDir: directory, fs })) {
      safePackageName(name);
      if (!isExcluded({ name, excluded }) && !shippedDependency({ directory, name, modulesDir, fs })) missing.push(`${path.relative(modulesDir, directory)} -> ${name}`);
    }
  }
  return missing;
}

export function diskBytes({ absolutePath, fs }: { absolutePath: string; fs: PackagingFilesystemPort }, _optional: Record<string, never> = {}): number {
  const info = fs.stat({ path: absolutePath });
  return info.kind === 'directory' ? fs.entries({ path: absolutePath }).reduce((sum, name) => sum + diskBytes({ absolutePath: path.join(absolutePath, name), fs }), 0) : info.diskBytes;
}
