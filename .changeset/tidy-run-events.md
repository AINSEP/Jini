---
"@jini-ai/daemon": patch
---

Recognize additional host-defined terminal events for SQLite run restoration and stored run retention. Hosts can pass `terminalEvents` when creating the event log, then use the existing age and size retention options for those runs.
