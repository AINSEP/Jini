import { lstat, mkdir, mkdtemp, rename, rm, statfs } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { errorCodeOf } from '../fs/errno.js';
import { withFileLock } from '../fs/file-lock.js';
import { download, httpsOnly, type DownloadTimeouts, type UrlPolicy } from './download.js';
import { ReleaseInstallError } from './errors.js';
import { isDiskFull } from './files.js';
import { segmentsOf, unpack, type UnpackLimits } from './unpack.js';

export { ReleaseInstallError, type ReleaseInstallErrorCode } from './errors.js';
export type { DownloadTimeouts, UrlPolicy, UnpackLimits };

export interface PinnedRelease {
  url: string;
  size: number;
  sha256: string;
  root: string;
  executable: string;
}

export interface InstallReleaseOptions {
  /** A trusted parent directory writable only by the host. Staging stays on its filesystem. */
  target: string;
  signal: AbortSignal;
  limits: UnpackLimits;
  timeouts?: DownloadTimeouts;
  allowUrl?: UrlPolicy;
  fetch?: typeof fetch;
  progress?(update: { phase: 'download' | 'verify' | 'unpack' | 'check' | 'publish'; bytes: number; total: number }): void;
  validate?(staged: { directory: string; executable: string; signal: AbortSignal }): void | Promise<void>;
}

function positive(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError('Install limits must be positive safe integers.');
}

function validateInputs(release: PinnedRelease, options: InstallReleaseOptions, target: string): void {
  [release.size, options.limits.entries, options.limits.bytes].forEach(positive);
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

function diskFull(cause?: unknown): ReleaseInstallError {
  return new ReleaseInstallError('disk_full', 'There is not enough disk space to install the release.', { cause });
}

async function prepare(release: PinnedRelease, options: InstallReleaseOptions, work: string): Promise<string> {
  const { signal, limits, fetch } = options;
  const report = (phase: Parameters<NonNullable<InstallReleaseOptions['progress']>>[0]['phase'], bytes = release.size) =>
    options.progress?.({ phase, bytes, total: release.size });
  const volume = await statfs(work, { bigint: true });
  if (volume.bsize * volume.bavail < BigInt(release.size) + BigInt(limits.bytes)) throw diskFull();
  const archive = join(work, 'download.tar.gz');
  report('download', 0);
  const timeouts = options.timeouts ?? { connectMs: 15_000, idleMs: 30_000 };
  const digest = await download({
    url: release.url, size: release.size, target: archive, signal, policy: options.allowUrl ?? httpsOnly,
    timeouts, progress: bytes => report('download', bytes), ...(fetch === undefined ? {} : { fetch }),
  });
  report('verify');
  if (digest !== release.sha256.toLowerCase()) throw new ReleaseInstallError('digest_mismatch', 'The download did not match its SHA-256 pin.');
  const directory = join(work, 'release');
  await mkdir(directory, { mode: 0o755 });
  report('unpack');
  await unpack({ archive, target: directory, root: release.root, executable: release.executable, signal, limits });
  report('check');
  await options.validate?.({ directory, executable: join(directory, release.executable), signal });
  report('publish');
  return directory;
}

/** Stream and verify a pinned HTTPS tar.gz release, validate its private stage, then publish by rename. */
export async function installPinnedRelease(release: PinnedRelease, options: InstallReleaseOptions): Promise<string> {
  const target = resolve(options.target);
  validateInputs(release, options, target);
  options.signal.throwIfAborted();
  await mkdir(dirname(target), { recursive: true, mode: 0o755 });
  const work = await mkdtemp(join(dirname(target), '.release-'));
  try {
    const staged = await prepare(release, options, work);
    await publish(staged, target, options.signal);
    return target;
  } catch (error) {
    throw isDiskFull(error) ? diskFull(error) : error;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
