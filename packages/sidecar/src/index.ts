/**
 * @module @jini-ai/sidecar
 *
 * Public barrel for sidecar paths, port allocation, JSON files, daemon discovery
 * and process supervision. Every implementation lives in a concern module beside it.
 */

export type {
  AppIpcPathRequest,
  AppRuntimePathRequest,
  BaseResolutionOptions,
  NamespaceResolutionOptions,
  NamespaceOptionalArgs,
  BaseResolutionOptionsOptionalArgs,
  AppIpcPathRequestOptionalArgs,
  PortAllocation,
  PortRequest,
  ProjectRuntimePathRequest,
  RuntimePathRequest,
  RuntimeRootRequest,
  SidecarContractDescriptor,
  SidecarRuntimeContext,
  SidecarStampShape,
} from "./types.js";
export {
  resolveAppIpcPath,
  resolveAppRuntimeDir,
  resolveAppRuntimePath,
  resolveLogFilePath,
  resolveLogsDir,
  resolveManifestPath,
  resolveNamespace,
  resolveNamespaceRoot,
  resolvePointerPath,
  resolveProjectRoot,
  resolveProjectTmpRoot,
  resolveRuntimeNamespaceRoot,
  resolveRuntimeRoot,
  resolveSidecarBase,
  resolveSourceRuntimeRoot,
} from "./paths.js";
export { allocatePort } from "./port.js";
export { readJsonFile, removeFile, writeJsonFile, type JsonFileWriter } from "./json-file.js";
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
