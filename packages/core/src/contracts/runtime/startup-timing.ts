import { orFallbackSync } from '../../errors/idioms.js';

export type StartupPhase = 'start' | 'end' | 'point';

export type StartupStage =
  | 'run.start' | 'run.complete'
  | 'model.discovery' | 'model.discovery-skipped' | 'model.cache-hit' | 'model.cache-join' | 'model.disk-cache' | 'model.queue' | 'model.probe'
  | 'home.config-validate' | 'home.create' | 'home.config-write' | 'home.state-links'
  | 'process.spawn' | 'stream.provider-wait' | 'stream.cli-startup' | 'stream.model-wait' | 'stream.terminal-expected' | 'stream.terminal-missing'
  | 'stream.first-stdout' | 'stream.first-provider-output' | 'stream.thread-started' | 'stream.first-tool' | 'stream.first-text' | 'stream.turn-completed'
  | 'mcp.stdio' | 'mcp.descriptors' | 'mcp.initialize' | 'mcp.first-list';

export interface StartupMark {
  readonly name: StartupStage;
  readonly phase: StartupPhase;
  readonly count?: number;
}

/** Elapsed time is relative to one run in its emitting process, never a wall-clock timestamp. */
export interface StartupSpan extends StartupMark {
  readonly runId: string;
  readonly elapsedMs: number;
}

export type StartupTrace = (mark: StartupMark) => void;
export type StartupSpanSink = (span: StartupSpan) => void;

/** Only project known fields. Diagnostics must never change the outcome of a launch. */
export function createStartupTrace({ runId, nowMs, sink }: { runId: string; nowMs: () => number; sink: StartupSpanSink },
  _optional: Record<string, never> = {},
): StartupTrace {
  // Diagnostics cannot block the run.
  const origin = orFallbackSync({ work: () => nowMs(), fallback: undefined, step: 'startup trace clock' });
  let previous = 0;
  return ({ name, phase, count }) => {
    if (origin === undefined) return;
    // An unavailable diagnostics sink must not fail startup.
    orFallbackSync({ step: 'startup span sink', fallback: undefined, work: () => {
      const elapsed = nowMs() - origin;
      if (!Number.isFinite(elapsed)) return;
      previous = Math.max(previous, elapsed);
      sink({ runId, name, phase, elapsedMs: previous, ...(count === undefined ? {} : { count }) });
    } });
  };
}

/** Pair even failed operations so a host can distinguish work time from the following stage. */
export function timeStartupWork<T>({ name, trace, work }: {
  name: StartupStage; trace: StartupTrace | undefined; work: () => Promise<T>;
}, _optional: Record<string, never> = {}): Promise<T> {
  if (!trace) return work();
  return measure();

  async function measure(): Promise<T> {
    trace?.({ name, phase: 'start' });
    try { return await work(); } finally { trace?.({ name, phase: 'end' }); }
  }
}
