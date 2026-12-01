/** Text redaction, local-path masking and process-memory diagnostics. */
export { redactText, maskLocalPaths, type RedactionOptions } from "./redaction.js";
export { aggregateProcessMemory, createMemoryGrowthDetector, type ProcessMemoryReading, type MemoryKindSummary, type MemoryGrowthWarning } from './memory-growth.js';
