/** `baseMs * factor ** step`, capped at `maxMs`. Callers own jitter and how `step` counts attempts. */
export function exponentialBackoffMs(
  { baseMs, step }: { readonly baseMs: number; readonly step: number },
  { maxMs = Number.POSITIVE_INFINITY, factor = 2 }: { readonly maxMs?: number; readonly factor?: number } = {},
): number {
  return Math.min(maxMs, baseMs * factor ** step);
}

/** Apply equal jitter after capping. The caller owns validation of its random sample. */
export function equalJitterMs({ cappedMs, sample }: { cappedMs: number; sample: number }, _options = {}): number {
  const half = cappedMs / 2;
  return Math.round(half + sample * half);
}
