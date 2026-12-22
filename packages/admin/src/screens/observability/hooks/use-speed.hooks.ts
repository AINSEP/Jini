import { useState } from 'react';

import type { TraceTimingsReader, TraceTimingsReport } from '@jini-ai/core/contracts/observability';

import { useFetchQuery } from '../../../react/kit.js';
import { speedSince, type SpeedWindow } from '../speed-rules.js';

/** `recording: false` is how the timing routes say no trace store is wired; a reader may omit it. */
type SpeedReport = TraceTimingsReport & { recording?: boolean };

// The store's largest report, because the kind filter is applied here.
const MAX_GROUPS = 500;
const EXAMPLES = 10;
// A reader matches names by substring, so ask for more than are shown and keep the exact name.
const EXAMPLE_CANDIDATES = 100;

/** One row of the report: the pair that identifies a group. */
export interface SpeedGroup { kind: string; name: string }

/**
 * The Speed tab's filters, report and open row. The kind filter is applied here, not by the read,
 * so choosing one does not shrink the list of kinds to choose from.
 */
export function useSpeed(
  { read }: { read: TraceTimingsReader },
  { useFetchQueryHook = useFetchQuery, now = Date.now }: { useFetchQueryHook?: typeof useFetchQuery; now?: () => number } = {},
) {
  const [window, setWindow] = useState<SpeedWindow>('day');
  const [kind, setKind] = useState('');
  const [open, setOpen] = useState<SpeedGroup | null>(null);
  const query = useFetchQueryHook({ key: ['observability', 'speed', window], fetch: (): Promise<SpeedReport> => read.readTimings({ ...speedSince({ window, now: now() }), sort: 'p95', limit: MAX_GROUPS }) }, { staleTime: 0 });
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
  { read, group, window }: { read: TraceTimingsReader; group: SpeedGroup; window: SpeedWindow },
  { useFetchQueryHook = useFetchQuery, now = Date.now }: { useFetchQueryHook?: typeof useFetchQuery; now?: () => number } = {},
) {
  return useFetchQueryHook(
    { key: ['observability', 'speed', 'slowest', window, group.kind, group.name], fetch: async () => {
      const found = await read.readSlowest({ ...speedSince({ window, now: now() }), kinds: [group.kind], nameContains: group.name, limit: EXAMPLE_CANDIDATES });
      return found.filter((trace) => trace.span.name === group.name).slice(0, EXAMPLES);
    } },
    { staleTime: 0 },
  );
}
