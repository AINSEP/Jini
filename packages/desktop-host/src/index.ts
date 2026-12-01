/** Shared desktop ports and utilities; the native assembly lives at ./electron. */
export * from './single-instance.js';
export * from './window-lifecycle.js';
export * from './windows-registry.js';
export * from './render-service.js';
export * from './url-capture.js';
export * from './shell.js';
export * from './ports.js';
export { createPreviewScheduler, type PreviewSchedulerPorts } from "./preview-scheduler.js";
