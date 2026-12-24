---
"@jini-ai/provider-plugins": patch
---

Give queued incident reports time to finish masking during shutdown. Reports that run out of time leave a marker so reads withhold their linked text and the next open clears it.
