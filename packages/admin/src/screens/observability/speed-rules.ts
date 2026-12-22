/** The time windows the Speed filter offers, as milliseconds back from now; `all` has no start. */
export const SPEED_WINDOWS = { hour: 3_600_000, day: 86_400_000, week: 604_800_000, all: undefined } as const;

export type SpeedWindow = keyof typeof SPEED_WINDOWS;

/** The `since` filter for a window, computed when the read runs so Refresh moves the window along. */
export function speedSince({ window, now }: { window: SpeedWindow; now: number }): { since?: number } {
  const length = SPEED_WINDOWS[window];
  return length === undefined ? {} : { since: now - length };
}

const KIND_LABELS: ReadonlyMap<string, string> = new Map([
  ['page', 'Page load'], ['view', 'Page change'], ['long-task', 'Long task'],
  ['http.request', 'Server request'], ['db.query', 'Database query'], ['http.outbound', 'Outgoing request'],
  ['tool_call', 'Assistant tool'], ['turn', 'Assistant reply'], ['run', 'Assistant task'], ['agent.run', 'Assistant run'],
  ['operation', 'Server task'],
]);

/** The translation key for a known kind; an unknown kind is shown as recorded. */
export function speedKindLabel({ kind }: { kind: string }): string {
  return KIND_LABELS.get(kind) ?? kind;
}

/** Milliseconds below one second, seconds above, in the reader's locale. */
export function formatDuration({ ms, locale }: { ms: number; locale?: string | undefined }): string {
  const long = ms >= 1000;
  const value = long ? ms / 1000 : ms;
  const unit = long ? 'second' : 'millisecond';
  try {
    return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: long ? 1 : 0 }).format(value);
  } catch {
    return `${Math.round(ms)} ms`;
  }
}

/** The error's own message, followed by its code when it carries one. */
export function speedErrorText({ error }: { error: Error }): string {
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && code !== '' ? `${error.message} (${code})` : error.message;
}
