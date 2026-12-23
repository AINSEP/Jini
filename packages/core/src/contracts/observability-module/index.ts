/** @file Types for the reusable observability module: what is recorded, stored, read, exported,
 * mounted and shown. Draft: only the crash reporter (`fatal.ts`) has an implementation so far, so
 * a shape may still change when its first call site is built. What an app records today stays on `ObservabilityPort`
 * (`../observability.js`) and `AiTraceSink` (`../ai-trace/index.js`); this folder only adds. */
export type * from './signals.js';
export type * from './fatal.js';
export type * from './rows.js';
export type * from './store.js';
export type * from './exporter.js';
export type * from './routes.js';
export type * from './slots.js';
export type * from './page.js';
