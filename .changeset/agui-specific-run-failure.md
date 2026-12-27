---
"@jini-ai/chat": patch
---

A failed run with a recorded failure now sends that failure's code, HTTP status and error text over AG-UI. Process output and other run internals are left out unless the host passes `includeInternalFailureOutput: true` to `drainRunFramesToAgUi` (default off). An unclassified failure sends the host's generic sentence.
