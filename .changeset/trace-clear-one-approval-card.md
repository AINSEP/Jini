---
'@jini-ai/core': patch
'@jini-ai/diagnostics': patch
---

Clearing the trace history asks once. `observability_clear_trace` now declares `confirmation: 'policy'`, and `applyApprovalPolicy` leaves `requiresConfirmation` off a `'policy'` tool when the host asks for its declared class, so its card replaces the executor's gate.
