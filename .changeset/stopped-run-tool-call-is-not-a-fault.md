---
'@jini-ai/daemon': patch
---

A delegated tool call cancelled because the run was stopped, or had ended as cancelled or succeeded, is no longer recorded as a server fault. The route answers `409 CONFLICT` with a plain message, still including any facts from `recoverInterruptedTool`. A cancellation while the run goes on, by the inactivity watchdog (unless it closed an already answered run), or in a failed run is reported as before. `delegatedToolErrorDisclosure` now also returns `redactRecoveryMessage`, the redaction used for those facts. A host that passes its own `describeInternalError` should pass `redactRecoveryMessage` too; without it the describer's words stand in for the facts.
