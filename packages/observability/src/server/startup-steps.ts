/**
 * @file Saves a run's start-up stages under that run's trace. The executor reports each stage as
 * milliseconds since its own start and nothing else keeps them, so the trace of an AI run began at
 * its first model turn.
 */
import { recordFinishedOperation, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { StartupSpan, StartupSpanSink } from '@jini-ai/core/contracts/runtime';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';

export interface StartupStepRecorderRequired {
  readonly port: Pick<ObservabilityPort, 'trackOperation' | 'recordFinished'>;
  /** Epoch milliseconds. Read once for each run, when it starts. */
  readonly now: () => number;
}

export interface StartupStepRecorderOptions {
  /** Runs followed at once; past it the oldest is forgotten, so a run that never ends cannot pile up. */
  readonly maxOpenRuns?: number;
  /** The trace a run is saved under. The daemon's AI trace uses the run id, which is the default. */
  readonly traceIdOf?: (runId: string) => string;
}

interface OpenRun {
  readonly startedAt: number;
  /** Stages started and not yet ended, with the run's elapsed time at their start. */
  readonly stages: Map<string, number>;
}

interface Recording {
  readonly port: Pick<ObservabilityPort, 'trackOperation' | 'recordFinished'>;
  readonly traceId: string;
  readonly run: OpenRun;
}

function save({ port, traceId, run }: Recording, name: string, from: number, to: number, outcome = 'ok'): void {
  recordFinishedOperation({ port, operation: {
    kind: 'startup', name, traceId, startedAt: run.startedAt + from, durationMs: to - from, outcome, failed: false,
  } });
}

function onStage(recording: Recording, { name, phase, elapsedMs }: StartupSpan): void {
  const { stages } = recording.run;
  if (phase === 'point') return save(recording, name, elapsedMs, elapsedMs);
  if (phase === 'start') {
    stages.set(name, elapsedMs);
    return;
  }
  const from = stages.get(name);
  if (from !== undefined) save(recording, name, from, elapsedMs);
  stages.delete(name);
}

/** A stage that never ended is often the one that explains the run, so it is saved, and says so. */
function finish(recording: Recording, at: number): void {
  for (const [name, from] of recording.run.stages) save(recording, name, from, at, 'unfinished');
}

function openRun(runs: Map<string, OpenRun>, span: StartupSpan, startedAt: number, limit: number): void {
  const oldest = runs.keys().next();
  if (runs.size >= limit && !oldest.done) runs.delete(oldest.value);
  runs.set(span.runId, { startedAt, stages: new Map() });
}

/** Give the result to the executor's `startupSpanSink`. A failure in it never reaches the run. */
export function createStartupStepRecorder(
  { port, now }: StartupStepRecorderRequired,
  { maxOpenRuns = 64, traceIdOf = (runId) => runId }: StartupStepRecorderOptions = {},
): StartupSpanSink {
  const runs = new Map<string, OpenRun>();
  const receive = (span: StartupSpan) => {
    // The time columns are whole numbers, and a wall clock never reports fractions.
    if (span.name === 'run.start') openRun(runs, span, Math.round(now() - span.elapsedMs), maxOpenRuns);
    const run = runs.get(span.runId);
    if (run === undefined) return;
    const recording = { port, traceId: traceIdOf(span.runId), run };
    onStage(recording, span);
    if (span.name !== 'run.complete') return;
    runs.delete(span.runId);
    finish(recording, span.elapsedMs);
  };
  return span => orFallbackSync({ step: 'startup step recording', fallback: undefined, work: () => receive(span) });
}
