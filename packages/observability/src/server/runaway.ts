/** @file The runaway watch in the server part: what it counts, the freezes it is told of, and its own
 * reading of the processor and memory once a minute. */
import type { ObservabilitySignal, RunawaySettings, RunawayWarningSink } from '@jini-ai/core/contracts/observability-module';
import { createRunawayWatch, type RunawayWatch } from '../runaway/watch.js';
import { createCpuShareReader, type ProcessWatchHost } from './process-watch.js';
import { createRunawayCounters, type RunawayCounters } from './runaway-counting.js';

const TICK_MS = 60_000;

/** Settings of the warnings about work that does not stop. */
export interface ObservabilityWarningOptions {
  /** Also told of each warning, for example the app's notifier. Warnings are saved with or without it. */
  readonly sink?: RunawayWarningSink | undefined;
  /** Changes to `DEFAULT_RUNAWAY_SETTINGS`. */
  readonly settings?: Partial<RunawaySettings> | undefined;
}

export interface ServerRunaway extends RunawayCounters {
  /** Counts a freeze; other signals are left alone. */
  freeze(signal: ObservabilitySignal): void;
  configure(settings: Partial<RunawaySettings>): void;
  /** What was already raised today, so that it is not raised again. */
  restore(saved: Parameters<RunawayWatch['restore']>[0]): void;
  stop(): void;
}

/** A broken watch says so once: it runs on every call, so more would flood the reporter. */
function reportingOnce(onFailure: ((failure: { error: Error }) => void) | undefined): (work: () => void) => void {
  let reported = false;
  return work => {
    try {
      work();
    } catch (cause) {
      if (reported) return;
      reported = true;
      const error = new Error('OBSERVABILITY_RUNAWAY_WATCH_FAILED: calls or readings were not counted', { cause });
      // Reporter failures cannot reach the work being counted, including rejected notifications.
      void new Promise(resolve => resolve(onFailure?.({ error }))).catch(() => {});
    }
  };
}

/**
 * Counting and a tick once a minute, until `stop`.
 * @throws {InvalidRunawaySetting} A setting is outside its range; no timer is left running.
 */
export function createServerRunaway(
  { warnings, host }: { warnings: ObservabilityWarningOptions & { readonly sink: RunawayWarningSink }; host: ProcessWatchHost },
  { onFailure }: { onFailure?: ((failure: { error: Error }) => void) | undefined } = {},
): ServerRunaway {
  const watch = createRunawayWatch({ now: host.now, sink: warnings.sink }, { settings: warnings.settings ?? {} });
  const safely = reportingOnce(onFailure);
  const cpuShare = createCpuShareReader({ host });
  const stop = host.every({
    intervalMs: TICK_MS,
    work: () => { safely(() => { watch.tick({ cpuCores: cpuShare() }, { rssBytes: host.memoryUsage().rss }); }); },
  });
  return {
    ...createRunawayCounters({ count: required => watch.count(required), monotonicNow: host.monotonicNow, safely }),
    freeze: signal => { safely(() => { if (signal.kind === 'freeze') watch.freeze({}); }); },
    configure: settings => watch.configure({ settings }),
    restore: saved => { safely(() => watch.restore(saved)); },
    stop,
  };
}
