/** Pure, bounded memory aggregation and sustained-growth detection; hosts own sampling and consent. */
export interface ProcessMemoryReading { id: number; kind: string; rssBytes: number; heapUsedBytes?: number }
export interface MemoryKindSummary { kind: string; count: number; rssBytes: number; rssMb: number; heapUsedBytes?: number; heapUsedMb?: number }
interface Point { at: number; rssMb: number }
export interface MemoryGrowthWarning { kind: string; reason: 'rss-limit' | 'sustained-growth'; series: readonly Point[] }
/** From a detector made with `judgeHeap` only: the JavaScript heap keeps growing. */
export interface HeapGrowthWarning { kind: string; reason: 'heap-growth'; series: readonly { at: number; heapMb: number }[] }
/** A reading of either measure. */
interface Sample { at: number; mb: number }
interface MemoryGrowthOptions {
  windowMs?: number; floorMs?: number; growthMb?: number; limitMb?: number; rateLimitMs?: number;
  maxSamples?: number; maxProcesses?: number; maxGapMs?: number;
}
interface MemoryGrowthDetector<Warning = MemoryGrowthWarning> {
  /** `growthMb` and `limitMb` replace the detector's own for this reading; the history is kept. */
  observe(required: { processes: readonly ProcessMemoryReading[] }, options?: { growthMb?: number; limitMb?: number }): Warning[];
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
function floorMb({ series, from, to }: { series: readonly Sample[]; from: number; to: number }, _options = {}): number {
  let floor = Infinity;
  for (const point of series) if (point.at >= from && point.at <= to) floor = Math.min(floor, point.mb);
  return floor;
}

/** The floors a warning compares: the lowest reading in the first and in the last `floorMs` of a
 * series. @complexity O(w). No effects.
 */
export function memorySeriesFloorsMb(
  { series, at }: { series: readonly Sample[]; at: number },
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
  series: readonly Sample[]; at: number; windowMs: number; floorMs: number; growthMb: number; limitMb: number;
}, _options = {}): MemoryGrowthWarning['reason'] | undefined {
  const first = series[0]!;
  if (at - first.at < floorMs) return;
  const { earlyMb, lateMb } = memorySeriesFloorsMb({ series, at }, { floorMs });
  if (lateMb > limitMb) return 'rss-limit';
  if (at - first.at < windowMs) return;
  return lateMb - earlyMb >= growthMb ? 'sustained-growth' : undefined;
}

/** The heap is judged on growth only: what it may hold at most is Node's own setting. Floors again,
 * so a heap that swings and comes back to the same low is not growing. @complexity O(w). No effects.
 */
function heapGrew({ series, at, windowMs, floorMs, growthMb }: {
  series: readonly Sample[]; at: number; windowMs: number; floorMs: number; growthMb: number;
}, _options = {}): boolean {
  if (at - series[0]!.at < windowMs) return false;
  const { earlyMb, lateMb } = memorySeriesFloorsMb({ series, at }, { floorMs });
  return lateMb - earlyMb >= growthMb;
}

/** Stay within `maxSamples` without shortening the history: fold the two neighbours that leave the
 * smallest hole (the oldest on a tie), so spacing stays even. The pair keeps the earlier time, so the
 * first point still marks the start of the window, and the lower reading, which is what the floors
 * look at. The newest point is never folded.
 * @complexity O(w) per folded point. Effects: rewrites `series`.
 */
function thin({ series, maxSamples }: { series: Sample[]; maxSamples: number }, _options = {}): void {
  while (series.length > maxSamples && series.length > 2) {
    const hole = (i: number) => series[i + 2]!.at - series[i]!.at;
    let start = 0;
    for (let i = 1; i < series.length - 2; i++) if (hole(i) < hole(start)) start = i;
    const earlier = series[start]!;
    series.splice(start, 2, { at: earlier.at, mb: Math.min(earlier.mb, series[start + 1]!.mb) });
  }
}

type History = { kind: string; rss: Sample[]; heap: Sample[]; warnedAt?: number; heapWarnedAt?: number };
/** What one reading is judged by. */
interface Judging { at: number; windowMs: number; floorMs: number; growthMb: number; limitMb: number; rateLimitMs: number }

/** The series with this reading added; a backwards clock or a long gap starts it again. Retains one
 * predecessor at the window edge so ordinary timer jitter still spans sixty minutes. */
function appended({ series, at, bytes }: { series: Sample[]; at: number; bytes: number },
  { windowMs, maxSamples, maxGapMs }: { windowMs: number; maxSamples: number; maxGapMs: number }): Sample[] {
  const lastAt = series.at(-1)?.at ?? at;
  const kept = at < lastAt || at - lastAt > maxGapMs ? [] : series;
  kept.push({ at, mb: bytes / MB });
  while (kept.length > 1 && kept[1]!.at <= at - windowMs) kept.shift();
  thin({ series: kept, maxSamples });
  // Only a cap under two points leaves anything to drop.
  return kept.slice(-maxSamples);
}

const limited = ({ at, rateLimitMs }: Judging, warnedAt: number | undefined): boolean => at - (warnedAt ?? -Infinity) < rateLimitMs;

function heapWarning({ history, judging }: { history: History; judging: Judging }, _options = {}): HeapGrowthWarning | undefined {
  if (!heapGrew({ series: history.heap, ...judging })) return;
  if (limited(judging, history.warnedAt) || limited(judging, history.heapWarnedAt)) return;
  history.heapWarnedAt = judging.at;
  const series = history.heap.map(point => ({ at: point.at, heapMb: Math.round(point.mb) }));
  return { kind: history.kind, reason: 'heap-growth', series };
}

/** Resident memory first: while it is over, the heap says nothing, also when the rate limit holds the
 * resident memory warning back. `heap` says whether this reading has a heap figure to judge. */
function warningFor({ history, heap, judging }: { history: History; heap: boolean; judging: Judging }, _options = {}):
  MemoryGrowthWarning | HeapGrowthWarning | undefined {
  const reason = growthReason({ series: history.rss, ...judging });
  if (!reason) return heap ? heapWarning({ history, judging }) : undefined;
  if (limited(judging, history.warnedAt)) return;
  history.warnedAt = judging.at;
  const series = history.rss.map(point => ({ at: point.at, rssMb: Math.round(point.mb) }));
  return { kind: history.kind, reason, series };
}

/** Small rolling windows keyed by local process identity. Gone processes are forgotten; kind
 * changes and backwards clocks reset history. Rate limiting is per process, not per process kind.
 * @param required Clock port, injected so tests advance time without waiting.
 * @param options Thresholds and caps. Past `maxSamples`, neighbouring points are folded together, so
 * the history still spans the window at any reading interval; it cannot grow memory. `judgeHeap`
 * also judges `heapUsedBytes` against `growthMb`, for leaks too small to move resident memory past
 * it. Resident memory wins: a process over both gets the resident memory warning only, and a heap
 * warning never holds back a later resident memory one.
 * @returns observe and reset, with no sampler, timers, I/O or provider dependencies.
 * @complexity O(p*w) per observation; O(min(p,maxProcesses)*maxSamples) retained state.
 */
export function createMemoryGrowthDetector(
  clock: { now: () => number }, options: MemoryGrowthOptions & { judgeHeap: true },
): MemoryGrowthDetector<MemoryGrowthWarning | HeapGrowthWarning>;
export function createMemoryGrowthDetector(
  clock: { now: () => number }, options?: MemoryGrowthOptions & { judgeHeap?: false },
): MemoryGrowthDetector;
export function createMemoryGrowthDetector({ now }: { now: () => number }, {
  windowMs = 60 * 60_000, floorMs = DEFAULT_FLOOR_MS, growthMb = 300, limitMb = 2000, rateLimitMs = 24 * 60 * 60_000,
  maxSamples = 64, maxProcesses = 512, maxGapMs = 10 * 60_000, judgeHeap,
}: MemoryGrowthOptions & { judgeHeap?: boolean } = {}): MemoryGrowthDetector<MemoryGrowthWarning | HeapGrowthWarning> {
  const histories = new Map<number, History>();
  const caps = { windowMs, maxSamples, maxGapMs };
  /** A changed kind or backwards clock cannot join two different process lifetimes. */
  function historyFor({ row }: { row: ProcessMemoryReading }, _options = {}): History {
    const previous = histories.get(row.id);
    if (previous && previous.kind === row.kind) return previous;
    const history: History = { kind: row.kind, rss: [], heap: [] };
    histories.set(row.id, history);
    return history;
  }
  /** Adds the reading and says what it warns of. */
  function judge({ row, judging }: { row: ProcessMemoryReading; judging: Judging }, _options = {}) {
    const history = historyFor({ row });
    const { at } = judging;
    history.rss = appended({ series: history.rss, at, bytes: row.rssBytes }, caps);
    const heapBytes = judgeHeap ? row.heapUsedBytes : undefined;
    if (heapBytes !== undefined) history.heap = appended({ series: history.heap, at, bytes: heapBytes }, caps);
    return warningFor({ history, heap: heapBytes !== undefined, judging });
  }
  return {
    reset(_required: Record<string, never> = {}, { keepRateLimits = false }: { keepRateLimits?: boolean } = {}) {
      if (!keepRateLimits) { histories.clear(); return; }
      for (const history of histories.values()) { history.rss = []; history.heap = []; }
    },
    observe({ processes }: { processes: readonly ProcessMemoryReading[] }, limits: { growthMb?: number; limitMb?: number } = {}) {
      const judging = { at: now(), windowMs, floorMs, rateLimitMs, growthMb, limitMb, ...limits };
      const selected = [...new Map(processes.map(row => [row.id, row])).values()].slice(0, maxProcesses);
      const live = new Set(selected.map(row => row.id));
      for (const id of histories.keys()) if (!live.has(id)) histories.delete(id);
      return selected.flatMap(row => judge({ row, judging }) ?? []);
    },
  };
}
