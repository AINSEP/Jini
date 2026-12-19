import { createAiTraceRecorder, type AiTraceRunFinished, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { statusEvidence } from './run-failure.js';
import type { RunRecord } from './run-lifecycle-registry.js';

/** Local by default. Only a failed terminal entry enters this recorder, never a prompt or turn.
 * Use the lifecycle's retention and eviction policy instead of a second history of user data. */
export function createRunFailureTrace(runs: ReadonlyMap<string, RunRecord>) {
  function recordFailure(run: RunRecord, at: number): void {
    const { failure } = statusEvidence(run);
    if (!failure) return;
    const sink: AiTraceSink = {
      capture: 'full',
      record(event) {
        if (event.kind === 'run_finished') run.failureTrace = event;
      },
    };
    const recorder = createAiTraceRecorder({ sink, runId: run.status.id, agentId: 'unknown' }, { now: () => at });
    recorder.finish({ outcome: 'failed' }, { failure });
  }

  function readFailureTrace({ runId }: { runId: string }): AiTraceRunFinished | undefined {
    const event = runs.get(runId)?.failureTrace;
    return event && structuredClone(event);
  }
  return { recordFailure, readFailureTrace };
}
