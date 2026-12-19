import { once } from "node:events";
import { acquireOwnerLock, PgliteOwnerLockedError } from "../../pglite/index.js";
import { LOCK_FILE } from "../helpers.js";

/** A starter waits at the IPC barrier and holds any acquired lock until all attempts are done. */
const [dataDir] = process.argv.slice(2);
if (dataDir === undefined || process.send === undefined) {
  throw new Error("Fork owner-lock-race-child.ts with a data directory and an IPC channel");
}
const start = once(process, "message");
const disconnected = once(process, "disconnect");
process.send("ready");
const [message] = await Promise.race([start, disconnected]);
if (message === "start") {
  let release: (() => void) | undefined;
  try {
    try {
      release = acquireOwnerLock({ dataDir, lockFileName: LOCK_FILE });
    } catch (error) {
      if (!(error instanceof PgliteOwnerLockedError)) throw error;
    }
    process.send(release !== undefined);
    await disconnected;
  } finally {
    release?.();
  }
}
