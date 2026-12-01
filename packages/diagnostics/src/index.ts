/**
 * @module @jini-ai/diagnostics
 * Local text redaction and process-memory diagnostics for host telemetry.
 */
export {
  redactText,
  maskLocalPaths,
  type RedactionOptions,
} from "./redaction.js";

export { aggregateProcessMemory, createMemoryGrowthDetector, type ProcessMemoryReading, type MemoryKindSummary, type MemoryGrowthWarning } from './memory-growth.js';
