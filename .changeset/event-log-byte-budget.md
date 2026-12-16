---
"@jini-ai/daemon": patch
---

`createInMemoryEventLog` now has a live byte budget: 32 MiB per run (`maxBytesPerRun`) and 128 MiB for the whole log (`maxTotalBytes`), both host-configurable, `null` to disable. Past it, the oldest entries are slimmed in place: tool-result images first, then long tool and diagnostic text, each leaving a marker that says what was removed and why. Conversation text, tool ids and entry ids are never removed, so a reconnecting client still replays the whole conversation.
