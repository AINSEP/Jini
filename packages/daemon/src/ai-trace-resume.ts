/** @file What a run's trace leaves behind for a later attempt of the same run, and how the two are linked. */
import { randomBytes } from 'node:crypto';
import type { ObservabilityPort, TraceIds } from '@jini-ai/core/contracts/observability';
import { DEFAULT_MAX_TERMINAL_RUNS } from './run-lifecycle-registry.js';

/** What a resumed attempt reuses. `parentTrace` is the host request that started the run. */
export interface TraceOrigin { agentId: string; sessionId: string | null; parentTrace?: TraceIds | undefined }
/** A closed trace whose run may resume; `endCursor` is where its recorded history stops. */
export interface EndedTrace extends TraceOrigin { endCursor?: string | undefined }

/** Holds as many runs as the lifecycle itself keeps resumable, oldest out first. */
export function createEndedTraces() {
  const ended = new Map<string, EndedTrace>();
  return {
    keep({ runId, origin, endCursor }: { runId: string; origin: TraceOrigin; endCursor?: string | undefined }): void {
      const { agentId, sessionId, parentTrace } = origin;
      ended.delete(runId);
      ended.set(runId, { agentId, sessionId, parentTrace, endCursor });
      for (const oldest of ended.keys()) {
        if (ended.size <= DEFAULT_MAX_TERMINAL_RUNS) return;
        ended.delete(oldest);
      }
    },
    /** A run that another process ended left nothing here. */
    take(runId: string): EndedTrace {
      const origin = ended.get(runId) ?? { agentId: 'unknown', sessionId: null };
      ended.delete(runId);
      return origin;
    },
    clear: () => ended.clear(),
  };
}

/** Links a resumed attempt to the run's first trace when no host request connects the two. */
export function linkToFirstAttempt({ runId, at, observability, safely }: {
  runId: string; at: number; observability: Pick<ObservabilityPort, 'recordFinished'> | undefined;
  safely: (args: { action: () => void }) => void;
}): TraceIds {
  const spanContext = { traceId: runId, spanId: randomBytes(8).toString('hex') };
  safely({ action: () => observability?.recordFinished?.({
    kind: 'run', name: 'run.resumed', traceId: runId, spanContext, startedAt: at, durationMs: 0, outcome: 'accepted', failed: false,
  }) });
  return spanContext;
}
