/** PGlite ownership and socket serving. The consumer supplies its PGlite class. */
export { startPgliteOwner, runningPgliteOwner, acquireOwnerLock, defaultPgliteSocketDir,
  assertSocketPathFits, ensurePrivateDir, PgliteOwnerLockedError,
  pgliteLowMemoryStartParams, type PgliteOwner } from "./owner.js";
export { PgliteSocketServer, errorResponseFrame, type PgliteSocketServerOptions } from "./socket-server.js";
export type { PgliteClass } from "./types.js";
export { copyPgliteSourceTo, type PgliteSourceCopyPorts } from "./copy-source.js";
