---
"@jini-ai/platform": minor
"@jini-ai/sidecar": patch
---

Recognize exited Linux children before their parent collects them. Shutdown polling no longer waits for those processes, and sidecar discovery stops returning their daemon records.
