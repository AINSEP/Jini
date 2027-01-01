/** @file Types for the reusable observability module: what is recorded, stored, read, exported,
 * mounted and shown. Draft: `@jini-ai/observability` and the SQLite trace provider implement these,
 * and a shape may still change. What an app records through `ObservabilityPort`
 * (`../observability.js`) and `AiTraceSink` (`../ai-trace/index.js`) stays; this folder only adds. */
export type * from './signals.js';
export { LOCAL_NATIVE_DESKTOP_CRASH_ROLE } from './signals.js';
export type * from './fatal.js';
export type * from './rows.js';
export type * from './store.js';
export type * from './version-comparison.js';
export type * from './test-run-evidence.js';
export type * from './exporter.js';
export type * from './routes.js';
export type * from './slots.js';
export type * from './page.js';
export type * from './runaway.js';
export type * from './monitoring.js';
export { createMonitoringSymptomCounter, observeMonitoringFailure, recordMonitoringSymptom } from './monitoring.js';
export { createCpuShareReader } from './cpu-share.js';
export { recordFallback, recordedOutcome, type RecordedOutcome } from './outcome.js';
