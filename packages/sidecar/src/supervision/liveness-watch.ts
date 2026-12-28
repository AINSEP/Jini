import { recordMonitoringSymptom, type MonitoringSymptomCounter } from '@jini-ai/core/contracts/observability-module';
import { observed, orFallback } from '@jini-ai/core/errors/idioms';
import { tryRecordFailureReference, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { SupervisorScheduler } from './supervisor.js';

export interface DaemonLivenessProbe {
  /** Probe the published process identity. Honor the signal when the deadline or lifecycle ends. */
  readonly check: (required: { readonly pid: number; readonly signal: AbortSignal }) => Promise<boolean>;
  readonly intervalMs?: number;
  readonly timeoutMs?: number;
}

interface RunningWatch {
  readonly check: DaemonLivenessProbe['check'];
  readonly pid: number;
  readonly scheduler: SupervisorScheduler;
  readonly counter: MonitoringSymptomCounter;
  readonly reporter: Pick<ErrorReporter, 'record'> | undefined;
  readonly intervalMs: number;
  readonly timeoutMs: number;
}

function startWatch({ check, pid, scheduler, counter, reporter, intervalMs, timeoutMs }: RunningWatch): () => void {
  let stalled = false;
  let cancel = scheduleNext();

  function scheduleNext(): () => void {
    return scheduler.schedule({ delayMs: intervalMs, run: runProbe });
  }

  function runProbe(): void {
    let pending = true;
    const controller = new AbortController();
    const cancelDeadline = scheduler.schedule({ delayMs: timeoutMs, run: () => {
      controller.abort();
      settle(false);
    } });
    cancel = () => { pending = false; cancelDeadline(); controller.abort(); };

    function settle(healthy: boolean): void {
      // Late answers from a timed-out, parked or replaced process cannot affect the next probe.
      if (!pending) return;
      pending = false;
      cancelDeadline();
      cancel = scheduleNext();
      const newStall = !healthy && !stalled;
      stalled = !healthy;
      // Count an incident once until this process answers a healthy probe again.
      if (newStall) recordMonitoringSymptom({ counter, symptom: 'daemon.stalled' }, { reporter });
    }

    observed({ promise: orFallback({
      work: () => check({ pid, signal: controller.signal }), fallback: false, step: 'Probe running daemon liveness',
    }, { observe: ({ error, step }) => {
      // The counter owns repeated probe failures. Preserve the first transport error privately.
      if (pending && !stalled) tryRecordFailureReference({ error, step, operation: 'sidecar.supervisor' }, { reporter });
    } }).then(settle) });
  }

  return () => cancel();
}

export function createLivenessWatch({ probe, scheduler, counter, reporter }: {
  readonly probe: DaemonLivenessProbe | undefined;
  readonly scheduler: SupervisorScheduler;
  readonly counter: MonitoringSymptomCounter | undefined;
  readonly reporter: Pick<ErrorReporter, 'record'> | undefined;
}): ((pid: number) => () => void) | undefined {
  // A discovery file only proves startup. Running checks require a bound live health probe.
  if (!probe || !counter) return undefined;
  const intervalMs = probe.intervalMs ?? 30_000;
  const timeoutMs = probe.timeoutMs ?? Math.min(intervalMs, 5_000);
  if (!Number.isSafeInteger(intervalMs) || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > intervalMs) {
    throw new RangeError('Daemon liveness needs a positive timeout and an interval at least as long.');
  }
  return pid => startWatch({ check: input => probe.check(input), pid, scheduler, counter, reporter, intervalMs, timeoutMs });
}
