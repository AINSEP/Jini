import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { EventEnvelope, OutboxWorkerArgs, OutboxWorkerOptions, ScheduledTask } from './ports.js';
import { DEFAULT_OUTBOX_DRAIN_INTERVAL_MS, resolvePolicy } from './policy.js';
import { processOutbox } from './worker.js';

import type { OutboxDrainer } from '@jini-ai/core/contracts/site/events-outbox';
export type { OutboxDrainer } from '@jini-ai/core/contracts/site/events-outbox';

type QueueMetrics = {
  readDepth(required: Record<string, never>, _optional?: Record<string, never>): Promise<number>;
  metric: ObservabilityPort['metric'];
};

/** Sample durable queue depth without overlapping reads or delaying delivery. */
function createQueueDepthSampler(options: { queueMetrics?: QueueMetrics }) {
  let inFlight = false;
  return async function sampleQueueDepth(): Promise<void> {
    if (!options.queueMetrics || inFlight) return;
    inFlight = true;
    try {
      // Durable depth includes work beyond this drain; the claimed count is not queue depth.
      const value = await options.queueMetrics.readDepth({});
      await options.queueMetrics.metric({ name: 'outbox.queue_depth', value }, { kind: 'gauge' });
    } catch {} finally { inFlight = false; }
  };
}

/** Schedule only after each drain settles. stop waits for the current bounded drain, not late handlers.
 *
 * Before 2026-09-14, only inline route drains delivered rows. Commands that merely enqueued
 * events left them waiting until an unrelated write drained the queue. Start this loop only in
 * the process whose bus carries the real handlers, and only after they are subscribed. A drain
 * elsewhere can mark a row delivered without executing its intended effects (see enqueue-only).
 * One drain runs at a time: a full batch reschedules at once, otherwise the one-second default
 * idle interval bounds event latency. Bounded per-row delivery prevents a hung handler stalling
 * the loop. Retry/backoff/terminal policy stays in processOutbox, so failure of one row does not
 * prevent later rows from flowing. Drain errors, including database locking, go to onError and
 * retry after the idle interval; a throwing reporter cannot terminate the loop.
 * Inline drains remain safe alongside this loop because claims are atomic. Claim leases recover
 * after dead or overrunning claimers, so delivery is still at least once, requiring idempotent effects.
 * Scheduler callbacks defer even for zero delay; host Node timers must be unref-ed so this loop
 * never keeps the process alive by itself. stop is idempotent, cancels future scheduling and waits
 * for the bounded in-flight drain, while late handlers remain observed independently.
 * @complexity O(batchSize) publish attempts per drain; O(1) state between drains. */
export function startOutboxDrainer<Event extends EventEnvelope>(
  required: OutboxWorkerArgs<Event>,
  optional: OutboxWorkerOptions & { intervalMs?: number; onError?: (error: unknown) => void;
    queueMetrics?: QueueMetrics } = {},
): OutboxDrainer {
  const policy = resolvePolicy({ options: optional });
  const intervalMs = optional.intervalMs ?? DEFAULT_OUTBOX_DRAIN_INTERVAL_MS;
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 0) throw new RangeError('outbox intervalMs must be a nonnegative integer');
  const onError = optional.onError ?? ((error: unknown) => required.logger.error({
    message: '[outbox-drainer] drain failed; retrying after the idle interval',
  }, { error }));
  const sampleQueueDepth = createQueueDepthSampler(optional);
  const { scheduler } = required;
  let stopped = false;
  let generation = 0;
  let timer: ScheduledTask | undefined;
  let inFlight: Promise<void> = Promise.resolve();
  /** Schedule only after settlement; generation also rejects a stale queued callback. */
  const schedule = (delayMs: number): void => {
    if (stopped) return;
    const ticket = ++generation;
    timer = scheduler.schedule({ delayMs, callback: () => {
      if (stopped || ticket !== generation) return;
      ++generation;
      // Publish the whole flight before invoking host code, so a reentrant stop observes it.
      inFlight = Promise.resolve().then(run);
    } });
  };
  const run = async (): Promise<void> => {
    let claimed = 0;
    try { claimed = await processOutbox(required, policy); void sampleQueueDepth(); }
    catch (error) {
      try { onError(error); } catch { /* A throwing reporter cannot kill delivery. */ }
    }
    schedule(claimed >= policy.batchSize ? 0 : intervalMs);
  };
  schedule(0);
  return {
    async stop() {
      if (!stopped) { stopped = true; timer?.cancel(); }
      await inFlight;
    },
  };
}
