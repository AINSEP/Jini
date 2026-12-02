/** Shared desktop ports and utilities; the native assembly lives at ./electron. */
export * from './single-instance.js';
export * from './window-lifecycle.js';
export * from './protocol.js';
export * from './sidecar.js';
export * from './paths.js';
export * from './config.js';
export * from './logging.js';
export * from './windows-registry.js';
export * from './bridge.js';
export * from './render-service.js';
export * from './url-capture.js';
export * from './shell.js';
export * from './ports.js';
export { createPreviewScheduler, type PreviewSchedulerPorts } from "./preview-scheduler.js";
