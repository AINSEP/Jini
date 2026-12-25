---
"@jini-ai/cms": patch
---

The `redirects_update` tool accepts `expectedVersion`, so it can refuse to overwrite a rule edited since it was read. A stale version returns the shared `VERSION_CONFLICT` code.
