---
"@jini-ai/observability": patch
---

Give startup and pending store writes time to finish before draining the exporter. A failed host notification no longer prevents a committed crash from being exported.
