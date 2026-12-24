---
"@jini-ai/platform": patch
---

A file lock left empty by a process that was killed while creating it is now reclaimed after 60 seconds, also with `staleMs: Infinity`. Before, it blocked the store for good.
