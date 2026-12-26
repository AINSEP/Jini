/** Both browser run slots retry every 1.5s and stop after three consecutive failures.
 * The effect owns this lifetime; caller-owned counters are also reset when starting a new run. */
export function startRunPolling<Snapshot extends { status: string }>({ read, isStale, onStatus, onError, failures, setTimeout, clearTimeout }: {
  read: () => Promise<Snapshot>;
  /** A newer status superseded this read. Leave the failure count and run untouched. */
  isStale?: () => boolean;
  onStatus: (snapshot: Snapshot) => void;
  onError: (error: unknown) => void;
  failures: { current: number };
  setTimeout: typeof globalThis.setTimeout;
  clearTimeout: typeof globalThis.clearTimeout;
}, _optional = {}): () => void {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout>;
  function scheduleNext() {
    timer = setTimeout(poll, 1500);
  }
  async function poll() {
    try {
      const status = await read();
      if (cancelled) return;
      if (isStale?.()) return scheduleNext();
      failures.current = 0;
      onStatus(status);
      if (status.status === "running") scheduleNext();
    } catch (error) {
      if (cancelled) return;
      if (isStale?.()) return scheduleNext();
      failures.current += 1;
      if (failures.current >= 3) {
        onError(error);
        return;
      }
      scheduleNext();
    }
  }
  scheduleNext();
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}
