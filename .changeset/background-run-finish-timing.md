---
"@jini-ai/chat": patch
---

Background run notifications: a run that finished before the page loaded is no longer reported, one
that finished while its chat was hidden is reported even if the person returns before the next
status check, and known runs survive the host removing and restoring the `backgroundRuns` option.
