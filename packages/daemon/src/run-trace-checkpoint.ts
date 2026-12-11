import { randomUUID } from 'node:crypto';
import { parseW3cTraceparent, type TraceIds } from '@jini-ai/core/contracts/observability';
import { isNonArrayRecord } from '@jini-ai/core/records';
import type { EventLogEntry } from './event-log.js';
import type { RunRecord } from './run-lifecycle-registry.js';

export const TRACE_RESUME_CHECKPOINT = 'ai_trace_resume';

export interface RunTraceCheckpoint {
  readonly rootTraceId: string;
  readonly lastSpanId: string;
  readonly resumeCount: number;
}

export interface RunTraceSegment {
  readonly ids: TraceIds;
  readonly checkpoint: RunTraceCheckpoint;
  readonly link?: TraceIds;
}

const TRACE_ID = /^(?!0{32}$)[a-f0-9]{32}(?![\s\S])/;
const SPAN_ID = /^(?!0{16}$)[a-f0-9]{16}(?![\s\S])/;

/** The bridge's credential binds the run. The supplied value can only choose a parent within it. */
export function resolveRunTraceparent({ active, supplied }: { active: string | undefined; supplied: string | undefined }): string | undefined {
  const activeIds = parseW3cTraceparent({ value: active });
  if (!activeIds) return undefined;
  const ids = parseW3cTraceparent({ value: supplied });
  return ids?.traceId === activeIds.traceId ? supplied : active;
}

export function createRunTraceAccess({ runs }: { runs: ReadonlyMap<string, RunRecord> }) {
  return {
    activeTraceparent({ runId }: { runId: string }): string | undefined {
      return runs.get(runId)?.activeTraceparent;
    },
    setActiveTraceparent({ runId, traceparent }: { runId: string; traceparent: string }): void {
      const record = runs.get(runId);
      const ids = parseW3cTraceparent({ value: traceparent });
      if (record?.status.state !== 'running' || !ids) return;
      record.activeTraceparent = traceparent;
      const checkpoint = record.aiTraceCheckpoint;
      if (checkpoint?.resumeCount === 0 && checkpoint.rootTraceId === ids.traceId) {
        record.aiTraceCheckpoint = { ...checkpoint, lastSpanId: ids.spanId };
      }
    },
  };
}

export function newTraceId(_required: Record<string, never>): string {
  return randomUUID().replaceAll('-', '');
}

export function createTraceSegment({ runId, previous }: { runId: string; previous?: RunTraceCheckpoint | undefined }, { resume = false }: { resume?: boolean } = {}): RunTraceSegment {
  if (previous) {
    return {
      ids: { traceId: newTraceId({}), spanId: newTraceId({}).slice(0, 16) },
      link: { traceId: previous.rootTraceId, spanId: previous.lastSpanId },
      checkpoint: { ...previous, resumeCount: previous.resumeCount + 1 },
    };
  }
  const traceId = !resume && TRACE_ID.test(runId) ? runId : newTraceId({});
  const spanId = newTraceId({}).slice(0, 16);
  return { ids: { traceId, spanId }, checkpoint: { rootTraceId: traceId, lastSpanId: spanId, resumeCount: resume ? 1 : 0 } };
}

export function traceCheckpointFields({ checkpoint }: { checkpoint: RunTraceCheckpoint | undefined }): { aiTraceCheckpoint?: RunTraceCheckpoint } {
  return checkpoint ? { aiTraceCheckpoint: checkpoint } : {};
}

function isTraceCheckpoint(candidate: { value: unknown }): candidate is { value: RunTraceCheckpoint } {
  if (!isNonArrayRecord(candidate)) return false;
  const { rootTraceId, lastSpanId, resumeCount } = candidate.value;
  return typeof rootTraceId === 'string' && TRACE_ID.test(rootTraceId)
    && typeof lastSpanId === 'string' && SPAN_ID.test(lastSpanId)
    && typeof resumeCount === 'number' && Number.isSafeInteger(resumeCount) && resumeCount >= 0;
}

export function readTraceCheckpoint({ entry }: { entry: EventLogEntry | undefined }): RunTraceCheckpoint | undefined {
  const candidate = { value: entry?.data };
  if (!isNonArrayRecord(candidate)) return undefined;
  const checkpoint = { value: candidate.value.aiTraceCheckpoint };
  return isTraceCheckpoint(checkpoint) ? checkpoint.value : undefined;
}

export function publicRunPayload({ entry }: { entry: EventLogEntry }): unknown {
  if (entry.event !== 'start' && entry.event !== 'end') return entry.data;
  const candidate = { value: entry.data };
  if (!isNonArrayRecord(candidate) || !Object.hasOwn(candidate.value, 'aiTraceCheckpoint')) return entry.data;
  const { aiTraceCheckpoint: _checkpoint, ...payload } = candidate.value;
  return payload;
}
