/** Stdio MCP server idle lifecycle with injected timers and no filesystem or network I/O. */
/** Scheduling boundary for hosts that manage their own timer lifecycle. */
export interface McpIdleTimerPort {
  schedule(args: { callback: () => void; delayMs: number }): ReturnType<typeof setTimeout>;
  cancel(args: { handle: ReturnType<typeof setTimeout> }): void;
}

const defaultTimers: McpIdleTimerPort = {
  schedule: ({ callback, delayMs }) => setTimeout(callback, delayMs),
  cancel: ({ handle }) => clearTimeout(handle),
};

interface McpIdleExitControllerOptions {
  idleMs: number;
  onIdle: (required: Record<string, never>) => void;
}

// SEC-RB-011: an unvalidated `idleMs` (negative, `NaN`, `Infinity`, or a
// non-integer) would either schedule an immediately/never-firing timer or
// hand `setTimeout` a value it silently coerces in surprising ways. Bound it
// to a sane, documented range instead: reject anything that isn't a finite
// positive integer (a caller bug, not something to silently paper over), and
// clamp anything absurdly large down to a one-day ceiling rather than
// scheduling an effectively-infinite timer.
const MIN_IDLE_MS = 1;
const MAX_IDLE_MS = 24 * 60 * 60 * 1000; // 24h

function normalizeIdleMs(idleMs: number): number {
  if (typeof idleMs !== 'number' || !Number.isFinite(idleMs) || !Number.isInteger(idleMs) || idleMs < MIN_IDLE_MS) {
    throw new RangeError(
      `createMcpIdleExitController: idleMs must be a finite positive integer (>= ${MIN_IDLE_MS}ms), got ${String(idleMs)}`,
    );
  }
  return Math.min(idleMs, MAX_IDLE_MS);
}

/**
 * Create an idle-exit controller that calls `onIdle` after `idleMs` of
 * inactivity. Activity is tracked via `noteActivity({})` and `trackRequest({ fn })`;
 * in-flight requests defer the idle timer. Used to auto-close a long-running
 * stdio MCP server process after a period of no tool calls.
 * @param options Idle duration in ms (finite positive integer, clamped to a
 *   24h ceiling — throws `RangeError` otherwise) and the callback to invoke on idle.
 * @returns An object with `noteActivity`, `trackRequest`, and `dispose` methods.
 */
export function createMcpIdleExitController({
  idleMs,
  onIdle,
}: McpIdleExitControllerOptions, { timers = defaultTimers }: { timers?: McpIdleTimerPort } = {}) {
  const effectiveIdleMs = normalizeIdleMs(idleMs);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = 0;
  let disposed = false;

  const clear = () => {
    if (timer) {
      timers.cancel({ handle: timer });
      timer = null;
    }
  };

  const schedule = () => {
    if (disposed) return;
    clear();
    timer = timers.schedule({ callback: () => {
      // `dispose({})` always clears the pending timer and `schedule()` bails when
      // already disposed, so this callback can only fire while live.
      timer = null;
      if (inFlight > 0) {
        schedule();
        return;
      }
      disposed = true;
      onIdle({});
    }, delayMs: effectiveIdleMs });
  };

  schedule();

  return idleControllerOperations({ schedule, clear, isDisposed: () => disposed,
    dispose: () => { disposed = true; }, changeInFlight: delta => (inFlight += delta) });
}

function idleControllerOperations(state: {
  schedule: () => void; clear: () => void; isDisposed: () => boolean;
  dispose: () => void; changeInFlight: (delta: number) => number;
}) {
  return {
    noteActivity(_required: Record<string, never>) {
      state.schedule();
    },
    async trackRequest<T>({ fn }: { fn: (required: Record<string, never>) => T | Promise<T> }): Promise<T> {
      if (state.isDisposed()) {
        return fn({});
      }
      state.changeInFlight(1);
      // Deliberately does NOT call `schedule()` here (SEC-RB-011): a request
      // starting while the timer is already running doesn't need to reset
      // the deadline — the timer, if it fires mid-flight, already re-checks
      // `inFlight` and reschedules itself (above), and completion below
      // reschedules once the last in-flight request finishes. Rescheduling
      // on every concurrent request start instead caused needless
      // clearTimeout/setTimeout churn under load with no behavioral benefit.
      try {
        return await fn({});
      } finally {
        const inFlight = state.changeInFlight(-1);
        if (inFlight === 0) {
          state.schedule();
        }
      }
    },
    dispose(_required: Record<string, never>) {
      state.dispose();
      state.clear();
    },
  };
}
