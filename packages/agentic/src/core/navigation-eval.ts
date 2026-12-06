import type { NavigationPage, NavigationTarget } from './navigation-tools.js';

export interface RouteLogEntry extends NavigationTarget {
  readonly movedBy: 'user' | 'assistant';
}

export type RouteLog = readonly RouteLogEntry[];

export interface RouteLogRecorder {
  /** Record committed moves, not attempted or refused ones. */
  record(entry: RouteLogEntry): void;
  snapshot(): RouteLog;
}

/** One recorder per eval turn so unrelated user and assistant moves never contaminate assertions. */
export function createRouteLogRecorder(_required: Record<string, never>, _options = {}): RouteLogRecorder {
  const entries: RouteLogEntry[] = [];
  return {
    record: (entry) => { entries.push({ ...entry }); },
    snapshot: () => entries.map(entry => ({ ...entry })),
  };
}

/** Inspect the last assistant move. An omitted item means any item on that page. */
export function endsOn(routeLog: RouteLog, { page, item }: Pick<NavigationTarget, 'page' | 'item'>): boolean {
  const last = routeLog.findLast(({ movedBy }) => movedBy === 'assistant');
  return last !== undefined && last.page === page && (item === undefined || last.item === item);
}

/** A user move doesn't violate a request for the assistant to stay put. */
export function noNavigation(routeLog: RouteLog, _options = {}): boolean {
  return !routeLog.some(({ movedBy }) => movedBy === 'assistant');
}

/** Return gaps rather than throwing so a host can present them in its own parity gate. */
export function assertNavParity<Entry extends Pick<NavigationPage, 'id'>>(
  { navEntries, listedPages }: { navEntries: readonly Entry[]; listedPages: readonly Pick<NavigationPage, 'id'>[] },
  _options = {},
): readonly Entry[] {
  const reachable = new Set(listedPages.map(({ id }) => id));
  return navEntries.filter(({ id }) => !reachable.has(id));
}
