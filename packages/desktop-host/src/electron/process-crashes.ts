import { randomUUID } from 'node:crypto';
import type { ObservabilitySignalSink } from '@jini-ai/core/contracts/observability-module';

interface ElectronProcessExit {
  readonly reason: string;
  readonly exitCode: number;
}

type RendererListener = (event: unknown, contents: unknown, details: ElectronProcessExit) => void;
type HelperListener = (event: unknown, details: ElectronProcessExit) => void;

export interface ElectronProcessCrashOptions {
  /** The Electron app's two process-exit events. */
  readonly app: {
    on(event: 'render-process-gone', listener: RendererListener): unknown;
    on(event: 'child-process-gone', listener: HelperListener): unknown;
    removeListener(event: 'render-process-gone', listener: RendererListener): unknown;
    removeListener(event: 'child-process-gone', listener: HelperListener): unknown;
  };
  readonly signals: ObservabilitySignalSink;
  readonly appVersion: string;
}

/** Keep live Electron process exits in the same local trace as other process crashes. */
export function recordElectronProcessCrashes(options?: ElectronProcessCrashOptions): () => void {
  // Hosts without a local crash sink have no observer to release.
  if (options === undefined) return () => {};
  const { app, signals, appVersion } = options;
  const record = (role: 'electron-renderer' | 'electron-helper', { reason, exitCode }: ElectronProcessExit): void => {
    // A clean exit is emitted during normal window and helper teardown.
    if (reason === 'clean-exit') return;
    signals.record({
      kind: 'process_crash', crashId: randomUUID(), at: Date.now(), role,
      appVersion, launchId: null, reason, exitCode,
    });
  };
  const renderer: RendererListener = (_event, _contents, details) => record('electron-renderer', details);
  const helper: HelperListener = (_event, details) => record('electron-helper', details);
  app.on('render-process-gone', renderer);
  app.on('child-process-gone', helper);
  return () => {
    app.removeListener('render-process-gone', renderer);
    app.removeListener('child-process-gone', helper);
  };
}
