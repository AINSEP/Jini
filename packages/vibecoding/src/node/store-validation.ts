import { ProjectError, type ProjectLimits } from '../core/project.js';
import { checkRevisionPins } from './revision-pins.js';
import { assertCandidatePaths, type ProjectPaths } from './paths.js';
import type { Current, Fingerprint, Manifest, ManifestFile } from './store-types.js';

const HASH = /^[a-f0-9]{64}$/;
// Keep the disk metadata read bounded independently of the host's in-memory undo limit.
export const MAX_RETAINED_REVISIONS = 10_000;

export function corrupt(message: string): never { throw new ProjectError({ code: 'CORRUPT', message }); }
export function assertHash(hash: string): void { if (!HASH.test(hash)) corrupt('invalid content identifier'); }
/** Validate manifest structure, portable names, policy and aggregate bounds before any I/O. */
export function checkManifest({ value, paths, limits }: { value: unknown; paths: ProjectPaths; limits: ProjectLimits }): Manifest {
  const manifest = value as Manifest | null;
  if (manifest?.version !== 1 || !Array.isArray(manifest.files)) corrupt('unsupported manifest');
  if (manifest.files.length > limits.maxFiles) corrupt('manifest exceeds file limit');
  let bytes = 0;
  const seen = new Set<string>();
  for (const file of manifest.files) {
    checkManifestFile({ file, paths, limits });
    if (seen.has(file.path)) corrupt('duplicate manifest path');
    seen.add(file.path);
    bytes += file.size;
  }
  if (bytes > limits.maxTreeBytes) corrupt('manifest exceeds tree limit');
  assertCandidatePaths({ paths: [...seen] });
  return manifest;
}
/** A safe, non-negative integer no larger than `max` (a stored size is untrusted data). */
function isByteCount(value: number, max = Number.POSITIVE_INFINITY): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= max;
}
function checkManifestFile({ file, paths, limits }: { file: ManifestFile; paths: ProjectPaths; limits: ProjectLimits }): void {
  if (!file || typeof file.path !== 'string' || typeof file.hash !== 'string') corrupt('invalid manifest file');
  assertHash(file.hash);
  paths.check({ relativePath: file.path });
  if (!isByteCount(file.size, limits.maxFileBytes)) corrupt('invalid manifest size');
}
export function checkCurrent({ value, root }: { value: unknown; root: string }): Current {
  const current = value as (Current & { readonly prior?: readonly string[] }) | null;
  if (current?.version !== 1 || current.root !== root) corrupt('stateDir belongs to another root or schema');
  assertHash(current.revision);
  if (!Number.isSafeInteger(current.generation) || current.generation < 1) corrupt('invalid generation');
  checkPending(current.pending);
  checkObserved(current.observed);
  checkRevisionPins(current.revisionPins);
  const { prior, priorRevisions: canonical, ...journal } = current;
  // The app-builder host wrote durable restore points as `prior` in version 1 journals.
  const priorRevisions = canonical === undefined ? prior : canonical;
  // Version 1 pointers written before durable retention have no prior revisions.
  if (priorRevisions === undefined) return journal;
  checkPriorRevisions(priorRevisions);
  return { ...journal, priorRevisions };
}
function checkPriorRevisions(revisions: readonly string[]): void {
  if (!Array.isArray(revisions) || revisions.length > MAX_RETAINED_REVISIONS) corrupt('invalid prior revisions');
  // Only content IDs may be followed as manifest names.
  for (const revision of revisions) assertHash(revision);
}
function checkObserved(observed: Current['observed']): void {
  if (!observed || typeof observed !== 'object' || Array.isArray(observed)) corrupt('invalid observed file metadata');
  for (const value of Object.values(observed)) checkFingerprint(value);
}
function checkFingerprint(value: Fingerprint): void {
  if (!value || typeof value !== 'object') corrupt('invalid file fingerprint');
  if (!isByteCount(value.size)) corrupt('invalid fingerprint size');
  if (!Number.isFinite(value.mtimeMs) || !Number.isFinite(value.ctimeMs)) corrupt('invalid fingerprint timestamps');
}
function checkPending(pending: Current['pending']): void {
  if (pending === null) return;
  if (typeof pending !== 'object' || !pending || !('from' in pending)) corrupt('invalid pending journal');
  if (pending.from !== null) assertHash(pending.from);
}
