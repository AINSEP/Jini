/** Generic port allocation, IPC-path validation, JSON files and daemon discovery. */
export type { PortAllocation, PortRequest } from "./types.js";
export { isWindowsNamedPipePath, normalizeIpcPath } from "./ipc-path.js";
export { allocatePort } from "./port.js";
export { readJsonFile, removeFile, removePointerIfCurrent, writeJsonFile, type JsonFileWriter } from "./json-file.js";
export type { LocalDaemonRegistryRecord } from "./daemon-registry.js";
export {
  isProcessAlive,
  readLiveDaemonRegistryRecord,
  removeDaemonRegistryRecordIfCurrent,
  resolveDaemonRegistryPath,
  writeDaemonRegistryRecord,
} from "./daemon-registry.js";

// Preserve published entries with one implementation in supervision; Node adapters stay isolated.
export * from "./supervision/respawn-policy.js";
export * from "./supervision/supervisor.js";
export { startOwnParentWatchdog, type ParentWatchdogEvent, type ParentWatchdogPorts } from "./supervision/parent-watchdog.js";
