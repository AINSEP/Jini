/** Pure, bounded memory aggregation and sustained-growth detection; hosts own sampling and consent. */
export interface ProcessMemoryReading { id: number; kind: string; rssBytes: number; heapUsedBytes?: number }
export interface MemoryKindSummary { kind: string; count: number; rssBytes: number; rssMb: number; heapUsedBytes?: number; heapUsedMb?: number }
interface Point { at: number; rssMb: number }
export interface MemoryGrowthWarning { kind: string; reason: 'rss-limit' | 'sustained-growth'; series: readonly Point[] }
interface MemoryGrowthDetector {
  /** `growthMb` and `limitMb` replace the detector's own for this reading; the history is kept. */
  observe(required: { processes: readonly ProcessMemoryReading[] }, options?: { growthMb?: number; limitMb?: number }): MemoryGrowthWarning[];
  reset(required?: Record<string, never>, options?: { keepRateLimits?: boolean }): void;
}
const MB = 1_000_000;
const DEFAULT_FLOOR_MS = 15 * 60_000;

function indexProcessRows<T extends { pid: number; ppid: number }>(rows: readonly T[]) {
  const byPid = new Map<number, T>();
  const children = new Map<number, T[]>();
  for (const row of rows) {
    const { pid } = row;
    // The first valid row owns its PID throughout this snapshot.
    if (!Number.isSafeInteger(pid) || pid <= 0 || byPid.has(pid)) continue;
    byPid.set(pid, row);
    const { ppid } = row;
    const siblings = children.get(ppid) ?? [];
    siblings.push(row);
    children.set(ppid, siblings);
  }
  return { byPid, children };
}

/** Select original rows breadth-first from one process snapshot, in stable sibling order.
 * Exclusion prunes a subtree. Hosts supply any excluded sampler PID.
 * @complexity O(p + e) time and space for p rows and e exclusions.
 */
export function selectProcessTree<T extends { pid: number; ppid: number }>(
  { rows, rootPid }: { rows: readonly T[]; rootPid: number },
  { excludePids }: { excludePids?: readonly number[] } = {},
): T[] {
  const { byPid, children } = indexProcessRows(rows);
  const root = byPid.get(rootPid);
  const visited = new Set(excludePids);
  // Descendants cannot stand in for a missing or explicitly excluded root.
  if (!root || visited.has(rootPid)) return [];

  const selected = [root];
  visited.add(rootPid);
  // Use the result as a queue without shifting or copying earlier rows.
  for (const row of selected) {
    for (const child of children.get(row.pid) ?? []) {
      // Skipping enqueue prunes exclusions and also terminates cycles.
      if (visited.has(child.pid)) continue;
      visited.add(child.pid);
      selected.push(child);
    }
  }
  return selected;
}

/** Aggregate before rounding, deduplicating process IDs; no identity leaves the summary.
 * @returns One row per process kind. @complexity O(p) time and space for p processes.
 */
export function aggregateProcessMemory({ processes }: { processes: readonly ProcessMemoryReading[] }, _options = {}): MemoryKindSummary[] {
  const seen = new Set<number>();
  const groups = new Map<string, { count: number; rss: number; heap?: number }>();
  for (const row of processes) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const group = groups.get(row.kind) ?? { count: 0, rss: 0 };
    group.count++;
    group.rss += row.rssBytes;
    if (row.heapUsedBytes !== undefined) group.heap = (group.heap ?? 0) + row.heapUsedBytes;
    groups.set(row.kind, group);
  }
  return [...groups].map(([kind, group]) => ({ kind, count: group.count, rssBytes: group.rss, rssMb: Math.round(group.rss / MB),
    ...(group.heap === undefined ? {} : { heapUsedBytes: group.heap, heapUsedMb: Math.round(group.heap / MB) }) }));
}

/** Lowest reading in [from, to]: one GC drop lowers it, a transient spike never raises it. O(w). */
function floorMb({ series, from, to }: { series: readonly Point[]; from: number; to: number }, _options = {}): number {
  let floor = Infinity;
  for (const point of series) if (point.at >= from && point.at <= to) floor = Math.min(floor, point.rssMb);
  return floor;
}

/** The floors a warning compares: the lowest reading in the first and in the last `floorMs` of a
 * series. @complexity O(w). No effects.
 */
export function memorySeriesFloorsMb(
  { series, at }: { series: readonly Point[]; at: number },
  { floorMs = DEFAULT_FLOOR_MS }: { floorMs?: number } = {},
): { earlyMb: number; lateMb: number } {
  const from = series[0]!.at;
  return { earlyMb: floorMb({ series, from, to: from + floorMs }), lateMb: floorMb({ series, from: at - floorMs, to: at }) };
}

/** Floors, never raw readings: RSS peaks are mostly uncollected V8 garbage (GC sawtooth), so a GC
 * drop never raises an alarm and a real leak shows as a rising post-GC floor. The limit needs a
 * full floor span above it; growth compares the late floor with the early floor of a full window.
 * @complexity O(w) in bounded window points. No effects.
 */
function growthReason({ series, at, windowMs, floorMs, growthMb, limitMb }: {
  series: readonly Point[]; at: number; windowMs: number; floorMs: number; growthMb: number; limitMb: number;
}, _options = {}): MemoryGrowthWarning['reason'] | undefined {
  const first = series[0]!;
  if (at - first.at < floorMs) return;
  const { earlyMb, lateMb } = memorySeriesFloorsMb({ series, at }, { floorMs });
  if (lateMb > limitMb) return 'rss-limit';
  if (at - first.at < windowMs) return;
  return lateMb - earlyMb >= growthMb ? 'sustained-growth' : undefined;
}

/** Stay within `maxSamples` without shortening the history: fold the two neighbours that leave the
 * smallest hole (the oldest on a tie), so spacing stays even. The pair keeps the earlier time, so the
 * first point still marks the start of the window, and the lower reading, which is what the floors
 * look at. The newest point is never folded.
 * @complexity O(w) per folded point. Effects: rewrites `series`.
 */
function thin({ series, maxSamples }: { series: Point[]; maxSamples: number }, _options = {}): void {
  while (series.length > maxSamples && series.length > 2) {
    const hole = (i: number) => series[i + 2]!.at - series[i]!.at;
    let start = 0;
    for (let i = 1; i < series.length - 2; i++) if (hole(i) < hole(start)) start = i;
    const earlier = series[start]!;
    series.splice(start, 2, { at: earlier.at, rssMb: Math.min(earlier.rssMb, series[start + 1]!.rssMb) });
  }
}

/** Small rolling windows keyed by local process identity. Gone processes are forgotten; kind
 * changes and backwards clocks reset history. Rate limiting is per process, not per process kind.
 * @param required Clock port, injected so tests advance time without waiting.
 * @param options Thresholds and caps. Past `maxSamples`, neighbouring points are folded together, so
 * the history still spans the window at any reading interval; it cannot grow memory.
 * @returns observe and reset, with no sampler, timers, I/O or provider dependencies.
 * @complexity O(p*w) per observation; O(min(p,maxProcesses)*maxSamples) retained state.
 */
export function createMemoryGrowthDetector({ now }: { now: () => number }, {
  windowMs = 60 * 60_000, floorMs = DEFAULT_FLOOR_MS, growthMb = 300, limitMb = 2000, rateLimitMs = 24 * 60 * 60_000,
  maxSamples = 64, maxProcesses = 512, maxGapMs = 10 * 60_000,
}: { windowMs?: number; floorMs?: number; growthMb?: number; limitMb?: number; rateLimitMs?: number; maxSamples?: number; maxProcesses?: number; maxGapMs?: number } = {}): MemoryGrowthDetector {
  type History = { kind: string; series: Point[]; warnedAt?: number };
  const histories = new Map<number, History>();
  /** A changed kind or backwards clock cannot join two different process lifetimes. */
  function historyFor({ row, at }: { row: ProcessMemoryReading; at: number }, _options = {}): History {
    const previous = histories.get(row.id);
    const lastAt = previous?.series.at(-1)?.at ?? at;
    if (previous && previous.kind === row.kind) {
      if (at < lastAt || at - lastAt > maxGapMs) previous.series = [];
      return previous;
    }
    const history: History = { kind: row.kind, series: [] };
    histories.set(row.id, history);
    return history;
  }
  /** Retain one predecessor at the window edge so ordinary timer jitter still spans sixty minutes. */
  function append({ history, at, rssBytes }: { history: History; at: number; rssBytes: number }, _options = {}): void {
    history.series.push({ at, rssMb: rssBytes / MB });
    while (history.series.length > 1 && history.series[1]!.at <= at - windowMs) history.series.shift();
    thin({ series: history.series, maxSamples });
    // Only a cap under two points leaves anything to drop.
    history.series = history.series.slice(-maxSamples);
  }
  return {
    reset(_required: Record<string, never> = {}, { keepRateLimits = false }: { keepRateLimits?: boolean } = {}) {
      if (!keepRateLimits) { histories.clear(); return; }
      for (const history of histories.values()) history.series = [];
    },
    observe({ processes }: { processes: readonly ProcessMemoryReading[] }, limits: { growthMb?: number; limitMb?: number } = {}): MemoryGrowthWarning[] {
      const at = now();
      const inForce = { growthMb, limitMb, ...limits };
      const selected = [...new Map(processes.map(row => [row.id, row])).values()].slice(0, maxProcesses);
      const live = new Set(selected.map(row => row.id));
      for (const id of histories.keys()) if (!live.has(id)) histories.delete(id);
      const warnings: MemoryGrowthWarning[] = [];
      for (const row of selected) {
        const history = historyFor({ row, at });
        append({ history, at, rssBytes: row.rssBytes });
        const reason = growthReason({ series: history.series, at, windowMs, floorMs, ...inForce });
        if (!reason || at - (history.warnedAt ?? -Infinity) < rateLimitMs) continue;
        history.warnedAt = at;
        warnings.push({ kind: row.kind, reason, series: history.series.map(point => ({ at: point.at, rssMb: Math.round(point.rssMb) })) });
      }
      return warnings;
    },
  };
}
