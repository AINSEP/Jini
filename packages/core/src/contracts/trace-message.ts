import { traceIdsFromTraceparent, type TraceMessagePort } from './observability-module/trace-context.js';
import { readTrackerValue, runInTracker, settleTracker, startTrackedLifecycle } from '../errors/idioms.js';

function contextOf(value: unknown): { traceparent?: string } {
  return typeof value === 'string' && value.length === 55 && traceIdsFromTraceparent({ traceparent: value })
    ? { traceparent: value } : {};
}

/** Copy only the active W3C parent onto each worker or child message. */
export function captureTraceContext({ observability }: { observability: Pick<TraceMessagePort, 'activeTraceparent'> }) {
  return contextOf(readTrackerValue({ read: () => observability.activeTraceparent?.() }));
}

/** Scope one received message. The receiver supplies the fixed operation name locally. */
export async function runTracedMessage<T>({ observability, name, traceparent, work }: {
  observability: Pick<TraceMessagePort, 'trackOperation'>;
  name: string;
  traceparent?: unknown;
  work: () => T | Promise<T>;
}): Promise<T> {
  const tracker = startTrackedLifecycle({ start: () => observability.trackOperation({ name, ...contextOf(traceparent) }) });
  let failed = true;
  try {
    const result = await runInTracker({ tracker, work });
    failed = false;
    return result;
  } finally {
    settleTracker({ end: () => tracker?.end({ failed, outcome: failed ? 'failed' : 'completed' }) });
  }
}
