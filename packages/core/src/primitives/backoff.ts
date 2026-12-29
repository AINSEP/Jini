/** `baseMs * factor ** step`, capped at `maxMs`. Callers own jitter and how `step` counts attempts. */
export function exponentialBackoffMs(
  { baseMs, step }: { readonly baseMs: number; readonly step: number },
  { maxMs = Number.POSITIVE_INFINITY, factor = 2 }: { readonly maxMs?: number; readonly factor?: number } = {},
): number {
  return Math.min(maxMs, baseMs * factor ** step);
}
