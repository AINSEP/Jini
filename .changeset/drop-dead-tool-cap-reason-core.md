---
"@jini-ai/core": patch
---

Remove the dead `connection-tool-cap-reached` member from `AdminToolRefusalReason`; the per-connection tool cap was removed, so nothing emits it.
