import { randomUUID } from 'node:crypto';
import type { ObservabilitySignalSink } from '@jini-ai/core/contracts/observability-module';

export interface ElectronProcessExit {
  readonly reason: string;
  readonly exitCode: number;
}

export interface ElectronProcessCrashOptions {
  readonly signals: ObservabilitySignalSink;
  readonly appVersion: string;
  /** Bind Electron app events and return their unsubscriber. */
  bind(listeners: {
    renderer(details: ElectronProcessExit): void;
    helper(details: ElectronProcessExit): void;
  }): () => void;
}

/** Keep live Electron process exits in the same local trace as other process crashes. */
export function recordElectronProcessCrashes({ signals, appVersion, bind }: ElectronProcessCrashOptions): () => void {
  const record = (role: 'renderer' | 'electron-helper', { reason, exitCode }: ElectronProcessExit): void => {
    // A clean exit is emitted during normal window and helper teardown.
    if (reason === 'clean-exit') return;
    signals.record({
      kind: 'process_crash', crashId: randomUUID(), at: Date.now(), role,
      appVersion, launchId: null, reason, exitCode,
    });
  };
  return bind({
    renderer: details => record('renderer', details),
    helper: details => record('electron-helper', details),
  });
}
