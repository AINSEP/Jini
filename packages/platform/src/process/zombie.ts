import { readTrackerValue } from '@jini-ai/core/errors/idioms';
import { readFileSync } from "node:fs";

/**
 * Signal zero also succeeds between exit and the parent's wait. Only a confirmed
 * Linux zombie overrides that probe, including on hosts with restricted procfs.
 * @complexity O(n) in the length of one process status record.
 */
export function isProcessZombie({ pid }: { pid: number }, _optional = {}): boolean {
  if (process.platform !== "linux" || !Number.isSafeInteger(pid) || pid <= 0) return false;
  return readTrackerValue({ read: () =>
    /^State:\s+Z\b/m.test(readFileSync(`/proc/${pid}/status`, "utf8"))
  }) ?? false;
}
