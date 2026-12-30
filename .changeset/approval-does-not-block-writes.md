---
"@jini-ai/daemon": patch
"@jini-ai/mcp": patch
---

An approval waiting for an answer no longer refuses every other write in the run. Other calls continue; a later write to the same item waits its turn (a nested one is refused with `awaiting_approval`).
