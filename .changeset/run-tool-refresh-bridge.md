---
"@jini-ai/daemon": patch
"@jini-ai/mcp": patch
---

A host can set `federationRefresh` so the stdio tool bridge picks up federated tools its run may call after it started, and sends `tools/list_changed`. It is off by default.
