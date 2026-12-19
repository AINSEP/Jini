/** Attribute synchronous stalls using a host-supplied monotonic clock in milliseconds.
 * The host schedules samples and supplies static operation names.
 */
export function createStallWatchdog({ now, intervalMs, thresholdMs, report }: {
  now: () => number;
  intervalMs: number;
  thresholdMs: number;
  report: (event: { operation: string; durationMs: number }) => void;
}): { sample(): void; measure<T>(input: { operation: string; work: () => T }): T } {
  let lastSampleAt = now();
  let lastClockAt = lastSampleAt;
  let latestAttributedEnd = -Infinity;
  let clockEpoch = 0;

  function readClock(): number {
    const at = now();
    // Samples and open spans from the previous clock epoch cannot establish a duration.
    if (at < lastClockAt) {
      lastSampleAt = at;
      latestAttributedEnd = -Infinity;
      clockEpoch++;
    }
    lastClockAt = at;
    return at;
  }

  function emit(event: { operation: string; durationMs: number }): void {
    try {
      report(event);
    } catch {
      // A diagnostics observer must not change the work's result or original throw.
    }
  }

  function finishSpan({ operation, startedAt, epoch }: {
    operation: string; startedAt: number; epoch: number;
  }): void {
    const endedAt = readClock();
    const durationMs = endedAt - startedAt;
    // The inner qualifying span finishes first and owns this overlapping stall.
    if (epoch !== clockEpoch || latestAttributedEnd > startedAt || durationMs <= thresholdMs) return;
    latestAttributedEnd = endedAt;
    emit({ operation, durationMs: Math.ceil(durationMs) });
  }

  return {
    sample() {
      const at = readClock();
      const previous = lastSampleAt;
      const excess = at - previous - intervalMs;
      lastSampleAt = at;
      // A qualifying measured span in this sample window already attributed the stall.
      if (latestAttributedEnd > previous || excess <= thresholdMs) return;
      emit({ operation: 'event_loop', durationMs: Math.ceil(excess) });
    },
    measure<T>({ operation, work }: { operation: string; work: () => T }): T {
      const startedAt = readClock();
      const epoch = clockEpoch;
      try {
        return work();
      } finally {
        finishSpan({ operation, startedAt, epoch });
      }
    },
  };
}
