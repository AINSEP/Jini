/** Background inventory caching for detected CLIs; the host injects the probe (its inventory port).
 * Discovery stays behind the existing runtime port; requests only read settled snapshots. */

/** The shared probe tail: caches given the same queue never launch overlapping CLI sweeps.
 * Host-owned (one per process is typical) so this module keeps no state of its own. */
export interface CliProbeQueue { tail: Promise<void> }

/** A fresh, idle probe queue for {@link createCliProbeCache}'s `probeQueue`. */
export function createCliProbeQueue(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): CliProbeQueue {
  return { tail: Promise.resolve() };
}

/** The port a probe may use to serve the items it has already settled before its whole sweep ends.
 * A probe that never calls it keeps the scan-wide behaviour: every key reads pending until it resolves. */
export interface CliProbeProgress<T> {
  /** Serve `snapshot` now. `pendingKeys` names the items this scan has not settled yet; every other
   *  key reads settled through {@link createCliProbeCache}'s `isPending({ key })`. */
  publish(required: { snapshot: T; pendingKeys: readonly string[] }, optional?: Record<string, never>): void;
}

/** One inventory per host port. Catalog expiry schedules a lazy background refresh.
 * Failed scans keep the snapshot until the optional retry cooldown; explicit Rescan always retries.
 * A rescan during a scan coalesces into one forced follow-up, never a second concurrent sweep.
 * The probe may publish settled items mid-scan (see {@link CliProbeProgress}), so one slow CLI does not
 * hold back the items that already answered.
 * @complexity O(1) bookkeeping; snapshot/probe cost belongs to the injected inventory port. */
export function createCliProbeCache<T>(
  { initial, probe, probeQueue }: { initial: () => T; probe: (input: { force: boolean }, progress: CliProbeProgress<T>) => Promise<T>; probeQueue: CliProbeQueue },
  { expiresAt, retryAfterMs }: {
    expiresAt?: (input: { snapshot: T }, options: Record<string, never>) => number;
    retryAfterMs?: number;
  } = {},
) {
  let snapshot: Promise<T> | undefined;
  let pending: Promise<void> | undefined;
  let rescanQueued = false;
  let snapshotExpiresAt: number | undefined;
  // The keys the running scan has not settled; undefined until its probe first publishes.
  let pendingKeys: ReadonlySet<string> | undefined;

  /** The progress port for one scan. A publish after that scan ended is ignored. */
  function progressFor({ scan }: { scan: Promise<void> | undefined }, _options: Record<string, never> = {}): CliProbeProgress<T> {
    return { publish: ({ snapshot: partial, pendingKeys: keys }) => {
      if (pending !== scan) return;
      snapshot = Promise.resolve(partial);
      pendingKeys = new Set(keys);
    } };
  }

  function refresh({ force }: { force: boolean }, _options: Record<string, never> = {}): void {
    if (pending) { rescanQueued ||= force; return; }
    snapshotExpiresAt = Infinity;
    pendingKeys = undefined;
    // Let the request serialize its cached response before even launching the first CLI.
    const turn = new Promise<void>(resolve => { setImmediate(resolve); });
    const scan: Promise<void> = probeQueue.tail.then(() => turn).then(async () => {
      try {
        const result = await probe({ force }, progressFor({ scan }));
        snapshotExpiresAt = expiresAt?.({ snapshot: result }, {}) ?? Infinity;
        snapshot = Promise.resolve(result);
      }
      catch {
        // Keep last-good data without hammering a failing host or caching an initial failure forever.
        snapshotExpiresAt = retryAfterMs === undefined ? Infinity : Date.now() + retryAfterMs;
      }
    }).finally(() => {
      pending = undefined;
      pendingKeys = undefined;
      if (rescanQueued) { rescanQueued = false; refresh({ force: true }); }
    });
    pending = scan;
    probeQueue.tail = scan;
  }

  return {
    /** Without `key`: whether a scan is running. With `key`: whether that item is still unsettled in it,
     *  which is every key until the probe first publishes. */
    isPending({ key }: { key?: string }, _options: Record<string, never> = {}): boolean {
      if (pending === undefined) return false;
      return key === undefined || pendingKeys === undefined || pendingKeys.has(key);
    },
    read({ force = false }: { force?: boolean }, _options: Record<string, never> = {}): Promise<T> {
      snapshot ??= Promise.resolve(initial());
      if (snapshotExpiresAt === undefined || force || snapshotExpiresAt <= Date.now()) refresh({ force });
      return snapshot;
    },
    /** Explicit completion port for diagnostics/tests; HTTP readers never call it. */
    async settled(_input: Record<string, never>, _options: Record<string, never> = {}): Promise<void> {
      while (pending) await pending;
    },
  };
}

/** Rows keyed by `id`, in the order they first appear: `rows`, then each newly settled id. */
function mergeSettled<A extends { readonly id: string }>(
  { rows, settled }: { rows: readonly A[]; settled: ReadonlyMap<string, A> },
  _options: Record<string, never> = {},
): A[] {
  const known = new Set(rows.map(row => row.id));
  return [...rows.map(row => settled.get(row.id) ?? row), ...[...settled.values()].filter(row => !known.has(row.id))];
}

/**
 * Drives a completion-order agent stream (e.g. `detectAgentsStream`) into a probe's progress port.
 * Each settled agent replaces its row in `current` at once and leaves the pending set, so a fast CLI
 * is served settled while a slow one is still probing. `expectedIds` (default: `current`'s ids) are
 * the keys that start pending. Resolves to the settled agents only, in `current`'s order and then
 * arrival order; a row the stream never answered (a removed definition) is dropped.
 * @complexity O(n) per settled agent, O(n^2) per sweep for n agents (n is the registry, ~25).
 */
export async function collectSettledAgents<A extends { readonly id: string }>(
  { stream, current, progress }: { stream: AsyncIterable<A>; current: readonly A[]; progress: CliProbeProgress<A[]> },
  { expectedIds = current.map(row => row.id) }: { expectedIds?: readonly string[] } = {},
): Promise<A[]> {
  const settled = new Map<string, A>();
  for await (const agent of stream) {
    settled.set(agent.id, agent);
    progress.publish({ snapshot: mergeSettled({ rows: current, settled }), pendingKeys: expectedIds.filter(id => !settled.has(id)) });
  }
  return mergeSettled({ rows: current.filter(row => settled.has(row.id)), settled });
}
