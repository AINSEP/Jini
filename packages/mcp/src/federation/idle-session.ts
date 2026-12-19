import type { McpSessionPort } from "./ports.js";

export interface IdleMcpSession {
  use<T>(input: { call: (session: McpSessionPort) => Promise<T> }): Promise<T>;
  touch(): void;
  idle(): boolean;
  close(): Promise<void>;
}

/** Owns one transport. A scoped cache should compare lease identity in onExpire before evicting. */
export function createIdleMcpSession({ open, idleMs, onExpire, onFailure }: {
  open: Promise<McpSessionPort>;
  idleMs: number;
  onExpire: () => void;
  onFailure: (error: unknown) => void;
}): IdleMcpSession {
  if (!Number.isInteger(idleMs) || idleMs < 1 || idleMs > 2_147_483_647) {
    throw new RangeError("idleMs must be an integer from 1 to 2147483647");
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let timerEpoch = 0;
  let leases = 0;
  let established = false;
  let closing: Promise<void> | undefined;
  let finishDrain!: () => void;
  const drained = new Promise<void>((resolve) => { finishDrain = resolve; });

  function report(error: unknown): void {
    // A reporter cannot interfere with eviction, lease release or transport cleanup.
    try { onFailure(error); } catch { /* The reporter is the notification boundary. */ }
  }

  function clearTimer(): void {
    // Invalidate even a queued callback or a timer whose cancellation throws.
    timerEpoch++;
    const previous = timer;
    timer = undefined;
    try { clearTimeout(previous); } catch (error) { report(error); }
  }

  function close(): Promise<void> {
    if (closing) return closing;
    // Publish the promise before invoking user callbacks, which can reenter close.
    closing = drained
      .then(() => open.then((session) => session.close({}), () => undefined))
      .catch(report);
    clearTimer();
    try { onExpire(); } catch (error) { report(error); }
    if (leases === 0) finishDrain();
    return closing;
  }

  function resetTimer(): void {
    clearTimer();
    // Cancellation can report into a caller that closes or acquires the lease.
    if (closing || leases !== 0) return;
    const epoch = timerEpoch;
    try {
      timer = setTimeout(() => {
        // A stale callback must never close a newly touched or active lease.
        if (epoch === timerEpoch) void close();
      }, idleMs);
      timer.unref?.();
    } catch (error) {
      report(error);
    }
  }

  function release(): void {
    leases--;
    // Only the last release may start the next idle interval or finish draining.
    if (leases !== 0) return;
    if (closing) finishDrain();
    else resetTimer();
  }

  async function use<T>({ call }: { call: (session: McpSessionPort) => Promise<T> }): Promise<T> {
    if (closing) throw new Error("The MCP session is closed.");
    leases++;
    clearTimer();
    try { return await call(await open); }
    finally { release(); }
  }

  function touch(): void {
    // Pending opens keep their initial idle deadline unless they are leased.
    if (established && !closing && leases === 0) resetTimer();
  }

  void open.then(
    () => { established = true; },
    (error: unknown) => {
      void close();
      report(error);
    },
  );
  resetTimer();
  return { use, touch, idle: () => leases === 0, close };
}
