/** Queue work on the same key; different keys run independently. */

import { afterSettled } from "@jini-ai/core/errors/idioms";

/** What {@link createKeyedSerializer} returns. */
interface KeyedSerializer {
  run<T>({ key, fn }: { key: string; fn: () => T | PromiseLike<T> }, optional?: Record<string, never>): Promise<T>;
}

/**
 * @returns `{ run({ key, fn }) }` — a fresh, independent chain store.
 * @complexity O(1) to construct.
 */
function createKeyedSerializer(_required: Record<string, never>, _optional: Record<string, never> = {}): KeyedSerializer {
  const chains = new Map<string, Promise<unknown>>();

  /** Wait for earlier work on this key, even after failure; return fn's own outcome.
   * @complexity O(1) scheduling, excluding fn. */
  function run<T>({ key, fn }: { key: string; fn: () => T | PromiseLike<T> }, _optional: Record<string, never> = {}): Promise<T> {
    const previous = chains.get(key) ?? Promise.resolve();
    const next = afterSettled({ promise: previous }).then(fn);
    chains.set(key, next);
    const clearSlot = () => {
      // Preserve a later operation queued under the same key.
      if (chains.get(key) === next) chains.delete(key);
    };
    // Observe both outcomes: finally() would create an unhandled derived rejection.
    next.then(clearSlot, clearSlot);
    return next;
  }

  return { run };
}

export { createKeyedSerializer };
export type { KeyedSerializer };
