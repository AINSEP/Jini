/** The time windows the Speed filter offers, as milliseconds back from now; `all` has no start. */
export const SPEED_WINDOWS = { hour: 3_600_000, day: 86_400_000, week: 604_800_000, all: undefined } as const;

export type SpeedWindow = keyof typeof SPEED_WINDOWS;

/**
 * The `since` filter for a window, computed when the read runs so Refresh moves the window along.
 * `all` sends 0: a reader given no `since` covers only the last 24 hours.
 */
export function speedSince({ window, now }: { window: SpeedWindow; now: number }): { since: number } {
  const length = SPEED_WINDOWS[window];
  return { since: length === undefined ? 0 : now - length };
}

/** The filters every tab shares. `revision` changes to make every read run again. */
export interface TraceScope { window: SpeedWindow; appVersion: string; arch: string; computerFamily?: string; revision: number }

export const INITIAL_SCOPE: TraceScope = { window: 'day', appVersion: '', arch: '', revision: 0 };

/** The scope as reader filters; an empty app version or chip means any. */
export function scopeQuery({ scope, now }: { scope: TraceScope; now: number }): { since: number; appVersion?: string; arch?: string; computerFamily?: string } {
  return {
    ...speedSince({ window: scope.window, now }),
    ...(scope.appVersion ? { appVersion: scope.appVersion } : {}),
    ...(scope.computerFamily ? { computerFamily: scope.computerFamily } : {}),
    ...(scope.arch ? { arch: scope.arch } : {}),
  };
}

/** The parts of a query key that change when the scope does. */
export function scopeKey({ scope }: { scope: TraceScope }): string[] {
  return [scope.window, scope.appVersion, scope.arch, scope.computerFamily ?? "", String(scope.revision)];
}

/** The timing tabs and the recorded kinds each one covers. */
export const TIMING_TABS = [
  { id: 'pages', label: 'Pages', subtitle: 'How long pages take, slowest first.', kinds: ['page', 'view', 'long-task'] },
  { id: 'server', label: 'Server requests', subtitle: 'How long server requests take, slowest first.', kinds: ['http.request'] },
  { id: 'database', label: 'Database', subtitle: 'How long database queries take, slowest first.', kinds: ['db.query'] },
  { id: 'ai', label: 'AI', subtitle: 'How long the assistant and its tools take, and where it fell back.', kinds: ['turn', 'run', 'agent.run', 'tool_call'] },
  { id: 'outside', label: 'Outside services', subtitle: 'How long calls to other services take, slowest first.', kinds: ['http.outbound'] },
  { id: 'jobs', label: 'Background jobs', subtitle: 'How long background work takes, slowest first.', kinds: ['operation'] },
] as const;

export type TimingColumn = 'name' | 'kind' | 'count' | 'failed' | 'p50Ms' | 'p90Ms' | 'p95Ms' | 'p99Ms' | 'maxMs';
export interface TimingSortState { column: TimingColumn; descending: boolean }

/** Picking the sorted column again turns it over; a new column starts with the largest (or A). */
export function nextSort({ sort, column }: { sort: TimingSortState; column: TimingColumn }): TimingSortState {
  if (sort.column === column) return { column, descending: !sort.descending };
  return { column, descending: column !== 'name' && column !== 'kind' };
}

/** The rows in the chosen order; the input is left as it was. */
export function sortRows<Row extends Record<TimingColumn, string | number>>({ rows, sort, locale }: { rows: readonly Row[]; sort: TimingSortState; locale?: string | undefined }): Row[] {
  const direction = sort.descending ? -1 : 1;
  return [...rows].sort((left, right) => {
    const a = left[sort.column];
    const b = right[sort.column];
    return direction * (typeof a === 'number' ? a - Number(b) : a.localeCompare(String(b), locale));
  });
}

/** How far each step sits under the trace's root, by following parents; a cycle stops the walk. */
export function spanDepths({ spans }: { spans: readonly { spanId: string; parentSpanId: string | null }[] }): Map<string, number> {
  const parents = new Map(spans.map((span) => [span.spanId, span.parentSpanId]));
  return new Map(spans.map((span) => {
    let depth = 0;
    const seen = new Set([span.spanId]);
    let parent = span.parentSpanId;
    while (parent !== null && parents.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      depth += 1;
      parent = parents.get(parent) ?? null;
    }
    return [span.spanId, depth];
  }));
}

/** How a launch ended, in plain words. */
export const LAUNCH_STATUS_LABELS = {
  stopped: 'Closed normally', running: 'Running now', ended_unexpectedly: 'Ended unexpectedly', unknown: 'Not known',
} as const;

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
