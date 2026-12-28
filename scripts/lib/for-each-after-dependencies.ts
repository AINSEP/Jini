export type DependencyRunResult<T> = {
  readonly failures: ReadonlyMap<T, unknown>;
  /** Items never run, each with the dependencies of its own that did not complete. */
  readonly held: ReadonlyMap<T, readonly T[]>;
};

/** Runs each item as soon as everything it depends on has completed, at most `limit` at a time.
 * A failure holds back only the items that depend on it, directly or transitively.
 * `items` must list every dependency before its dependents. */
export async function forEachAfterDependencies<T>(
  { items, dependencies, limit }: { items: readonly T[]; dependencies: ReadonlyMap<T, readonly T[]>; limit: number },
  run: (item: T) => Promise<void>,
): Promise<DependencyRunResult<T>> {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('Expected a positive concurrency limit');
  const failures = new Map<T, unknown>();
  const held = new Map<T, readonly T[]>();
  const completed = new Map<T, Promise<boolean>>();
  const waiting: Array<() => void> = [];
  let free = limit;

  async function runWithSlot(item: T): Promise<boolean> {
    if (free > 0) free -= 1;
    else await new Promise<void>(resume => waiting.push(resume));
    try {
      await run(item);
      return true;
    } catch (error) {
      failures.set(item, error);
      return false;
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    }
  }

  async function runAfter(item: T, needed: readonly T[]): Promise<boolean> {
    const results = await Promise.all(needed.map(dependency => completed.get(dependency)!));
    const incomplete = needed.filter((_, index) => !results[index]);
    if (incomplete.length === 0) return runWithSlot(item);
    held.set(item, incomplete);
    return false;
  }

  for (const item of items) completed.set(item, runAfter(item, dependencies.get(item) ?? []));
  await Promise.all(completed.values());
  return { failures, held };
}
