import { MediaDiskSpaceError } from "./types.js";

const DISK_FULL: ReadonlySet<unknown> = new Set<unknown>(["ENOSPC", "EDQUOT"]);

/**
 * Runs one blob write, turning a full disk or quota into {@link MediaDiskSpaceError}. `freeBytes` is
 * only for the message, so its own failure is ignored.
 * @complexity O(1) beyond `work`.
 */
export async function reportingDiskFull<T>(
  { neededBytes, work }: { neededBytes: number; work: () => Promise<T> },
  { freeBytes }: { freeBytes?: () => Promise<number> } = {},
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!DISK_FULL.has((error as NodeJS.ErrnoException | null)?.code)) throw error;
    throw new MediaDiskSpaceError({ neededBytes }, { cause: error, freeBytes: await freeBytes?.().catch(() => undefined) });
  }
}
