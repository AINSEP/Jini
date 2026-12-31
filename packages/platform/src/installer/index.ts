import { lstat, mkdir, rename, rm, statfs } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { errorCodeOf } from '../fs/errno.js';
import { withFileLock } from '../fs/file-lock.js';
import { downloadToStage, type DownloadPinnedReleaseOptions, type ReleasePin } from './download.js';
import { ReleaseInstallError } from './errors.js';
import { isDiskFull } from './files.js';
import { segmentsOf, unpack, type UnpackLimits } from './unpack.js';
import { withWorkDir } from './work-dir.js';

export { ReleaseInstallError, type ReleaseInstallErrorCode } from './errors.js';
export { downloadPinnedRelease, type DownloadPinnedReleaseOptions, type DownloadTimeouts, type ReleasePin, type UrlPolicy } from './download.js';
export { removeInstallLeftovers, type RemoveInstallLeftoversOptions } from './work-dir.js';
export type { UnpackLimits };

export interface PinnedRelease extends ReleasePin {
  root: string;
  /** A file the release must contain, relative to `root`. */
  executable: string;
  /** `false` when that file is data rather than a program, so the release holds nothing to run. Defaults to `true`. */
  runnable?: boolean;
  /** The unpacked byte count, when known. The free-disk check uses it in place of `limits.bytes`. */
  unpackedSize?: number;
}

export interface InstallReleaseOptions extends Omit<DownloadPinnedReleaseOptions, 'progress'> {
  /** A trusted parent directory writable only by the host. The lock and recovery backup are siblings of the target. */
  target: string;
  limits: UnpackLimits;
  progress?(update: { phase: 'download' | 'verify' | 'unpack' | 'check' | 'publish'; bytes: number; total: number }): void;
  validate?(staged: { directory: string; executable: string; signal: AbortSignal }): void | Promise<void>;
}

function positive(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError('Install limits must be positive safe integers.');
}

function validateInputs(release: PinnedRelease, options: InstallReleaseOptions, target: string): void {
  [release.size, release.unpackedSize ?? options.limits.bytes, options.limits.entries, options.limits.bytes].forEach(positive);
  // A pin is mandatory and must be a full SHA-256 before any network or disk work.
  if (!/^[a-fA-F0-9]{64}$/.test(release.sha256)) throw new TypeError('A SHA-256 hex pin is required.');
  if (segmentsOf(release.root).length !== 1 || release.root.includes('/')) throw new TypeError('Expected a single archive root directory.');
  segmentsOf(release.executable);
  // The transaction needs a sibling backup and lock, which a filesystem root does not have.
  if (!basename(target)) throw new TypeError('The install target cannot be a filesystem root.');
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(() => true, error => {
    if (errorCodeOf({ error }) === 'ENOENT') return false;
    throw error;
  });
}

async function recover(target: string, previous: string): Promise<void> {
  // A crash between renames leaves a backup. Restore it before the next publication.
  if (!(await exists(previous))) return;
  if (await exists(target)) await rm(previous, { recursive: true, force: true });
  else await rename(previous, target);
}

async function publish(staged: string, target: string, signal: AbortSignal): Promise<void> {
  const previous = target + '.previous-install';
  await withFileLock({ lockPath: target + '.install-lock', run: async () => {
    await recover(target, previous);
    signal.throwIfAborted();
    const hadTarget = await exists(target);
    // Hold the lock through both renames so cooperating publishers cannot lose the prior release.
    if (hadTarget) await rename(target, previous);
    try {
      await rename(staged, target);
    } catch (error) {
      if (hadTarget) await rename(previous, target).catch(rollback => {
        throw new AggregateError([error, rollback], 'Could not publish or restore the release.');
      });
      throw error;
    }
    if (hadTarget) await rm(previous, { recursive: true, force: true }).catch(() => undefined);
  } }, { staleMs: Infinity });
}

/** Room for the download and its unpacked files, which exist side by side until publication. */
function spaceNeeded(release: PinnedRelease, limits: UnpackLimits): number {
  return release.size + (release.unpackedSize ?? limits.bytes);
}

function diskFull(bytesNeeded: number, cause?: unknown): ReleaseInstallError {
  const message = 'There is not enough disk space to install the release. It needs about ' + Math.ceil(bytesNeeded / 1_000_000) + ' MB free.';
  return new ReleaseInstallError('disk_full', message, { cause, bytesNeeded });
}

async function prepare(release: PinnedRelease, options: InstallReleaseOptions, work: string): Promise<string> {
  const { signal, limits } = options;
  const report = (phase: Parameters<NonNullable<InstallReleaseOptions['progress']>>[0]['phase'], bytes = release.size) =>
    options.progress?.({ phase, bytes, total: release.size });
  const volume = await statfs(work, { bigint: true });
  const needed = spaceNeeded(release, limits);
  if (volume.bsize * volume.bavail < BigInt(needed)) throw diskFull(needed);
  const archive = join(work, 'download.archive');
  report('download', 0);
  await downloadToStage(release, { ...options, target: archive, progress: bytes => report('download', bytes) });
  report('verify');
  const directory = join(work, 'release');
  await mkdir(directory, { mode: 0o755 });
  report('unpack');
  const { root, executable, runnable = true } = release;
  await unpack({ archive, target: directory, root, executable, runnable, signal, limits });
  report('check');
  await options.validate?.({ directory, executable: join(directory, release.executable), signal });
  report('publish');
  return directory;
}

/** Stream and verify a pinned HTTPS tar.gz or ZIP release, validate its private stage, then publish by rename. */
export async function installPinnedRelease(release: PinnedRelease, options: InstallReleaseOptions): Promise<string> {
  const target = resolve(options.target);
  validateInputs(release, options, target);
  options.signal.throwIfAborted();
  await mkdir(dirname(target), { recursive: true, mode: 0o755 });
  try {
    await withWorkDir(dirname(target), '.release-', async work => {
      await publish(await prepare(release, options, work), target, options.signal);
    });
    return target;
  } catch (error) {
    throw isDiskFull(error) ? diskFull(spaceNeeded(release, options.limits), error) : error;
  }
}
export { selectOpenCodeFiles } from './opencode.js';
