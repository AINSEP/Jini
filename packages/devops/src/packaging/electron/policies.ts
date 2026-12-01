export interface Target { platform: string; arch: string }
export interface StalenessShell { relative: string; marker: string; buildWith: string }

/** Host wording for each tree-quiet problem. Each one is called only when its signal fires. */
export interface TreeQuietFormatters {
  watcherRunning?: (args: { surface: string }) => string;
  gitDirty?: (args: { surface: string; paths: readonly string[] }) => string;
  moving?: (args: { surface: string; paths: readonly string[] }) => string;
}
const DEFAULT_TREE_QUIET_FORMATTERS: Required<TreeQuietFormatters> = {
  watcherRunning: ({ surface }) => `a build watch process is rewriting ${surface}; stop it before packaging.`,
  gitDirty: ({ surface, paths }) => `${surface} has uncommitted changes: ${paths.join(', ')}.`,
  moving: ({ surface, paths }) => `${surface} is still being written to: ${paths.join(', ')} changed during this check.`,
};
/**
 * Independent live signals; a quiet sample still requires post-package byte verification.
 * `movingPaths` must come from two live snapshots taken a short interval apart, never an absolute
 * mtime age: a fresh checkout stamps every file "now", so an age test would refuse every CI run.
 * Hosts that need their own copy (incident links, remedies) pass `formatters`; omitted ones keep
 * the neutral default wording.
 */
export function treeQuietProblems(required: {
  surface: string; watcherRunning: boolean; gitDirtyPaths?: readonly string[]; movingPaths?: readonly string[];
}, optional: { formatters?: TreeQuietFormatters } = {}): string[] {
  const format = { ...DEFAULT_TREE_QUIET_FORMATTERS, ...optional.formatters };
  const { surface, gitDirtyPaths = [], movingPaths = [] } = required;
  const problems: string[] = [];
  if (required.watcherRunning) problems.push(format.watcherRunning({ surface }));
  if (gitDirtyPaths.length) problems.push(format.gitDirty({ surface, paths: gitDirtyPaths }));
  if (movingPaths.length) problems.push(format.moving({ surface, paths: movingPaths }));
  return problems;
}
/** Conservative bundle-input policy, shared by source timestamp scanning. */
export function isBundleInput({ relPath }: { relPath: string }, _optional: Record<string, never> = {}): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  if (normalized.split('/').some(segment => segment === '__tests__' || segment === '__measurements__')) return false;
  return !/\.(test|spec)\.[cm]?[jt]sx?$/.test(normalized);
}
/**
 * Missing timestamps defer to the host's existence checks; there is no stale-build tolerance.
 * `consequence` is host copy placed between the age and the remedy: a host that once shipped a
 * stale bundle while packaging reported success keeps its own incident wording there, so the
 * reader learns why the refusal is not noise without this package owning that history.
 */
export function shellStalenessFailure(
  { builtAt, sourceAt, shell }: { builtAt: number; sourceAt: number; shell: StalenessShell },
  { consequence }: { consequence?: string } = {},
): string | null {
  if (builtAt === 0 || sourceAt === 0 || builtAt >= sourceAt) return null;
  const why = consequence === undefined ? '' : ` ${consequence}`;
  return `the built shell at ${shell.relative} is STALE — its ${shell.marker} is ${((sourceAt - builtAt) / 86_400_000).toFixed(1)} day(s) older than its own source.${why} Rebuild it with: ${shell.buildWith}`;
}
/** Targets come from arguments, never application environment names. */
export function resolveTargets({ host }: { host: Target }, optional: { platform?: string; arch?: string } = {}): Target[] {
  const platform = optional.platform || host.platform;
  const arch = optional.arch || host.arch;
  return (arch === 'universal' ? ['x64', 'arm64'] : [arch]).map(arch => ({ platform, arch }));
}
