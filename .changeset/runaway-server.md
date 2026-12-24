---
"@jini-ai/core": minor
"@jini-ai/observability": minor
---

`createObservabilityServer` can run the watch for work that does not stop: pass `warnings: { sink, settings? }`. It counts the work that goes through its recorder, counts the freezes of this process and reads its processor and memory once a minute; `applyWarningSettings` changes the limits while running. The watch also warns about memory: two new settings, `memoryGrowthMb` and `memoryLimitMb`, and `memoryValue` on a warning says which figure it carries. Without the option nothing changes.
