import { useState } from 'react';

import type { TraceTimingsReport } from '@jini-ai/core/contracts/observability';

import { useFetchQuery } from '../../../react/kit.js';
import { nextSort, scopeKey, scopeQuery, speedErrorText, type TimingColumn, type TimingSortState, type TraceScope } from '../speed-rules.js';
import type { TracePort } from '../trace-port.js';

/** `recording: false` means no trace is being recorded, so empty rows say nothing about speed. */
export type SpeedReport = TraceTimingsReport;

// The store's largest report, because sorting and the kind filter are applied here.
const MAX_GROUPS = 500;

type QueryOptions = { useFetchQueryHook?: typeof useFetchQuery; now?: () => number };

/** One row of the report: the pair that identifies a group. */
export interface SpeedGroup { kind: string; name: string }

/** One tab's report, its sort order, kind filter and open row. */
export function useSpeed(
  { read, kinds, scope }: { read: TracePort; kinds: readonly string[]; scope: TraceScope },
  { useFetchQueryHook = useFetchQuery, now = Date.now }: QueryOptions = {},
) {
  const [sort, setSort] = useState<TimingSortState>({ column: 'p95Ms', descending: true });
  const [kind, setKind] = useState('');
  const [open, setOpen] = useState<SpeedGroup | null>(null);
  const query = useFetchQueryHook({
    key: ['observability', 'speed', kinds.join(','), ...scopeKey({ scope })],
    fetch: (): Promise<SpeedReport> => read.readTimings({ ...scopeQuery({ scope, now: now() }), kinds, sort: 'p95', limit: MAX_GROUPS }),
  }, { staleTime: 0 });
  const all = query.data?.rows ?? [];
  return {
    sort,
    sortBy: (column: TimingColumn) => setSort(nextSort({ sort, column })),
    kind,
    setKind,
    rows: kind ? all.filter((row) => row.kind === kind) : all,
    open,
    toggle: (group: SpeedGroup) => setOpen(open?.kind === group.kind && open.name === group.name ? null : { kind: group.kind, name: group.name }),
    query,
  };
}

/** The slowest recorded examples of one group, read when its row is opened. */
export function useSlowestExamples(
  { read, group, scope }: { read: TracePort; group: SpeedGroup; scope: TraceScope },
  { useFetchQueryHook = useFetchQuery, now = Date.now }: QueryOptions = {},
) {
  return useFetchQueryHook({
    key: ['observability', 'speed', 'slowest', group.kind, group.name, ...scopeKey({ scope })],
    fetch: () => read.readExamples({ ...group, ...scopeQuery({ scope, now: now() }) }),
  }, { staleTime: 0 });
}

/** The steps of one example's trace. */
export function useTraceSteps(
  { read, traceId }: { read: NonNullable<TracePort['readTraceSpans']>; traceId: string },
  { useFetchQueryHook = useFetchQuery }: QueryOptions = {},
) {
  return useFetchQueryHook({ key: ['observability', 'spans', traceId], fetch: () => read({ traceId }) }, { staleTime: 0 });
}

/** The launches inside the scope, newest first. */
export function useLaunches(
  { read, scope }: { read: NonNullable<TracePort['readLaunches']>; scope: TraceScope },
  { useFetchQueryHook = useFetchQuery, now = Date.now }: QueryOptions = {},
) {
  return useFetchQueryHook({
    key: ['observability', 'launches', ...scopeKey({ scope })],
    fetch: () => read(scopeQuery({ scope, now: now() })),
  }, { staleTime: 0 });
}

/** A thrown value's text for the dialog itself; nothing here is logged or stored. */
function caughtErrorText(cause: unknown): string {
  return cause instanceof Error ? speedErrorText({ error: cause }) : String(cause);
}

/** The Clear button's dialog: whether it is open, under way, failed or done. */
export function useClearTrace({ clear, onCleared }: { clear: NonNullable<TracePort['clearTrace']>; onCleared: () => void }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [cleared, setCleared] = useState(false);
  const confirm = async () => {
    setPending(true);
    setError('');
    try {
      await clear();
      setOpen(false);
      setCleared(true);
      onCleared();
    } catch (cause) {
      setError(caughtErrorText(cause));
    } finally {
      setPending(false);
    }
  };
  return {
    open, pending, error, cleared, confirm,
    show: () => { setError(''); setCleared(false); setOpen(true); },
    hide: () => setOpen(false),
  };
}
