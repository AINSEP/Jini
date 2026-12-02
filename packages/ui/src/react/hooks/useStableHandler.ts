import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';

/**
 * Identity-stable delegate for an event handler that closes over fresh state
 * every render. The returned function never changes, so it can be passed to
 * React.memo children without invalidating them, while calls always reach the
 * latest committed closure (the ref is updated in an effect, i.e. post-commit
 * — safe for event handlers, which only fire after commit; do not call the
 * result during render).
 */
export function useStableHandler<Args extends unknown[], Result>(
  { handler }: { handler: (...args: Args) => Result },
): (...args: Args) => Result {
  const ref = useLatestRef(handler);
  return useCallback((...args: Args) => ref.current(...args), []);
}

/**
 * Holds the latest `value` in a ref, updated after every commit. Lets an
 * effect read the current value without listing it as a dependency (so the
 * effect's identity/lifetime stays stable across value churn).
 */
export function useLatestRef<T>(value: T): MutableRefObject<T> {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  }, [value]);
  return ref;
}
