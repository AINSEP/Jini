import { statfs } from 'node:fs/promises';
import { StorageFullError } from '@jini-ai/core/primitives/errors';

/** The two numbers of `statfs` the check reads. */
export interface FreeSpaceStat {
  readonly bavail: number;
  readonly bsize: number;
}

/**
 * Refuses before a large write when the filesystem holding `directory` has less than `requiredBytes`
 * free. A `statfs` failure (such as a missing directory) propagates unchanged.
 *
 * @throws {StorageFullError} when there is not enough room.
 */
export async function assertFreeDiskSpace(
  { directory, requiredBytes }: { directory: string; requiredBytes: number },
  { readStat = statfs }: { readStat?: (directory: string) => Promise<FreeSpaceStat> } = {},
): Promise<void> {
  const { bavail, bsize } = await readStat(directory);
  const freeBytes = bavail * bsize;
  if (freeBytes < requiredBytes) throw new StorageFullError({ freeBytes, requiredBytes });
}
