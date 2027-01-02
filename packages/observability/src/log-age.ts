import { lstatSync, unlinkSync } from "node:fs";
import { validateLogLimit } from "./log-buffer.js";

/** Check the oldest surviving generation's deadline before scanning again. A rotation
 * preserves its mtime. A new active file cannot expire earlier than that deadline. */
export function logExpiry(path: string, count: number, maxAgeMs: number | undefined) {
  if (maxAgeMs === undefined) return () => false;
  validateLogLimit("maxAgeMs", maxAgeMs);
  let next = 0;
  return () => {
    const now = Date.now();
    if (now < next) return false;
    let upcoming = now + maxAgeMs;
    let reset = false;
    for (let index = 0; index < count; index++) {
      const file = index ? path + "." + index : path;
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) continue;
      const expiry = stat.mtimeMs + maxAgeMs;
      if (expiry > now) {
        upcoming = Math.min(upcoming, expiry);
      } else {
        unlinkSync(file);
        reset ||= index === 0;
      }
    }
    // Set only after a whole scan, so one that failed part-way is done again on the next try.
    next = upcoming;
    return reset;
  };
}
