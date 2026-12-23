---
'@jini-ai/daemon': patch
---

A delegated tool call cancelled because the run was stopped or had ended is no longer recorded as a server fault. The route answers `409 CONFLICT` with a plain message, still including any facts from `recoverInterruptedTool`. A cancellation while the run goes on is reported as before. `delegatedToolErrorDisclosure` now also returns `redactRecoveryMessage`, the redaction used for those facts.
