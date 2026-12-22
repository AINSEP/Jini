import { useState } from 'react';

import { useFetchQuery } from '../../../react/kit.js';
import type { AdminSlowestTimings, AdminTimings } from '../api/observability-api.types.js';
import { speedSince, type SpeedWindow } from '../speed-rules.js';

/** The host-bound duration reads, usually `getTimings` and `getSlowestTimings` of the API client. */
export interface SpeedRead {
  timings: (query: { since?: number }) => Promise<AdminTimings>;
  slowest: (query: { kind: string; name: string; since?: number }) => Promise<AdminSlowestTimings>;
}

/** One row of the report: the pair that identifies a group. */
export interface SpeedGroup { kind: string; name: string }

/**
 * The Speed tab's filters, report and open row. The kind filter is applied here, not by the read,
 * so choosing one does not shrink the list of kinds to choose from.
 */
export function useSpeed(
  { read }: { read: SpeedRead },
  { useFetchQueryHook = useFetchQuery, now = Date.now }: { useFetchQueryHook?: typeof useFetchQuery; now?: () => number } = {},
) {
  const [window, setWindow] = useState<SpeedWindow>('day');
  const [kind, setKind] = useState('');
  const [open, setOpen] = useState<SpeedGroup | null>(null);
  const query = useFetchQueryHook({ key: ['observability', 'speed', window], fetch: () => read.timings(speedSince({ window, now: now() })) }, { staleTime: 0 });
  const all = query.data?.rows ?? [];
  return {
    window,
    setWindow,
    kind,
    setKind,
    kinds: [...new Set([...all.map((row) => row.kind), ...(kind ? [kind] : [])])].sort(),
    rows: kind ? all.filter((row) => row.kind === kind) : all,
    open,
    toggle: (group: SpeedGroup) => setOpen(open?.kind === group.kind && open.name === group.name ? null : { kind: group.kind, name: group.name }),
    query,
  };
}

/** The slowest recorded examples of one group, read when its row is opened. */
export function useSlowestExamples(
  { read, group, window }: { read: SpeedRead; group: SpeedGroup; window: SpeedWindow },
  { useFetchQueryHook = useFetchQuery, now = Date.now }: { useFetchQueryHook?: typeof useFetchQuery; now?: () => number } = {},
) {
  return useFetchQueryHook(
    { key: ['observability', 'speed', 'slowest', window, group.kind, group.name], fetch: () => read.slowest({ ...group, ...speedSince({ window, now: now() }) }) },
    { staleTime: 0 },
  );
}
