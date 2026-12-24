/** A Node-style `error.code` as a string, or `null` when the thrown value carries none. */
export function errorCodeOf({ error }: { error: unknown }, _optional: Record<string, never> = {}): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null;
  const { code } = error;
  return code === null || code === undefined ? null : String(code);
}

/** A human-readable message from an unknown thrown value. */
export function errorMessageOf({ error }: { error: unknown }, _optional: Record<string, never> = {}): string {
  return error instanceof Error ? error.message : String(error);
}

const BYTES_PER_MB = 1024 * 1024;

/** Refusal for lack of disk space. The message is safe to show a person: it names no path. */
export class StorageFullError extends Error {
  readonly code: string = 'INSUFFICIENT_STORAGE';
  readonly status = 507;
  /** Free megabytes, rounded down; undefined when the caller could not tell. */
  readonly freeMb: number | undefined;
  /** Megabytes the operation needs, rounded up. */
  readonly neededMb: number;

  constructor(
    { freeBytes, requiredBytes }: { freeBytes?: number | undefined; requiredBytes: number },
    { message, cause }: { message?: string; cause?: unknown } = {},
  ) {
    const freeMb = freeBytes === undefined ? undefined : Math.floor(freeBytes / BYTES_PER_MB);
    const neededMb = Math.ceil(requiredBytes / BYTES_PER_MB);
    const free = freeMb === undefined ? '' : `${freeMb} MB free, `;
    super(message ?? `The disk is almost full (${free}needs ${neededMb} MB). Free space or grow the disk.`,
      cause === undefined ? undefined : { cause });
    this.name = 'StorageFullError';
    this.freeMb = freeMb;
    this.neededMb = neededMb;
  }
}

/** Recognize filesystem, quota and SQLite storage exhaustion without matching error prose. */
export function isStorageFullError({ error }: { error: unknown }): boolean {
  if (error instanceof StorageFullError) return true;
  const code = errorCodeOf({ error });
  if (code === 'ENOSPC' || code === 'EDQUOT' || code === 'SQLITE_FULL' || code === 'INSUFFICIENT_STORAGE') return true;
  // The built-in SQLite driver reports the primary SQLite code separately from its Node code.
  return code === 'ERR_SQLITE_ERROR' && (error as { errcode?: number }).errcode === 13;
}

interface StorageBlocks { readonly bavail: number; readonly bsize: number }
interface StorageSpace { readonly ok: boolean; readonly requiredBytes: number; readonly freeBytes: number }
type StorageProbe<T> = { requiredBytes: number; probe: () => T };

/** Check the host-probed volume against a byte budget, preserving probe errors for the caller. */
export function checkStorageSpace(input: StorageProbe<StorageBlocks>): StorageSpace;
export function checkStorageSpace(input: StorageProbe<PromiseLike<StorageBlocks>>): Promise<StorageSpace>;
export function checkStorageSpace({ requiredBytes, probe }: StorageProbe<StorageBlocks | PromiseLike<StorageBlocks>>): StorageSpace | Promise<StorageSpace> {
  function check({ bavail, bsize }: StorageBlocks): StorageSpace {
    // Available blocks exclude filesystem reserves unavailable to the calling process.
    const freeBytes = bavail * bsize;
    return { ok: freeBytes >= requiredBytes, requiredBytes, freeBytes };
  }
  const space = probe();
  return 'then' in space ? Promise.resolve(space).then(check) : check(space);
}
