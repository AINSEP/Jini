/**
 * @module ai-trace
 * Vendor-neutral AI-run tracing: contract, recorder over the normalized agent-event stream, and
 * backend-free sinks. Vendor adapters are provider plugins (`ai-trace-langfuse` in
 * `@jini-ai/provider-plugins`), so neither this entry nor this package ever pulls an SDK.
 */
export type * from './types.js';
export { createAiTraceRecorder, type AiTraceRecorder, type AiTraceRecorderOptions } from './recorder.js';
export { noopAiTraceSink, createRecordingAiTraceSink, createFanOutAiTraceSink, createLazyAiTraceSink, type RecordingAiTraceSink } from './sinks.js';
export { captureText } from './capture.js';
export { classifyToolError } from './classify.js';
export { addNullable, normalizeAiUsage, reportedUsageMetadata } from './usage.js';
