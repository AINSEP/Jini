---
"@jini-ai/daemon": minor
---

Add `RunLifecycle.dropStoredRuns({ endedBefore })`, which permanently removes the stored events of
runs that ended before a given time. It is never called by default. Runs that are unfinished, still
in memory or inside the retention window are always kept.
