import { StorageFullError } from '@jini-ai/core/primitives/errors';
import { describe, expect, it } from 'vitest';
import { assertFreeDiskSpace } from '../free-space.js';

const MB = 1024 * 1024;
const readStat = async () => ({ bavail: 3, bsize: MB });

describe('assertFreeDiskSpace', () => {
  it('allows a write that fits and refuses one that does not, with the megabytes', async () => {
    await expect(assertFreeDiskSpace({ directory: '/x', requiredBytes: 3 * MB }, { readStat })).resolves.toBeUndefined();
    const error = await assertFreeDiskSpace({ directory: '/x', requiredBytes: 3 * MB + 1 }, { readStat }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(StorageFullError);
    expect(error).toMatchObject({ code: 'INSUFFICIENT_STORAGE', status: 507, freeMb: 3, neededMb: 4 });
    expect((error as Error).message).toBe('The disk is almost full (3 MB free, needs 4 MB). Free space or grow the disk.');
  });
});
