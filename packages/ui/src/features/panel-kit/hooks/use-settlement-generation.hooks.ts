import { useState } from "react";

export interface SettlementGeneration {
  // Mint synchronously before awaiting, then check after each await before touching shared state.
  // A successful write may instead mint only after it succeeds: minting before a failed write
  // would supersede an older read that was about to deliver the actual stored value.
  next: () => number;
  isCurrent: (required: { generation: number }) => boolean;
}

/** Stable monotonic generation handle for rejecting stale asynchronous settlements. */
export function useSettlementGeneration(): SettlementGeneration {
  const [api] = useState<SettlementGeneration>(() => {
    // The closure increments synchronously; React state only keeps the handle stable so callers'
    // memoized callbacks and subscriptions retain their identity across renders.
    let current = 0;
    return {
      next: () => (current += 1),
      isCurrent: ({ generation }: { generation: number }) => current === generation,
    };
  });
  return api;
}

