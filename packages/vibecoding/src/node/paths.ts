import type { ProjectFilesystemPort } from '../core/project-filesystem.js';
import { Buffer } from 'node:buffer';
import { ProjectError, type ProjectLimits, type SkippedProjectFile } from '../core/project.js';

export interface FileTreePolicy {
  /** Host authority intersects mandatory exclusions, including for external captures. */
  allows(input: { readonly relativePath: string }): boolean;
}
export const DEFAULT_PROJECT_LIMITS: Required<ProjectLimits> = {
  maxFiles: 2_000, maxFileBytes: 2 * 1024 * 1024, maxTreeBytes: 64 * 1024 * 1024,
  maxTextBytes: 2 * 1024 * 1024, maxBinaryBytes: 2 * 1024 * 1024,
  maxDepth: Number.POSITIVE_INFINITY, maxPathLength: Number.POSITIVE_INFINITY, maxChanges: Number.POSITIVE_INFINITY, validationTimeoutMs: 30_000,
};
const EXCLUDED: ReadonlySet<string> = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'coverage',
  '.next', '.nuxt', '.angular', '.vite', '.cache', '.turbo']);
// A filesystem name holds 255 bytes (NAME_MAX), and the atomic writer stages
// `.<name>.<pid>.<uuid>.tmp` beside the destination: up to 50 bytes more than the name. A longer
// name would fail mid-materialize and leave the revision journal pending.
const ATOMIC_TEMP_BYTES = 50;
const MAX_SEGMENT_BYTES = 255 - ATOMIC_TEMP_BYTES;
// PATH_MAX without the trailing NUL; Windows long paths allow 32,767.
const MAX_ABSOLUTE_PATH_BYTES: Partial<Record<NodeJS.Platform, number>> = { darwin: 1023, win32: 32_767 };
const DEVICE = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
// Platform's atomic writer stages `.<name>.<pid>.<uuid>.tmp` beside the destination. A crash
// mid-materialize leaves one in the app root; never capture that debris as a managed file.
const ATOMIC_TEMP = /^\..+\.\d+\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i;

/** Portable comparison also catches APFS case folding aliases such as the Kelvin sign. */
export function portablePathKey({ path }: { path: string }, _options = {}): string {
  return path.normalize('NFC').toLowerCase().toUpperCase().toLowerCase();
}
/** Resolve positive integer bounds once; no silent clamping or partial tree captures.
 * `Number.POSITIVE_INFINITY` means no limit and resolves to the largest safe integer.
 * @complexity O(number of limits) time and space.
 */
export function projectLimits(input: { limits?: Partial<ProjectLimits> }, _options = {}): Required<ProjectLimits> {
  const limits = { ...DEFAULT_PROJECT_LIMITS, ...input.limits };
  for (const key of Object.keys(limits) as (keyof ProjectLimits)[]) {
    if (limits[key] === Number.POSITIVE_INFINITY) limits[key] = Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(limits[key]) || limits[key] <= 0) {
      throw new TypeError('project limits must be positive safe integers or Infinity');
    }
  }
  // Without an explicit shared cap, the reader and store must accept every permitted change size.
  if (input.limits?.maxFileBytes === undefined) {
    limits.maxFileBytes = Math.max(limits.maxFileBytes, limits.maxTextBytes, limits.maxBinaryBytes);
  }
  return limits;
}
export interface PathBounds {
  readonly maxDepth: number;
  readonly maxPathLength?: number;
  readonly maxPathBytes?: number;
}
/** Names must already be canonical: never normalize a traversal into an authorized filename.
 * @throws ProjectError INVALID_PATH for nonportable, noncanonical or over-long names.
 * @complexity O(path length) time and space.
 */
export function canonicalPath({ relativePath, maxDepth, maxPathLength = Number.MAX_SAFE_INTEGER, maxPathBytes = Number.MAX_SAFE_INTEGER }:
  { relativePath: string } & PathBounds, _options = {}): string {
  if (!relativePath || relativePath.includes('\\')) {
    throw new ProjectError({ code: 'INVALID_PATH', message: 'use a relative slash-separated path' });
  }
  if (relativePath.length > maxPathLength) {
    throw new ProjectError({ code: 'INVALID_PATH', message: `path exceeds the ${maxPathLength}-character limit` });
  }
  if (Buffer.byteLength(relativePath, 'utf8') > maxPathBytes) {
    throw new ProjectError({ code: 'INVALID_PATH', message: 'path is too long for this filesystem' });
  }
  const segments = relativePath.split('/');
  if (segments.length > maxDepth) throw new ProjectError({ code: 'LIMIT', message: 'path exceeds depth limit' });
  for (const segment of segments) assertSegment({ segment });
  return relativePath;
}
/** Each segment must survive Windows parsing without aliases, streams or device semantics. */
function assertSegment({ segment }: { segment: string }): void {
  const reservedName = !segment || segment === '.' || segment === '..';
  if (reservedName || /[<>:"|?*\x00-\x1f\x7f]/.test(segment) || /[. ]$/.test(segment) || DEVICE.test(segment)) {
    throw new ProjectError({ code: 'INVALID_PATH', message: `nonportable path segment: ${segment}` });
  }
  if (Buffer.byteLength(segment, 'utf8') > MAX_SEGMENT_BYTES) {
    throw new ProjectError({ code: 'INVALID_PATH', message: `path segment exceeds ${MAX_SEGMENT_BYTES} bytes: ${segment}` });
  }
}
/** Separate listed names the project can write back from those it cannot.
 * @throws ProjectError LIMIT when a path is too deep; only unwritable names are set aside.
 * @complexity O(total path length) time and space.
 */
export function splitWritablePaths({ paths, ...bounds }: { paths: readonly string[] } & PathBounds, _options = {}): {
  names: string[]; skipped: SkippedProjectFile[];
} {
  const names: string[] = [];
  const skipped: SkippedProjectFile[] = [];
  for (const relativePath of paths) {
    try { names.push(canonicalPath({ relativePath, ...bounds })); }
    catch (error) {
      if (!(error instanceof ProjectError) || error.code !== 'INVALID_PATH') throw error;
      skipped.push({ relativePath, code: 'INVALID_PATH', message: error.message });
    }
  }
  return { names, skipped };
}
/** Validate all candidate file AND directory spellings; a delete/create case-only rename passes.
 * @complexity O(total prefix lengths) time and space; no pairwise path comparisons.
 */
export function assertCandidatePaths({ paths }: { paths: readonly string[] }, _options = {}): void {
  const spellings = new Map<string, string>();
  const files = new Set(paths.map(path => portablePathKey({ path })));
  for (const path of paths) {
    const segments = path.split('/');
    for (let end = 1; end <= segments.length; end += 1) {
      const prefix = segments.slice(0, end).join('/');
      const key = portablePathKey({ path: prefix });
      const prior = spellings.get(key);
      if ((prior !== undefined && prior !== prefix) || (end < segments.length && files.has(key))) {
        throw new ProjectError({ code: 'INVALID_PATH', message: `candidate path collision: ${prefix}` });
      }
      spellings.set(key, prefix);
    }
  }
}
/** The reader requires safe integers, which arithmetic on an unlimited bound can exceed. */
function safeCount(value: number): number {
  return Math.min(value, Number.MAX_SAFE_INTEGER);
}
/** The injected reader owns physical containment and bounded traversal; this adapter adds project policy.
 * @complexity Construction O(1); path checks O(depth), listing bounded by configured limits.
 */
export function createProjectPaths({ root, policy, limits, filesystem }: {
  root: string; policy: FileTreePolicy; limits: ProjectLimits; filesystem: ProjectFilesystemPort;
}, _options = {}) {
  const reader = filesystem.createReader({ rootPath: root,
    denyRules: { segments: EXCLUDED, filenamePatterns: [/^\.env/i, ATOMIC_TEMP] },
    limits: { maxFileBytes: limits.maxFileBytes, binarySniffBytes: 1024,
      maxListedFiles: safeCount(limits.maxFiles + 1), maxWalkDepth: limits.maxDepth,
      maxWalkEntries: safeCount(limits.maxFiles * (limits.maxDepth + 1)) },
  }, { excludedListingDirs: EXCLUDED });
  const bounds: PathBounds = { maxDepth: limits.maxDepth, maxPathLength: limits.maxPathLength ?? Number.MAX_SAFE_INTEGER,
    // Room below the absolute limit for the separator after root and the atomic writer's temporary name.
    maxPathBytes: (MAX_ABSOLUTE_PATH_BYTES[process.platform] ?? 4095) - Buffer.byteLength(root, 'utf8') - 1 - ATOMIC_TEMP_BYTES };

  function check({ relativePath }: { relativePath: string }): string {
    const canonical = canonicalPath({ relativePath, ...bounds });
    for (const segment of canonical.split('/')) {
      if (reader.isDeniedPathSegment({ segmentName: segment }) || reader.isDeniedFileName({ fileName: segment })) {
        throw new ProjectError({ code: 'INVALID_PATH', message: `excluded path: ${relativePath}` });
      }
    }
    if (!policy.allows({ relativePath: canonical })) throw new ProjectError({ code: 'INVALID_PATH', message: `host policy refuses ${canonical}` });
    return canonical;
  }
  return { reader, bounds, check, allows: ({ relativePath }: { relativePath: string }) =>
    relativePath.split('/').every(segment => !reader.isDeniedPathSegment({ segmentName: segment }) && !reader.isDeniedFileName({ fileName: segment }))
      && policy.allows({ relativePath }) };
}
export type ProjectPaths = ReturnType<typeof createProjectPaths>;
