---
"@jini-ai/sandbox": patch
---

Add `createQueuedWorkerCapacity`, an opt-in capacity that makes extra worker calls wait in first-in order (bounded by `maxQueued`, cancellable with an `AbortSignal`) instead of failing. The per-call runner accepts a `capacity` and a per-call `signal`. `createWorkerCapacity` is unchanged.
