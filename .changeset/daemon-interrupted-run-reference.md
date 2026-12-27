---
"@jini-ai/daemon": patch
"@jini-ai/server": patch
"@jini-ai/chat": patch
---

When boot closes an interrupted run, the configured reporter records the interruption and the run keeps its reference. The chat shows a plain interruption notice and keeps the reference in the diagnostic details.
