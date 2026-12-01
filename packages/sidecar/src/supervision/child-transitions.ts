/**
 * Pending handler operations are separate from child liveness. Mark each operation until
 * its finally cleanup, and clear only its own marker so an older operation cannot erase a newer one.
 */

/** Which lifecycle transition a site is in the middle of. Both are `SiteLifecycleStatus` members
 *  verbatim (the host lifecycle contract), so a reader can use the value as the status directly. */
type ChildTransition = "starting" | "stopping";

/** What {@link createChildTransitions} returns. */
interface ChildTransitions {
  /**
   * Mark `key` as mid-`transition`, run `body`, and unmark it — whether `body` resolves or
   * rejects. The unmark is the whole contract: a start that fails must leave the card `stopped`,
   * not `starting` forever.
   */
  during<T>({ key, transition, body }: { key: string; transition: ChildTransition; body: () => Promise<T> }, optional?: Record<string, never>): Promise<T>;
  /** The transition `key` is in the middle of, or `null`. */
  get({ key }: { key: string }, optional?: Record<string, never>): ChildTransition | null;
}

/**
 * @returns an empty transition store.
 * @complexity O(1) to construct.
 */
function createChildTransitions(_required: Record<string, never>, _optional: Record<string, never> = {}): ChildTransitions {
  /**
   * Site dir -> the marker object for the transition currently running on it.
   *
   * The stored value is a fresh object per call rather than the bare string so {@link during}'s
   * `finally` can check IDENTITY before clearing — the same rule, and for the same reason, as
   * `child-entries.ts`'s `handleExit`. the host lifecycle handler serializes start and stop per site dir,
   * so overlapping transitions on one site should not happen; "should not happen" is not a reason
   * for a later transition's mark to be cleared by an earlier one's unwind if it ever does.
   */
  const active = new Map<string, { transition: ChildTransition }>();

  return {
    /** @complexity O(1) beyond `body`'s own cost. */
    async during<T>({ key, transition, body }: { key: string; transition: ChildTransition; body: () => Promise<T> }, _optional: Record<string, never> = {}): Promise<T> {
      const marker = { transition };
      active.set(key, marker);
      try {
        return await body();
      } finally {
        if (active.get(key) === marker) active.delete(key);
      }
    },

    /** @complexity O(1). */
    get({ key }: { key: string }, _optional: Record<string, never> = {}): ChildTransition | null {
      return active.get(key)?.transition ?? null;
    },
  };
}

export { createChildTransitions };
export type { ChildTransition, ChildTransitions };
