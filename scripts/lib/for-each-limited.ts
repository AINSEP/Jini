/** Drain running tasks before returning so callers can safely remove shared archives or write summaries. */
export async function forEachLimited<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('Expected a positive concurrency limit');
  const queue = items.values();
  let stopped = false;
  async function worker() {
    for (const item of queue) {
      if (stopped) return;
      try { await run(item); }
      catch (error) { stopped = true; throw error; }
    }
  }
  const results = await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, worker));
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
}
