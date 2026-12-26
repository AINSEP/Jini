export const RUN_TIMING_EVENT = 'run_timing';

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
