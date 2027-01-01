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
    next = now + maxAgeMs;
    let reset = false;
    for (let index = 0; index < count; index++) {
      const file = index ? path + "." + index : path;
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) continue;
      const expiry = stat.mtimeMs + maxAgeMs;
      if (expiry > now) {
        next = Math.min(next, expiry);
        continue;
      }
      unlinkSync(file);
      if (index === 0) reset = true;
    }
    return reset;
  };
}
