/** @module claude-limit-reset
 * Reads when a spent Claude plan limit resets, from the two structured forms the CLI sends.
 * A reset time written as prose ("resets 3pm") is not parsed: it needs the CLI's time zone.
 */
const EPOCH_SECONDS_IN_TEXT = /\blimit reached\|(\d{10})\b/i;

/**
 * The reset time a `rate_limit_event` frame reports, as epoch milliseconds.
 * @returns `undefined` when the frame reports no spent limit, or no time for it.
 */
export function rateLimitEventResetMs({ frame }: { frame: Record<string, unknown> }, _optional: Record<string, never> = {}): number | undefined {
  const info = frame.rate_limit_info;
  if (typeof info !== 'object' || info === null) return undefined;
  const { status, resetsAt } = info as { status?: unknown; resetsAt?: unknown };
  // The wire value is in epoch seconds.
  return status === 'rejected' && typeof resetsAt === 'number' && resetsAt > 0 ? resetsAt * 1000 : undefined;
}

/** The reset time older CLI versions put after the limit sentence (`...limit reached|<epoch seconds>`). */
export function limitTextResetMs({ text }: { text: string }, _optional: Record<string, never> = {}): number | undefined {
  const seconds = EPOCH_SECONDS_IN_TEXT.exec(text)?.[1];
  return seconds === undefined ? undefined : Number(seconds) * 1000;
}
