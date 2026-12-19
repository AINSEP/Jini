import { createInterface } from "node:readline";
import { acquireOwnerLock, PgliteOwnerLockedError } from "../../pglite/index.js";
import { LOCK_FILE } from "../helpers.js";

/** A real lock contender. The parent starts every ready child and closes stdin after all attempts. */
const [dataDir] = process.argv.slice(2);
if (dataDir === undefined) throw new Error("usage: owner-lock-race-child.ts <dataDir>");
const commands = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
process.stdout.write("ready\n");
if ((await commands.next()).value !== "start") throw new Error("missing owner-lock race start");

let release: (() => void) | undefined;
try {
  release = acquireOwnerLock({ dataDir, lockFileName: LOCK_FILE });
} catch (error) {
  if (!(error instanceof PgliteOwnerLockedError)) throw error;
}

try {
  process.stdout.write(`${JSON.stringify({ owner: release !== undefined })}\n`);
  // Keep the lock until the parent has observed every attempt, even if a contender starts slowly.
  await commands.next();
} finally {
  release?.();
}
