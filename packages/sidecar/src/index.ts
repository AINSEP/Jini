/**
 * @module @jini-ai/sidecar
 *
 * Public barrel for port allocation, JSON files, daemon discovery and process
 * supervision. Every implementation lives in a concern module beside it.
 */

export type { PortAllocation, PortRequest } from "./types.js";
export { allocatePort } from "./port.js";
export { readJsonFile, removeFile, removePointerIfCurrent, writeJsonFile, type JsonFileWriter } from "./json-file.js";
export type { LocalDaemonRegistryRecord } from "./daemon-registry.js";
export {
  isProcessAlive,
  discoverDoor, doorRegistryPath, publishDoor,
  readLiveDaemonRegistryRecord,
  removeDaemonRegistryRecordIfCurrent,
  resolveDaemonRegistryPath,
  writeDaemonRegistryRecord,
} from "./daemon-registry.js";

// Preserve published entries with one implementation in supervision; Node adapters stay isolated.
export * from "./supervision/respawn-policy.js";
export * from "./supervision/supervisor.js";
export {
  startOwnParentWatchdog,
  watchParentDeath,
  type ParentWatchdogEvent,
  type ParentWatchdogPorts,
  type WatchParentDeathOptions,
} from "./supervision/parent-watchdog.js";

export { bootstrapSidecarRuntime, createSidecarLaunchEnv } from './bootstrap.js';
export * from './ipc-path.js';
export * from './json-ipc.js';
export * from './paths.js';