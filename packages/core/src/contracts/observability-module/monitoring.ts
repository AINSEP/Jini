import { tryRecordFailureReference, type ErrorReporter } from '../../errors/reporter.js';
import { observed, orFallbackSync } from '../../errors/idioms.js';
import type { ObservabilityPort } from '../observability.js';

/** Fixed symptoms recorded at the operation that owns the outcome. */
export type MonitoringSymptom =
  | 'post.save.failed'
  | 'post.autosave.failed'
  | 'form.submit.failed'
  | 'publish.failed'
  | 'daemon.restart.unexpected'
  | 'daemon.stalled';

/** The owner records one occurrence per failed operation or daemon incident. */
export interface MonitoringSymptomCounter {
  increment(required: { readonly symptom: MonitoringSymptom }): void;
}

/** Host-owned configuration. Adapters translate the same rule into their service's vocabulary. */
export interface MonitoringAlertRule {
  readonly id: string;
  readonly enabled: boolean;
  readonly symptom: MonitoringSymptom;
  /** Positive duration of the rolling lookback window in seconds. */
  readonly windowSeconds: number;
  /** Alert when the count in the window reaches this positive integer. */
  readonly threshold: number;
  /** Host-owned reference to a configured notification destination. */
  readonly destinationRef: string;
}

export interface MonitoringAlertAdapter {
  /** Idempotently apply the rule by its stable ID. Disabled rules must stop sending alerts. */
  put(required: { readonly rule: MonitoringAlertRule }): Promise<void>;
  remove(required: { readonly id: string }): Promise<void>;
}

export interface MonitoringUptimeCheck {
  readonly id: string;
  readonly enabled: boolean;
  /** A host-validated public HTTPS endpoint with no embedded credentials. */
  readonly url: string;
  readonly intervalSeconds: number;
  readonly timeoutSeconds: number;
}

export interface MonitoringUptimeAdapter {
  put(required: { readonly check: MonitoringUptimeCheck }): Promise<void>;
  remove(required: { readonly id: string }): Promise<void>;
}

export interface MonitoringSourceMap {
  /** Release and asset must match the values reported with runtime errors. */
  readonly release: string;
  readonly asset: string;
  readonly content: Uint8Array;
}

export interface MonitoringSourceMapAdapter {
  /** Upload an explicitly selected build artifact for the configured project. */
  upload(required: { readonly sourceMap: MonitoringSourceMap }): Promise<void>;
}

/** Feed occurrence counters into the existing local and export metric pipeline. */
export function createMonitoringSymptomCounter({ observability }: {
  readonly observability: Pick<ObservabilityPort, 'metric'>;
}, _optional: Record<string, never> = {}): MonitoringSymptomCounter {
  return { increment: ({ symptom }) => observed({
    // Capture asynchronous metric adapter failures without interrupting the write owner.
    promise: Promise.resolve().then(() => observability.metric({ name: symptom, value: 1 }, { kind: 'counter' })),
  }) };
}

/** A broken counter cannot change the result of the operation it observes. */
export function recordMonitoringSymptom({ counter, symptom }: {
  readonly counter: MonitoringSymptomCounter | undefined;
  readonly symptom: MonitoringSymptom;
}, { reporter }: { readonly reporter?: Pick<ErrorReporter, 'record'> | undefined } = {}): void {
  orFallbackSync({ work: () => counter?.increment({ symptom }), fallback: undefined, step: 'Record monitoring symptom' },
    { observe: ({ error, step }) => { tryRecordFailureReference({ error, step, operation: 'monitoring.counter' }, { reporter }); } });
}

/** Count a rejected persistence operation and propagate the original error unchanged. */
export async function observeMonitoringFailure<T>({ counter, symptom, work }: {
  readonly counter: MonitoringSymptomCounter | undefined;
  readonly symptom: MonitoringSymptom;
  readonly work: () => Promise<T>;
}, { expected }: { readonly expected?: (error: unknown) => boolean } = {}): Promise<T> {
  try {
    return await work();
  } catch (error) {
    // Expected conflicts and missing rows do not indicate a failing service.
    if (!expected?.(error)) recordMonitoringSymptom({ counter, symptom });
    throw error;
  }
}

/** A log selected by the host's export policy and redacted before crossing the adapter boundary. */
export interface MonitoringLogRecord {
  readonly at: number;
  readonly level: 'debug' | 'info' | 'warn' | 'error';
  readonly message: string;
  /** A fixed subsystem name, so an individual user or request never becomes a series. */
  readonly subsystem: string;
}

export interface MonitoringLogExporter {
  exportLogs(required: { readonly records: readonly MonitoringLogRecord[] }): Promise<void>;
}
