---
"@jini-ai/observability": patch
"@jini-ai/core": patch
"@jini-ai/chat": patch
---

- `createForwardingIncidentReporter` now forwards `describe` as well as `record`. A record-only
  reporter can still be bound; `describe` then throws.
- The line `createJsonConsoleLogger` writes for a failed diagnostics sink now has `errorCode`, so it
  reads back as a structured log record.
- `planMessageFork` takes an opt-in `boundedScan`: it stops at the selected message and never reads a
  later one. `projectAcceptedInputMessages` takes `throughId` for the same early stop, and no longer
  reads the text of a user row that has no events.
