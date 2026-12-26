import type { AgentEvent } from '@jini-ai/core/contracts/site/chat-core';

export const RUN_TIMING_EVENT = 'run_timing';

export interface ToolTiming {
  id: string;
  name: string;
  startedAt: number;
  endedAt?: number;
}

/** One daemon attempt, stored with the assistant's existing transcript JSON. */
export interface RunTiming {
  runId: string;
  queuedAt?: number;
  startedAt: number;
  firstTokenAt?: number;
  approvalWaitMs?: number;
  tools: ToolTiming[];
}

export function timingRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function isTimingMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
}

function isOptionalMs(value: unknown): boolean {
  return value === undefined || isTimingMs(value);
}

function isToolTiming(value: unknown): value is ToolTiming {
  const tool = timingRecord(value);
  return typeof tool?.id === 'string' && typeof tool.name === 'string'
    && isTimingMs(tool.startedAt) && isOptionalMs(tool.endedAt);
}

function isRunTiming(value: unknown): value is RunTiming {
  const timing = timingRecord(value);
  if (typeof timing?.runId !== 'string' || !isTimingMs(timing.startedAt)) return false;
  if (![timing.queuedAt, timing.firstTokenAt, timing.approvalWaitMs].every(isOptionalMs)) return false;
  return Array.isArray(timing.tools) && timing.tools.every(isToolTiming);
}

export function savedRunTimings(events: readonly AgentEvent[] | undefined): RunTiming[] {
  const runs = new Map<string, RunTiming>();
  for (const event of events ?? []) {
    if (event.kind === 'ext' && event.name === RUN_TIMING_EVENT && isRunTiming(event.data)) {
      runs.set(event.data.runId, event.data);
    }
  }
  return [...runs.values()];
}
