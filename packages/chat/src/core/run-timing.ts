import type { AgentEvent } from '@jini-ai/core/contracts/site/chat-core';

/** The daemon's opt-in summary carried on the `end` frame. */
export const RUN_TIMING_EVENT = 'run_timing';
/** The finalizer's per-attempt record, built from the run's stream frames. */
export const RUN_ATTEMPT_TIMING_EVENT = 'run_attempt_timing';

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
    if (event.kind === 'ext' && event.name === RUN_ATTEMPT_TIMING_EVENT && isRunTiming(event.data)) {
      runs.set(event.data.runId, event.data);
    }
  }
  return [...runs.values()];
}

interface Summary {
  readonly startedAt: number;
  readonly firstTokenAt?: number;
  readonly approvalWaitMs?: number;
  readonly tools: readonly { readonly name: string; readonly durationMs: number }[];
  readonly toolsTruncated?: true;
}

function millis(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
}

function toolTiming(value: unknown): Summary['tools'][number][] {
  if (value === null || typeof value !== 'object') return [];
  const { name, durationMs } = value as { name?: unknown; durationMs?: unknown };
  return typeof name === 'string' && millis(durationMs) ? [{ name: name.slice(0, 96), durationMs }] : [];
}

/** Accept old messages and untrusted stored extension data without manufacturing a duration. */
export function readRunTiming(value: unknown): Summary | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const { startedAt, firstTokenAt, approvalWaitMs, tools, toolsTruncated } = value as Partial<Summary>;
  if (!millis(startedAt)) return undefined;
  return {
    startedAt,
    ...(millis(firstTokenAt) && firstTokenAt >= startedAt ? { firstTokenAt } : {}),
    ...(millis(approvalWaitMs) ? { approvalWaitMs } : {}),
    tools: Array.isArray(tools) ? tools.slice(0, 64).flatMap(toolTiming) : [],
    ...(toolsTruncated === true ? { toolsTruncated } : {}),
  };
}
