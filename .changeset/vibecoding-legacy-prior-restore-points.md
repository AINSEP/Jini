---
"@jini-ai/vibecoding": patch
---

Preserve saved restore points from version 1 journals that use the legacy `prior` field. Read and validate those pins before garbage collection, then persist the canonical `priorRevisions` field on the next journal write.
