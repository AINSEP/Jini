---
'@jini-ai/chat': patch
---

Run recovery no longer leaves a launched attempt running for a row that ended during the launch, and waits out the launch grace period before ending a run for its recovery budget.
