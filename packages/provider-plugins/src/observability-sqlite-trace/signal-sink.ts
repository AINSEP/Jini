/**
 * @file Takes observability signals into the store's write queue. `record` never throws and never
 * waits: a signal it cannot keep is reported, and the work that sent it carries on.
 */
import type { ObservabilitySignal, ObservabilitySignalSink } from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceDatabase } from './contract.js';
import { storeCrashes } from './crash-import.js';
import { buildCrashRecord, type CrashSettings } from './crash-record.js';
import { signalStatements, type SignalSettings } from './signal-rows.js';
import type { Statement } from './statements.js';

export interface SignalQueue {
  writeGroup(create: () => readonly Statement[]): boolean;
  use<T>(work: (db: SqliteTraceDatabase) => Promise<T>): Promise<T>;
}

export function createSignalSink({ queue, settings, crash, normalize, report }: {
  queue: SignalQueue; settings: SignalSettings; crash: CrashSettings;
  /** Protects the ids a signal is joined by, as the rows it joins had theirs protected. */
  normalize: (signal: ObservabilitySignal) => ObservabilitySignal;
  report: (input: { error: unknown }) => void;
}): ObservabilitySignalSink {
  /** A crash of another process, seen by this one. */
  function saveCrash(signal: Extract<ObservabilitySignal, { kind: 'process_crash' }>): void {
    const record = buildCrashRecord({ report: { crash: signal }, settings: crash });
    queue.use(db => storeCrashes(db, [record])).catch((error: unknown) => report({ error }));
  }

  return {
    record(signal) {
      try {
        if (signal.kind === 'process_crash') return saveCrash(signal);
        const statements = signalStatements(normalize(signal), settings);
        if (statements.length > 0) queue.writeGroup(() => statements);
      } catch (error) {
        report({ error });
      }
    },
  };
}
