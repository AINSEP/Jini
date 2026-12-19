---
"@jini-ai/canvas": patch
---

Add distinct codes for design command failures, including missing screens, stale boards and invalid
nested fields. The command messages retain their original prefixes and append `Details: canvas.<code>`.
Hosts matching the old full stale-board message can use
`result.error?.endsWith('Details: canvas.revision.stale')` and reload the board before editing.
Cancellation continues through the executor's `cancelled` status.
