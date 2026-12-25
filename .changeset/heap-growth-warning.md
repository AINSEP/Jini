---
"@jini-ai/core": minor
"@jini-ai/observability": minor
"@jini-ai/provider-plugins": minor
---

The memory warning also watches the JavaScript heap. A heap that grows by `memoryGrowthMb` within an
hour is now warned of (`memoryValue: 'heap_added'`), even when the process's resident memory stays
under its own thresholds. There is still one memory warning at a time.

`createMemoryGrowthDetector` judges the heap only with the new `judgeHeap` option; without it the
results are unchanged. `tick` takes an optional `heapUsedBytes`, which the server part now passes.
