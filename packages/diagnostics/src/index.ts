/**
 * @module @jini-ai/diagnostics
 * Local text redaction and process-memory diagnostics for host telemetry.
 */
export {
  DIAGNOSTICS_CONTENT_TYPE,
  DIAGNOSTICS_EXPORT_PATH,
  DIAGNOSTICS_FILENAME_PREFIX,
} from "./contract.js";

export {
  redactJsonValue,
  redactJsonText,
  redactText,
  maskLocalPaths,
  type RedactionOptions,
} from "./redaction.js";

export {
  collectLogSource,
  collectLogSources,
  findMacOSCrashReports,
  type CollectedFile,
  type CrashReportLookup,
  type CrashReportOptions,
  type LogSource,
  type LogSourceKind,
} from "./sources.js";

export {
  buildManifest,
  buildMachineInfo,
  diagnosticsFileName,
  type DiagnosticsAppInfo,
  type DiagnosticsContext,
  type DiagnosticsManifest,
  type MachineInfo,
} from "./manifest.js";

export {
  buildDiagnosticsZip,
  type DiagnosticsExportInput,
  type DiagnosticsExportOptions,
  type DiagnosticsExportResult,
} from "./zip.js";

export {
  buildRunEventLogSources,
  buildAgentCliLogSources,
  type AgentCliLogOptions,
} from "./agent-logs.js";

export { createNodeDiagnosticsPorts } from "./node-ports.js";
export { aggregateProcessMemory, createMemoryGrowthDetector, type ProcessMemoryReading, type MemoryKindSummary, type MemoryGrowthWarning } from './memory-growth.js';
export type { DiagnosticsFilesystemPort, DiagnosticsSystemPort, DiagnosticsArchivePort, DiagnosticsArchiveFactoryPort, DiagnosticsPorts } from "./ports.js";
