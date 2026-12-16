---
"@jini-ai/daemon": patch
---

`createInMemoryEventLog` has an opt-in byte budget for ended runs: `maxBytesPerRun` and `maxTotalBytes`, both off (`null`) unless the host sets them; `SUGGESTED_MAX_EVENT_LOG_BYTES_PER_RUN` (32 MiB) and `SUGGESTED_MAX_EVENT_LOG_BYTES` (128 MiB) are exported as starting values. A live run is never slimmed. Once a run ends, past the budget its oldest entries are slimmed in place: tool-result images first, then long tool and diagnostic text, each leaving a marker that says what was removed and why. Conversation text, tool ids and entry ids are never removed. Replay returns the slimmed copies with no flag yet, so a host whose finalizer re-reads a run's events from no cursor must leave the budget off.
