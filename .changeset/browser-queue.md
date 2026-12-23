---
"@jini-ai/diagnostics": patch
---

The browser observability port now drops the oldest queued event when its queue is full, so the newest are
kept, and `droppedCount()` reports how many were lost. Queued events are sent with `keepalive` when the page is
hidden or unloaded; `dispose()` stops watching for that. A `true` from `reportError` means queued, and a
later burst can still push that event out.
