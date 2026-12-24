/**
 * @file Takes observability signals into the store's write queue. `record` never throws and never
 * waits: a signal it cannot keep is reported, and the work that sent it carries on.
 */
import type { ObservabilitySignal, ObservabilitySignalSink } from '@jini-ai/core/contracts/observability-module';
import { writeEvidence, type createEvidenceMasking } from './withheld-evidence.js';
import { announce, writeCrashes, type CrashImported } from './crash-import.js';
import { buildCrashRecord, type CrashSettings } from './crash-record.js';
import { signalStatements, type SignalSettings } from './signal-rows.js';
import type { Statement } from './statements.js';
import type { QueuedWrite } from './write-queue.js';

export interface SignalQueue {
  writeGroup(create: () => readonly Statement[]): boolean;
  writeRecord(write: QueuedWrite, incident: boolean): boolean;
  countLost(count?: number): void;
}

export function createSignalSink({ queue, settings, crash, normalize, report, imported, evidence }: {
  queue: SignalQueue; settings: SignalSettings; crash: CrashSettings;
  /** Protects the ids a signal is joined by, as the rows it joins had theirs protected. */
  normalize: (signal: ObservabilitySignal) => ObservabilitySignal;
  evidence?: ReturnType<typeof createEvidenceMasking>;
  report: (input: { error: unknown }) => void;
  imported?: CrashImported | undefined;
}): ObservabilitySignalSink {
  /** A crash of another process, seen by this one. */
  function saveCrash(signal: Extract<ObservabilitySignal, { kind: 'process_crash' }>): void {
    const record = buildCrashRecord({ report: { crash: signal }, settings: crash });
    queue.writeRecord(async (db, cache) => {
      const rule = evidence === undefined ? undefined : (id: string | null | undefined) => evidence.rule(db, cache, id);
      const added = await writeCrashes(db, [record], rule);
      return imported === undefined ? undefined : () => announce(added, imported, report);
    }, true);
  }

  return {
    countLost: ({ count }) => {
      if (Number.isSafeInteger(count) && count > 0) queue.countLost(count);
    },
    record(signal) {
      try {
        if (signal.kind === 'process_crash') return saveCrash(signal);
        const normalized = normalize(signal);
        const statements = signalStatements(normalized, settings);
        if (statements.length === 0) return;
        const trace = 'traceId' in normalized ? normalized.traceId : undefined;
        if (trace == null || evidence === undefined) {
          queue.writeGroup(() => statements);
        } else {
          queue.writeRecord(async (db, cache) => writeEvidence(db, statements, await evidence.rule(db, cache, trace)), false);
        }
      } catch (error) {
        queue.countLost();
        report({ error });
      }
    },
  };
}
